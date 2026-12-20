"""
The prescribed-session ledger: every plan write keeps its days, a past day is
never rewritten, and today freezes once a workout is stored for it.
"""

from __future__ import annotations

import json
from datetime import date, timedelta

from fastapi.testclient import TestClient

import main
from app import plan_editor, prescribed

TODAY = date(2026, 12, 20)


def _iso(offset: int) -> str:
    return (TODAY + timedelta(days=offset)).isoformat()


def _plan(title: str, start: int = 0, days: int = 7) -> dict:
    return {
        "_meta": {"generated_at": "2026-12-20T06:00:00+00:00"},
        "days": [
            {
                "date": _iso(start + i),
                "is_rest_day": False,
                "sessions": [{"discipline": "run", "title": f"{title} {i}", "duration_min": 40}],
            }
            for i in range(days)
        ],
    }


def test_records_today_and_later_only():
    prescribed.record_plan(_plan("A", start=-2, days=5), today=TODAY)
    ledger = prescribed.load_ledger()
    assert sorted(ledger) == [_iso(0), _iso(1), _iso(2)]
    assert ledger[_iso(0)]["sessions"][0]["title"] == "A 2"
    assert ledger[_iso(0)]["plan_generated_at"] == "2026-12-20T06:00:00+00:00"


def test_a_past_day_is_never_rewritten():
    prescribed.record_plan(_plan("A", start=-1), today=TODAY - timedelta(days=1))
    prescribed.record_plan(_plan("B", start=-1), today=TODAY)
    ledger = prescribed.load_ledger()
    # Yesterday (recorded when it was "today") keeps the first plan.
    yesterday = (TODAY - timedelta(days=1)).isoformat()
    assert ledger[yesterday]["sessions"][0]["title"] == "A 0"
    # Today and later follow the newest plan.
    assert ledger[_iso(0)]["sessions"][0]["title"] == "B 1"
    assert ledger[_iso(3)]["sessions"][0]["title"] == "B 4"


def test_today_freezes_once_a_workout_is_stored():
    prescribed.record_plan(_plan("A"), today=TODAY, done_today=False)
    # The re-plan after the morning's workout drops it from today.
    replan = _plan("B")
    replan["days"][0]["sessions"] = []
    prescribed.record_plan(replan, today=TODAY, done_today=True)
    ledger = prescribed.load_ledger()
    assert ledger[_iso(0)]["sessions"][0]["title"] == "A 0"
    assert ledger[_iso(1)]["sessions"][0]["title"] == "B 1"


def test_today_updates_while_nothing_is_done(monkeypatch):
    monkeypatch.setattr(prescribed, "_workout_logged_on", lambda day: False)
    prescribed.record_plan(_plan("A"), today=TODAY)
    prescribed.record_plan(_plan("B"), today=TODAY)
    assert prescribed.load_ledger()[_iso(0)]["sessions"][0]["title"] == "B 0"


def test_storage_is_asked_only_when_today_could_freeze(monkeypatch):
    asked = []
    monkeypatch.setattr(prescribed, "_workout_logged_on", lambda day: asked.append(day) or True)
    prescribed.record_plan(_plan("A"), today=TODAY)
    assert asked == []  # nothing recorded for today yet
    prescribed.record_plan(_plan("B"), today=TODAY)
    assert asked == [_iso(0)]
    assert prescribed.load_ledger()[_iso(0)]["sessions"][0]["title"] == "A 0"


def test_old_days_are_pruned():
    old = (TODAY - timedelta(days=prescribed.RETENTION_DAYS + 1)).isoformat()
    prescribed.PRESCRIBED_FILE.write_text(
        json.dumps({old: {"sessions": [], "is_rest_day": True}}), encoding="utf-8"
    )
    prescribed.record_plan(_plan("A"), today=TODAY)
    assert old not in prescribed.load_ledger()


def test_record_plan_never_raises():
    prescribed.record_plan({"days": "not a list"}, today=TODAY)
    prescribed.record_plan(None, today=TODAY)  # type: ignore[arg-type]


def test_a_coach_edit_updates_future_days(monkeypatch, tmp_path):
    today = date.today()
    plan = {
        "days": [
            {
                "date": (today + timedelta(days=i)).isoformat(),
                "is_rest_day": False,
                "sessions": [{"discipline": "run", "title": f"Run {i}", "duration_min": 40}],
            }
            for i in range(3)
        ]
    }
    monkeypatch.setattr(plan_editor, "LATEST_FILE", tmp_path / "latest.json")
    plan_editor.LATEST_FILE.write_text(json.dumps(plan), encoding="utf-8")
    tomorrow = (today + timedelta(days=1)).isoformat()
    plan_editor.remove_session(tomorrow, 0, note="skip it")
    assert prescribed.load_ledger()[tomorrow]["sessions"] == []


def test_links_round_trip_and_the_reset_clears_both(monkeypatch):
    prescribed.record_plan(_plan("A"), today=TODAY)
    prescribed.set_link("123", {"date": _iso(0), "session_index": 0})
    prescribed.set_link("456", "none")
    assert prescribed.load_links() == {"123": {"date": _iso(0), "session_index": 0}, "456": "none"}
    prescribed.set_link("456", None)
    assert "456" not in prescribed.load_links()

    from app.routers import data as data_router

    class Repo:
        def delete_all_data(self):
            pass

        def close(self):
            pass

    monkeypatch.setattr(data_router, "InfluxRepo", Repo)
    monkeypatch.setattr(data_router, "clear_analyses", lambda: "absent")
    monkeypatch.setattr(data_router, "clear_season_plan", lambda: False)
    monkeypatch.setattr(data_router, "LATEST_FILE", prescribed.PRESCRIBED_FILE.parent / "nope.json")
    client = TestClient(main.app, base_url="http://testserver/api")
    res = client.delete("/data")
    assert res.status_code == 200
    assert res.json()["prescribed_sessions"] == "deleted"
    assert prescribed.load_ledger() == {}
    assert prescribed.load_links() == {}

"""
A workout already logged today is never a plan session: the dashboard shows the
logged workout itself, so a session restating it draws it twice and the load
forecast counts it twice. Rule 5 says so in the prompt, and
_drop_completed_sessions enforces it after generation. Fakes only.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone

import pytest

import app.recommend_service as reco
from app import plan_requests, prescribed, sync_service
from app.ai import claude
from app.recommend_service import _drop_completed_sessions, settle_requested_today

TODAY = "2026-09-28"
TOMORROW = "2026-09-29"


def _payload(*workouts):
    return {"today_date": TODAY, "last_7_days_workouts": list(workouts)}


def _logged(discipline="run", minutes=47, day=TODAY):
    return {"date": day, "discipline": discipline, "duration_min": minutes, "tss": 51.7}


def _session(discipline="run", minutes=47, title="Completed earlier today"):
    return {"discipline": discipline, "title": title, "duration_min": minutes}


def _plan(today_sessions, tomorrow_sessions=None):
    return {
        "days": [
            {"date": TODAY, "is_rest_day": False, "sessions": today_sessions},
            {"date": TOMORROW, "is_rest_day": False, "sessions": tomorrow_sessions or []},
        ]
    }


def test_session_restating_todays_workout_is_dropped():
    # The 2026-09-28 plan: a 47-min run logged, echoed back as a 47-min session.
    plan = _plan([_session()], [_session(minutes=47, title="Easy run")])
    dropped = _drop_completed_sessions(plan, _payload(_logged()))

    assert dropped == ["Completed earlier today"]
    assert plan["days"][0]["sessions"] == []
    assert plan["days"][0]["is_rest_day"] is False
    # The same run tomorrow is real planned work.
    assert len(plan["days"][1]["sessions"]) == 1


def test_rounded_echo_is_still_caught():
    plan = _plan([_session(minutes=45)])
    assert _drop_completed_sessions(plan, _payload(_logged(minutes=47))) == [
        "Completed earlier today"
    ]


def test_other_discipline_still_to_do_is_kept():
    # Run done this morning, swim still to come tonight.
    plan = _plan([_session("swim", 45, "Technique swim")])
    assert _drop_completed_sessions(plan, _payload(_logged())) == []
    assert len(plan["days"][0]["sessions"]) == 1


def test_same_discipline_of_clearly_different_length_is_kept():
    # Race morning: a 15-min shakeout jog is logged, the 55-min race is not done.
    plan = _plan([_session("run", 55, "Kfar Saba 10K")])
    assert _drop_completed_sessions(plan, _payload(_logged(minutes=15))) == []
    assert plan["days"][0]["sessions"][0]["title"] == "Kfar Saba 10K"


def test_athlete_requested_today_is_left_alone():
    plan = _plan([_session()])
    assert _drop_completed_sessions(plan, _payload(_logged()), keep={TODAY}) == []
    assert len(plan["days"][0]["sessions"]) == 1


def test_workout_logged_yesterday_does_not_touch_today():
    plan = _plan([_session(title="Easy run")])
    assert _drop_completed_sessions(plan, _payload(_logged(day="2026-09-27"))) == []
    assert len(plan["days"][0]["sessions"]) == 1


def test_one_logged_workout_cancels_one_session():
    plan = _plan([_session(), _session(title="Second run")])
    assert _drop_completed_sessions(plan, _payload(_logged())) == ["Completed earlier today"]
    assert [s["title"] for s in plan["days"][0]["sessions"]] == ["Second run"]


def test_malformed_input_is_safe():
    assert _drop_completed_sessions({}, _payload(_logged())) == []
    assert _drop_completed_sessions({"days": None}, _payload(_logged())) == []
    assert _drop_completed_sessions(_plan([_session()]), {}) == []
    plan = _plan([_session()])
    assert _drop_completed_sessions(plan, {"today_date": TODAY}) == []
    assert len(plan["days"][0]["sessions"]) == 1


def test_rule_5_never_asks_for_a_session():
    text = claude.SYSTEM_PROMPT_PATH.read_text(encoding="utf-8")
    rule = text[text.index("5. Day 1 of the plan is TODAY") : text.index("\n6. ")]
    # A plan day has no notes field: pointing there is what made the model
    # invent a session to hold the acknowledgement.
    assert "day's notes" not in rule
    assert "NEVER emit it as a session" in rule
    assert '"summary" or "coach_notes"' in rule


# --- a session the athlete asked for, done today ----------------------------
# The 2026-12-26 case: a requested 90-min ride, a 98-min ride synced, and the
# tile still showing the ride as planned because requested days are copied back.
NOW = date.today()
NOW_ISO = NOW.isoformat()
RIDE = {"discipline": "bike", "title": "Z2 aerobic ride", "duration_min": 90.0, "estimated_tss": 60.0}
SWIM = {"discipline": "swim", "title": "Technique swim", "duration_min": 45, "estimated_tss": 30}


def _done(discipline="bike", minutes=98, day=NOW_ISO, activity_id="999"):
    return {"activity_id": activity_id, "date": day, "discipline": discipline, "duration_sec": minutes * 60}


@pytest.fixture()
def requested(tmp_path, monkeypatch):
    """Seed today's request, the cached plan and the ledger; read them back."""
    plan_file = tmp_path / "latest_recommendation.json"
    monkeypatch.setattr(reco, "LATEST_FILE", plan_file)

    class Store:
        def seed(self, *sessions):
            plan = {
                "days": [
                    {"date": NOW_ISO, "is_rest_day": False, "sessions": list(sessions), "athlete_requested": True},
                    {"date": (NOW + timedelta(days=1)).isoformat(), "is_rest_day": False, "sessions": [RIDE]},
                ]
            }
            plan_file.write_text(json.dumps(plan), encoding="utf-8")
            plan_requests.pin_days(plan, [NOW_ISO], "Make it a 1:30 ride")
            prescribed.record_plan(plan, done_today=False)

        def today(self):
            return json.loads(plan_file.read_text(encoding="utf-8"))["days"][0]

        def tomorrow(self):
            return json.loads(plan_file.read_text(encoding="utf-8"))["days"][1]

        def request(self):
            return next((r for r in plan_requests.active_requests() if r["date"] == NOW_ISO), None)

    return Store()


def test_a_done_requested_session_leaves_the_request_and_the_plan(requested):
    requested.seed(RIDE)
    assert settle_requested_today([_done()]) == ["Z2 aerobic ride"]
    assert requested.request() is None
    assert requested.today()["sessions"] == []
    assert "athlete_requested" not in requested.today()
    assert requested.tomorrow()["sessions"] == [RIDE]
    # What was asked stays on record: the ride is judged against it.
    assert prescribed.load_ledger()[NOW_ISO]["sessions"] == [RIDE]


def test_the_rest_of_a_requested_day_stays_requested(requested):
    requested.seed(RIDE, SWIM)
    settle_requested_today([_done()])
    assert requested.request()["sessions"] == [SWIM]
    assert requested.request()["notes"] == ["Make it a 1:30 ride"]
    assert requested.today()["sessions"] == [SWIM]
    assert requested.today()["athlete_requested"] is True


@pytest.mark.parametrize(
    "workout",
    [
        _done("run"),
        _done(minutes=30),
        _done(day=(NOW - timedelta(days=1)).isoformat()),
    ],
    ids=["other sport", "much shorter", "yesterday"],
)
def test_a_workout_that_is_not_the_requested_one_changes_nothing(requested, workout):
    requested.seed(RIDE)
    assert settle_requested_today([workout]) == []
    assert requested.request()["sessions"] == [RIDE]
    assert requested.today()["sessions"] == [RIDE]


def test_a_requested_day_off_stays_requested(requested):
    requested.seed()
    assert settle_requested_today([_done()]) == []
    assert requested.request()["sessions"] == []


def test_no_request_or_no_plan_file_is_safe(requested):
    assert settle_requested_today([_done()]) == []
    requested.seed(RIDE)
    reco.LATEST_FILE.unlink()
    assert settle_requested_today([_done()]) == ["Z2 aerobic ride"]
    assert requested.request() is None


def _sync(monkeypatch, tmp_path, stored_ids=()):
    """run_sync over fakes with today's ride; returns (summary, requests at plan time)."""

    class FakeRepo:
        def query(self, flux):
            return [{"activity_id": i} for i in stored_ids] if "distinct" in flux else []

        def write_workouts(self, w):
            return len(w)

        def write_workout_detail(self, w):
            return 0

        def write_daily_load(self, rows):
            pass

        def write_vo2max(self, rows):
            return 0

        def write_recovery(self, rows):
            return 0

        def close(self):
            pass

    start = datetime.now(timezone.utc).strftime("%H:%M:%S")
    monkeypatch.setattr(sync_service, "STATUS_FILE", tmp_path / "sync_status.json")
    monkeypatch.setattr(sync_service, "InfluxRepo", FakeRepo)
    monkeypatch.setattr(sync_service, "get_athlete_profile", lambda: {})
    monkeypatch.setattr(sync_service, "_plan_is_current", lambda: False)
    monkeypatch.setattr(sync_service, "pull_vo2max", lambda **kw: [])
    monkeypatch.setattr(
        sync_service, "pull_activities",
        lambda **kw: [{"activityId": 999, "startTimeLocal": f"{NOW_ISO} {start}"}],
    )
    monkeypatch.setattr(sync_service, "parse_activities", lambda raw: [_done()])
    at_plan_time = []
    monkeypatch.setattr(
        reco, "run_recommendation", lambda **kw: at_plan_time.append(plan_requests.active_requests()) or {}
    )
    return sync_service.run_sync(), at_plan_time


def test_sync_closes_the_session_before_planning(requested, monkeypatch, tmp_path):
    requested.seed(RIDE)
    summary, at_plan_time = _sync(monkeypatch, tmp_path)
    assert summary["status"] == "ok"
    assert at_plan_time == [[]]


def test_a_workout_synced_earlier_does_not_close_a_later_request(requested, monkeypatch, tmp_path):
    # The ride was already stored when the athlete asked for a second one.
    requested.seed(RIDE)
    _sync(monkeypatch, tmp_path, stored_ids=["999"])
    assert requested.request()["sessions"] == [RIDE]
    assert requested.today()["sessions"] == [RIDE]


def test_a_failure_here_never_fails_the_sync(requested, monkeypatch, tmp_path):
    def boom(workouts):
        raise OSError("disk full")

    monkeypatch.setattr(reco, "settle_requested_today", boom)
    summary, at_plan_time = _sync(monkeypatch, tmp_path)
    assert summary["status"] == "ok" and summary["recommendation"] == "generated"
    assert len(at_plan_time) == 1

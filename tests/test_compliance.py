"""
Prescribed vs done (app/compliance.py): matching, statuses, the target hit, and
the blocks the analysis, the plan payload and the coach chat carry.
"""

from __future__ import annotations

import re
from pathlib import Path

from app import compliance
from app.ai import prompt_builder
from app.ai import workout_context as wc

PROFILE = {"ftp_w": 250, "lthr_bpm": 160, "run_threshold_pace_sec_km": 300, "css_sec_100m": 100}


def _session(discipline="run", minutes=50, tss=50, **kw):
    return {"discipline": discipline, "title": kw.pop("title", f"{discipline} {minutes}"),
            "duration_min": minutes, "estimated_tss": tss, **kw}


def _workout(aid, day, discipline="run", minutes=50, tss=50):
    return {"activity_id": aid, "date": day, "discipline": discipline,
            "duration_sec": minutes * 60, "tss": tss, "title": f"w{aid}"}


def _ledger(**days):
    return {d.replace("_", "-"): {"sessions": s, "is_rest_day": not s} for d, s in days.items()}


# ------------------------------------------------------------------ matching


def test_same_day_match_by_closest_duration():
    ledger = _ledger(**{"2026_12_10": [_session(minutes=30), _session(minutes=90)]})
    workouts = [_workout("a", "2026-12-10", minutes=85), _workout("b", "2026-12-10", minutes=35)]
    m = compliance.match(compliance.slots(ledger, "2026-12-10", "2026-12-10"), workouts, {})
    assert m["a"]["slot"]["session_index"] == 1
    assert m["b"]["slot"]["session_index"] == 0
    assert m["a"]["source"] == "auto"


def test_a_swapped_day_matches_one_day_away_but_not_two():
    ledger = _ledger(**{"2026_12_10": [_session("bike")], "2026_12_13": [_session("swim")]})
    slot_list = compliance.slots(ledger, "2026-12-08", "2026-12-15")
    m = compliance.match(slot_list, [_workout("a", "2026-12-11", "bike"), _workout("b", "2026-12-15", "swim")], {})
    assert m["a"]["slot"]["date"] == "2026-12-10"
    assert "b" not in m


def test_same_day_wins_over_a_neighbour():
    ledger = _ledger(**{"2026_12_10": [_session()], "2026_12_11": [_session()]})
    slot_list = compliance.slots(ledger, "2026-12-10", "2026-12-11")
    m = compliance.match(slot_list, [_workout("a", "2026-12-11"), _workout("b", "2026-12-10")], {})
    assert m["a"]["slot"]["date"] == "2026-12-11"
    assert m["b"]["slot"]["date"] == "2026-12-10"


def test_brick_legs_match_their_own_sessions():
    ledger = _ledger(**{"2026_12_10": [_session("bike", 60), _session("run", 15)]})
    workouts = [_workout("p_bike", "2026-12-10", "bike", 62), _workout("p_run", "2026-12-10", "run", 14)]
    m = compliance.match(compliance.slots(ledger, "2026-12-10", "2026-12-10"), workouts, {})
    assert m["p_bike"]["slot"]["session_index"] == 0
    assert m["p_run"]["slot"]["session_index"] == 1


def test_the_athletes_link_wins():
    ledger = _ledger(**{"2026_12_10": [_session("run")], "2026_12_12": [_session("run")]})
    slot_list = compliance.slots(ledger, "2026-12-10", "2026-12-12")
    links = {"a": {"date": "2026-12-12", "session_index": 0}}
    m = compliance.match(slot_list, [_workout("a", "2026-12-10")], links)
    assert m["a"] == {"slot": slot_list[1], "source": "manual"}
    m = compliance.match(slot_list, [_workout("a", "2026-12-10")], {"a": "none"})
    assert m["a"] == {"slot": None, "source": "manual"}


# ------------------------------------------------------------------ statuses


def test_statuses_and_extras():
    ledger = _ledger(**{
        "2026_12_10": [_session(minutes=50, tss=50)],
        "2026_12_11": [_session(minutes=50, tss=50)],
        "2026_12_12": [_session("bike", minutes=60, tss=60)],
        "2026_12_13": [],
        "2026_12_14": [_session("swim")],
    })
    workouts = [
        _workout("ok", "2026-12-10", minutes=55, tss=55),
        _workout("short", "2026-12-11", minutes=30, tss=30),
        _workout("x", "2026-12-13", "strength", minutes=30, tss=10),
        _workout("o", "2026-12-13", "other", minutes=3, tss=0),
    ]
    rows, _ = compliance.build_rows(ledger, workouts, {}, "2026-12-08", "2026-12-14", "2026-12-14")
    status = {r.get("activity_id") or r["date"]: r["status"] for r in rows}
    assert status["ok"] == "completed"
    assert status["short"] == "modified"
    assert status["2026-12-12"] == "missed"
    assert status["2026-12-14"] == "pending"  # today, not done yet
    assert status["x"] == "extra"
    assert "o" not in status  # "other" is neither a session nor an extra

    weekly = compliance.weekly_totals(rows)
    run = weekly[0]["disciplines"]["run"]
    assert (run["completed"], run["modified"], run["planned_tss"], run["done_tss"]) == (1, 1, 100, 85)
    assert weekly[0]["disciplines"]["bike"]["missed"] == 1
    assert "swim" not in weekly[-1]["disciplines"]  # pending is left out


def test_no_extras_before_the_ledger_and_no_misses_after_the_last_sync():
    ledger = _ledger(**{"2026_12_12": [_session("bike")], "2026_12_13": [_session("run")]})
    workouts = [_workout("old", "2026-12-05", "swim")]
    rows, _ = compliance.build_rows(ledger, workouts, {}, "2026-12-01", "2026-12-14", "2026-12-13")
    assert [r["status"] for r in rows] == ["missed", "pending"]


def test_synced_through_follows_the_last_sync(monkeypatch):
    from datetime import date

    from app import sync_service

    monkeypatch.setattr(sync_service, "get_status", lambda: {"last_sync": "2026-12-18T08:12:35+00:00"})
    monkeypatch.setitem(sync_service.SYNC_PHASE, "phase", None)
    assert compliance.synced_through(date(2026, 12, 20)) == "2026-12-18"
    monkeypatch.setitem(sync_service.SYNC_PHASE, "phase", "coach")
    assert compliance.synced_through(date(2026, 12, 20)) == "2026-12-20"
    monkeypatch.setitem(sync_service.SYNC_PHASE, "phase", None)
    monkeypatch.setattr(sync_service, "get_status", lambda: {"last_sync": None})
    assert compliance.synced_through(date(2026, 12, 20)) == "2026-12-20"


def test_another_discipline_by_link_is_modified():
    assert compliance.status_of(_session("run"), _workout("a", "d", "bike")) == "modified"


def test_tss_far_off_is_modified():
    assert compliance.status_of(_session(minutes=50, tss=50), _workout("a", "d", minutes=50, tss=80)) == "modified"
    assert compliance.status_of(_session(minutes=50, tss=50), _workout("a", "d", minutes=50, tss=None)) == "completed"


# ------------------------------------------------------------------ target hit


def _stream(values, key, bucket=30):
    return {"bucket_sec": bucket, "samples": [{"t": i * bucket, key: v} for i, v in enumerate(values)]}


def test_bike_power_hit_by_segment():
    session = _session("bike", 10, structure=[
        {"segment": "Warmup", "zone": "Z1", "duration_min": 5},
        {"segment": "Tempo", "zone": "Z3", "target_power_w": "190-225", "duration_min": 5},
    ])
    # Warmup 10 buckets at 120 W (in Z1, open below), tempo 10 buckets: 6 at 200 W.
    power = [120] * 10 + [200] * 6 + [150] * 4
    hit = compliance.target_hit(session, "bike", _stream(power, "power_w"), PROFILE)
    assert hit["status"] == "ok"
    warm, tempo = hit["segments"]
    assert warm["in_target_pct"] == 100
    assert tempo["target"] == "190-225 W"
    # The first 30 s of each segment settle: tempo counts its last 9 buckets,
    # 5 of them in band.
    assert tempo["in_target_pct"] == round(100 * 5 / 9)
    assert hit["pct"] == round(100 * (9 + 5) / (9 + 9))


def test_run_pace_from_speed_and_open_easy_end():
    session = _session("run", 10, structure=[{"segment": "Easy", "zone": "Z2", "duration_min": 10}])
    # Z2 at 300 s/km threshold: 342-387 s/km. 3.0 m/s = 333 s/km (too fast), 2.7 = 370.
    hit = compliance.target_hit(session, "run", _stream([2.7] * 15 + [3.0] * 5, "speed_mps"), PROFILE)
    seg = hit["segments"][0]
    assert seg["target"] == "5:42-6:27/km"
    assert seg["in_target_pct"] == round(100 * 14 / 19)
    z1 = _session("run", 10, structure=[{"segment": "Recovery", "zone": "Z1", "duration_min": 10}])
    slow = compliance.target_hit(z1, "run", _stream([1.5] * 20, "speed_mps"), PROFILE)
    assert slow["pct"] == 100  # slower than Z1 is not a miss


def test_hr_fallback_when_no_power():
    session = _session("bike", 10, structure=[{"segment": "Endurance", "zone": "Z2", "duration_min": 10}])
    hit = compliance.target_hit(session, "bike", _stream([135] * 20, "hr"), PROFILE)
    assert hit["segments"][0]["target"] == "128-142 bpm"
    assert hit["pct"] == 100


def test_laps_set_the_segment_boundaries_when_they_line_up():
    session = _session("bike", 10, structure=[
        {"segment": "A", "zone": "Z1", "target_power_w": "100-130", "duration_min": 5},
        {"segment": "B", "zone": "Z4", "target_power_w": "230-260", "duration_min": 5},
    ])
    power = [110] * 8 + [240] * 12  # the athlete pressed lap at 4 min
    laps = [{"duration_sec": 240}, {"duration_sec": 360}]
    hit = compliance.target_hit(session, "bike", _stream(power, "power_w"), PROFILE, laps)
    assert [s["in_target_pct"] for s in hit["segments"]] == [100, 100]


def test_no_structure_uses_zones_target():
    session = _session("bike", 10, zones_target={"Z1": "30%", "Z2": "70%"})
    hit = compliance.target_hit(session, "bike", _stream([150] * 20, "power_w"), PROFILE)
    assert hit["segments"][0]["zone"] == "Z1-Z2"
    assert hit["pct"] == 100


def test_not_applicable_never_zero():
    run = _session("run", 10, structure=[{"segment": "Easy", "zone": "Z2", "duration_min": 10}])
    assert compliance.target_hit(_session("strength"), "strength", _stream([1], "hr"), PROFILE)["status"] == "not_applicable"
    assert compliance.target_hit(run, "run", None, PROFILE)["reason"] == "no recorded samples for this workout"
    no_thresholds = compliance.target_hit(run, "run", _stream([2.7] * 20, "speed_mps"), {})
    assert no_thresholds["status"] == "not_applicable"
    assert "pct" not in no_thresholds
    no_zones = compliance.target_hit(_session("run", 10), "run", _stream([2.7] * 20, "speed_mps"), PROFILE)
    assert no_zones["status"] == "not_applicable"


# ------------------------------------------------------------------ payloads


def test_coach_lines_render_rows_and_weeks():
    block = {
        "from": "2026-12-07", "to": "2026-12-20",
        "sessions": [
            {"date": "2026-12-10", "discipline": "run", "title": "Tempo, hills", "status": "completed",
             "prescribed_min": 50, "prescribed_tss": 50, "done_min": 52, "done_tss": 54, "target_hit_pct": 81},
            {"date": "2026-12-12", "discipline": "bike", "title": "Long", "status": "missed",
             "prescribed_min": 120, "prescribed_tss": 90},
        ],
        "weekly": [{"week_start": "2026-12-07", "disciplines": {"run": {
            "planned_tss": 50, "done_tss": 54, "planned_min": 50, "done_min": 52,
            "completed": 1, "modified": 0, "missed": 0, "extra": 0}}}],
    }
    text = prompt_builder._prescribed_vs_done_lines(block)
    assert "2026-12-10,run,Tempo; hills,completed,50,50,52,54,,81" in text
    assert "2026-12-12,bike,Long,missed,120,90,,,," in text
    assert "Week of 2026-12-07, done/prescribed: run 54/50 TSS, 52/50 min (1 completed)." in text
    assert "never made up" in text
    assert prompt_builder._prescribed_vs_done_lines(None) == ""


def test_window_is_none_with_an_empty_ledger():
    assert compliance.window() is None


def test_attached_workout_names_its_prescription():
    found = {
        "source": "auto",
        "match": {
            "date": "2026-12-10", "session_index": 0, "status": "completed",
            "session": _session(title="Tempo"),
            "target_hit": {"status": "ok", "pct": 81, "segments": [
                {"segment": "Main, steady", "zone": "Z3", "planned_min": 30, "done_min": 30,
                 "target": "5:18-5:42/km", "average": "5:30/km", "in_target_pct": 81}]},
        },
    }
    lines = wc._prescribed(found)
    assert lines[0].startswith("prescribed session (2026-12-10, completed; 81% of the session")
    assert "Main; steady,Z3,30,30,5:18-5:42/km,5:30/km,81" in lines
    assert wc._prescribed({"source": "manual", "match": None})[0].startswith("prescribed session: none (the athlete")
    assert wc._prescribed(None) == []


ROOT = Path(__file__).resolve().parents[1]


def test_rule_35_is_appended_and_notes_misses_only():
    prompt = (ROOT / "prompts" / "recommendation_system.txt").read_text(encoding="utf-8")
    m = re.search(r"^35\. (.*?)(?=^Respond ONLY)", prompt, re.S | re.M)
    assert m, "rule 35 missing"
    rule = m.group(0)
    assert "prescribed_vs_done" in rule
    assert "NOT made up" in rule
    assert "Rules 1-6, 17-20, 24, 31 and 32 outrank this rule" in rule
    assert "target_hit_pct" in rule


def test_analysis_prompt_judges_the_prescribed_session_first():
    prompt = (ROOT / "prompts" / "analysis_system.txt").read_text(encoding="utf-8")
    assert "Judge execution against prescribed_session first" in prompt
    assert "When both are null the session was unplanned" in prompt


def test_link_route_checks_the_session_and_drops_the_cached_analysis(monkeypatch):
    from fastapi.testclient import TestClient

    import main
    from app import prescribed
    from app.routers import analysis as analysis_router

    prescribed.PRESCRIBED_FILE.write_text(
        '{"2026-12-10": {"sessions": [{"discipline": "run"}], "is_rest_day": false}}', encoding="utf-8"
    )
    forgotten = []
    monkeypatch.setattr(analysis_router, "forget_analysis", forgotten.append)
    monkeypatch.setattr(compliance, "prescription_for", lambda aid, today=None: {"activity_id": aid})
    client = TestClient(main.app, base_url="http://testserver/api")

    assert client.put("/workouts/123/prescribed", json={"date": "2026-12-10", "session_index": 3}).status_code == 404
    assert client.put("/workouts/123/prescribed", json={"date": "2026-12-10"}).status_code == 422
    assert client.put("/workouts/123/prescribed", json={"date": "2026-12-10", "session_index": 0}).status_code == 200
    assert prescribed.load_links() == {"123": {"date": "2026-12-10", "session_index": 0}}
    assert client.put("/workouts/123/prescribed", json={"none": True}).status_code == 200
    assert prescribed.load_links() == {"123": "none"}
    assert client.delete("/workouts/123/prescribed").status_code == 200
    assert prescribed.load_links() == {}
    assert forgotten == ["123", "123", "123"]
    assert client.put("/workouts/..%2Fx/prescribed", json={"none": True}).status_code in (404, 422)


def test_the_switch_defaults_on_and_is_stored_with_the_schedule(tmp_path, monkeypatch):
    from app import schedule_store

    monkeypatch.setattr(schedule_store, "SCHEDULE_FILE", tmp_path / "schedule.json")
    assert schedule_store.follow_prescribed() is True  # factory default
    cfg = schedule_store.get_schedule()
    schedule_store.save_schedule({**cfg, "follow_prescribed": False})
    assert schedule_store.follow_prescribed() is False
    # A schedule saved before the switch existed has no key: on.
    assert schedule_store._normalize({"schedule": cfg["schedule"]})["follow_prescribed"] is True

    from fastapi.testclient import TestClient

    import main

    client = TestClient(main.app, base_url="http://testserver/api")
    body = {"schedule": cfg["schedule"], "follow_prescribed": True}
    assert client.put("/schedule", json=body).json()["follow_prescribed"] is True
    body["follow_prescribed"] = False
    assert client.put("/schedule", json=body).json()["follow_prescribed"] is False
    assert client.get("/schedule").json()["follow_prescribed"] is False


def test_switched_off_the_feedback_reaches_no_claude_call(tmp_path, monkeypatch):
    from app import analysis_service, schedule_store

    monkeypatch.setattr(schedule_store, "SCHEDULE_FILE", tmp_path / "schedule.json")
    schedule_store.save_schedule({**schedule_store.get_schedule(), "follow_prescribed": False})
    called = []
    monkeypatch.setattr(compliance, "prescription_for", lambda *a, **k: called.append(a) or {"match": None})
    assert analysis_service._prescribed_block("123") is None
    assert wc._prescription("123") is None
    assert called == []

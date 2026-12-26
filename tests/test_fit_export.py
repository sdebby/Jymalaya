"""
Export .fit: a plan session written as a FIT workout file
(app/intervals/fit_workout.py) and POST /device/fit. The files are read back
with fitdecode, the decoder the sync uses, with its CRC check on.
"""

from __future__ import annotations

import io

import fitdecode
import pytest
from fastapi.testclient import TestClient

from app.intervals.fit_workout import fit_filename, session_to_fit
from app.routers import device
from main import app

api = TestClient(app, base_url="http://testserver/api")
PROFILE = {"ftp_w": 200, "css_sec_100m": 120, "lthr_bpm": 170}


def _read(data: bytes) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    with fitdecode.FitReader(io.BytesIO(data), check_crc=fitdecode.CrcCheck.RAISE) as fit:
        for frame in fit:
            if isinstance(frame, fitdecode.FitDataMessage):
                out.setdefault(frame.name, []).append({f.name: f.value for f in frame.fields})
    return out


def _seg(name, minutes, zone=None, watts=None):
    return {"segment": name, "duration_min": minutes, "zone": zone, "target_power_w": watts}


def _intervals(discipline="bike", watts=None):
    reps = [s for n in range(1, 5) for s in (_seg(f"Interval {n}", 3, "Z5", watts), _seg(f"Recovery {n}", 2.5, "Z1"))]
    return {
        "discipline": discipline,
        "title": "VO2max, 4 x 3 min",
        "structure": [_seg("Warmup", 12, "Z2"), *reps, _seg("Cooldown", 8, "Z1")],
    }


def test_a_bike_set_is_a_repeat_with_watts():
    msgs = _read(session_to_fit(_intervals(watts="201-215"), PROFILE))
    assert msgs["file_id"][0]["type"] == "workout"
    workout = msgs["workout"][0]
    assert (workout["sport"], workout["wkt_name"], workout["num_valid_steps"]) == ("cycling", "VO2max, 4 x 3 min", 5)

    steps = msgs["workout_step"]
    assert [s["message_index"] for s in steps] == [0, 1, 2, 3, 4]
    assert [s["intensity"] for s in steps] == ["warmup", "active", "rest", "active", "cooldown"]
    assert [s["wkt_step_name"] for s in steps[:3]] == ["Warmup", "Interval", "Recovery"]
    assert [steps[i]["duration_time"] for i in (0, 1, 2, 4)] == [720, 180, 150, 480]
    hard = steps[1]
    assert hard["target_type"] == "power" and hard["target_power_zone"] == 0
    # Custom power is watts + 1000.
    assert (hard["custom_target_power_low"], hard["custom_target_power_high"]) == (1201, 1215)
    repeat = steps[3]
    assert repeat["duration_type"] == "repeat_until_steps_cmplt"
    assert (repeat["duration_step"], repeat["repeat_steps"]) == (1, 4)


def test_run_targets_are_bpm_from_the_profile():
    steps = _read(session_to_fit(_intervals("run"), PROFILE))["workout_step"]
    assert steps[0]["target_type"] == "heart_rate"
    # 80-89% of 170 bpm, + 100.
    assert (steps[0]["custom_target_heart_rate_low"], steps[0]["custom_target_heart_rate_high"]) == (236, 251)


def test_swim_targets_are_speed_slow_end_first():
    msgs = _read(session_to_fit(_intervals("swim"), PROFILE))
    assert (msgs["workout"][0]["sport"], msgs["workout"][0]["sub_sport"]) == ("swimming", "lap_swimming")
    step = msgs["workout_step"][0]
    # Z2 at a 2:00 CSS is 2:12-2:25 per 100 m.
    assert step["target_type"] == "speed"
    assert step["custom_target_speed_low"] == pytest.approx(100 / 145.2, abs=0.001)
    assert step["custom_target_speed_high"] == pytest.approx(100 / 132, abs=0.001)


@pytest.mark.parametrize("discipline", ["run", "bike", "swim"])
def test_a_missing_threshold_means_no_target(discipline):
    steps = _read(session_to_fit(_intervals(discipline), {}))["workout_step"]
    assert {s["target_type"] for s in steps} == {"open"}


def test_strength_is_time_only():
    msgs = _read(session_to_fit({"discipline": "strength", "duration_min": 30, "zones_target": {"Z1": "100%"}}, PROFILE))
    assert msgs["workout"][0]["sub_sport"] == "strength_training"
    assert msgs["workout"][0]["wkt_name"] == "Strength session"
    (step,) = msgs["workout_step"]
    assert (step["duration_time"], step["target_type"]) == (1800, "open")


def test_a_long_name_is_not_cut_inside_a_character():
    # Each Hebrew letter is two bytes, so 63 bytes would split the 32nd.
    msgs = _read(session_to_fit({"discipline": "run", "title": "א" * 50, "duration_min": 30}, PROFILE))
    assert msgs["workout"][0]["wkt_name"] == "א" * 31


def test_file_names():
    assert fit_filename({"title": "VO2max, 4 x 3 min"}, "2026-12-28") == "2026-12-28-vo2max-4-x-3-min.fit"
    assert fit_filename({"title": "ריצה", "discipline": "run"}, None) == "run-session.fit"


def test_route_downloads_the_file(monkeypatch):
    monkeypatch.setattr(device, "get_athlete_profile", lambda: PROFILE)
    r = api.post("/device/fit", json={"date": "2020-01-01", "session": _intervals()})
    assert r.status_code == 200
    assert r.headers["content-disposition"] == 'attachment; filename="2020-01-01-vo2max-4-x-3-min.fit"'
    assert _read(r.content)["workout"][0]["num_valid_steps"] == 5


@pytest.mark.parametrize(
    "session", [{"discipline": "run"}, {"discipline": "yoga", "duration_min": 30}, {"duration_min": 30}]
)
def test_route_refuses_what_is_not_a_workout(session):
    assert api.post("/device/fit", json={"session": session}).status_code == 422

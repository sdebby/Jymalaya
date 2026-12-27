"""
Best efforts per duration (app/metrics/best_efforts.py) and their endpoint. No
InfluxDB.
"""

from __future__ import annotations

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from app.metrics.best_efforts import WINDOW_DAYS, best_average, best_efforts
from app.routers import health as health_router
from main import app

TODAY = date(2026, 12, 27)


def ride(aid, day, watts):
    workout = {"activity_id": aid, "discipline": "bike", "date": day.isoformat()}
    return workout, [{"activity_id": aid, "t": float(i * 5), "power_w": w} for i, w in enumerate(watts)]


def test_best_average_finds_the_hardest_stretch():
    series = [100.0] * 12 + [300.0] * 6 + [100.0] * 12
    assert best_average(series, 5) == 300
    assert best_average(series, 30) == 300
    assert best_average(series, 60) == 200


def test_a_workout_shorter_than_the_duration_has_no_effort():
    assert best_average([200.0] * 11, 60) is None


def test_a_gap_counts_as_zero_and_a_mostly_missing_window_is_skipped():
    # 1 of 12 missing: 11/12 is covered enough, and the stop lowers the mean.
    assert best_average([240.0] * 11 + [None], 60) == pytest.approx(220)
    assert best_average([240.0] * 6 + [None] * 6, 60) is None


def test_windows_go_by_the_local_date():
    edge = TODAY - timedelta(days=WINDOW_DAYS - 1)
    rides = [
        ride("a", edge, [200.0] * 3),
        ride("b", edge - timedelta(days=1), [250.0] * 3),
        ride("c", TODAY - timedelta(days=2 * WINDOW_DAYS), [900.0] * 3),
    ]
    out = best_efforts([w for w, _ in rides], [s for _, r in rides for s in r], TODAY)["bike"]
    assert out["now"][:3] == [200, 200, None]
    assert out["before"][:3] == [250, 250, None]


def test_no_samples_gives_empty_curves():
    out = best_efforts([{"activity_id": "1", "discipline": "run", "date": TODAY.isoformat()}], [], TODAY)
    assert set(out["run"]["now"]) == {None}
    assert len(out["run"]["now"]) == len(out["run"]["durations"])


def test_endpoint_adds_the_thresholds_in_the_curves_units(monkeypatch):
    class FakeRepo:
        def query(self, flux):
            return []

        def close(self):
            pass

    monkeypatch.setattr(health_router, "InfluxRepo", FakeRepo)
    monkeypatch.setattr(health_router, "get_athlete_profile", lambda: {"ftp_w": 190, "run_threshold_pace_sec_km": 320})
    body = TestClient(app, base_url="http://testserver/api").get("/metrics/best-efforts").json()
    assert body["bike"]["threshold"] == 190
    assert body["run"]["threshold"] == 3.125

    monkeypatch.setattr(health_router, "get_athlete_profile", lambda: {})
    body = TestClient(app, base_url="http://testserver/api").get("/metrics/best-efforts").json()
    assert body["bike"]["threshold"] is None and body["run"]["threshold"] is None

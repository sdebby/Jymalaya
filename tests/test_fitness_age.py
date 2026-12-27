"""
Fitness age: Garmin's one-day payload is parsed defensively, pulled one request
per day without ever raising, stored at midnight UTC, backfilled weekly over a
year on the first sync and daily after that -- and kept out of every Claude
payload. Fakes only -- no Garmin, no InfluxDB, no network.

The payload is trimmed from a live response on 2026-12-27
(/fitnessage-service/fitnessage/v2/{date}).
"""

from __future__ import annotations

import inspect
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

import app.influx.client as influx_client
from app import sync_service
from app.ai import prompt_builder, workout_context
from app.garmin import personal_api
from app.garmin.personal_api import parse_fitness_age, pull_fitness_age
from app.routers import health as health_router
from main import app

from tests.test_recovery import _FakeInfluxDBClient

DAY = {
    "chronologicalAge": 49,
    "fitnessAge": 44.427024934554325,
    "achievableFitnessAge": 42.49011911160787,
    "previousFitnessAge": 43.96870381657972,
    "lastUpdated": "2026-12-26T00:00:00.0",
}


# --- parse_fitness_age -------------------------------------------------------
def test_the_reading_sits_on_the_day_garmin_worked_it_out():
    assert parse_fitness_age(DAY) == {
        "date": "2026-12-26",
        "fitness_age": 44.43,
        "achievable_age": 42.49,
        "actual_age": 49.0,
    }


def test_no_achievable_age_is_a_gap_not_a_missing_reading():
    row = parse_fitness_age({**DAY, "achievableFitnessAge": None})
    assert row["achievable_age"] is None and row["fitness_age"] == 44.43


@pytest.mark.parametrize(
    "payload",
    [
        None,
        [],
        {**DAY, "fitnessAge": None},
        {**DAY, "fitnessAge": 0},
        {**DAY, "fitnessAge": "n/a"},
        {**DAY, "lastUpdated": None},
        {**DAY, "lastUpdated": "soon"},
    ],
)
def test_unreadable_days_are_skipped(payload):
    assert parse_fitness_age(payload) is None


# --- pull_fitness_age --------------------------------------------------------
def test_one_request_per_day_failures_skipped_repeats_merged(monkeypatch):
    calls: list[str] = []

    def fake(path, params=None):
        day = path.rsplit("/", 1)[1]
        assert path == f"/fitnessage-service/fitnessage/v2/{day}"
        calls.append(day)
        if day == "2026-12-25":
            raise personal_api.PersonalApiError("garmin_error", "500", personal_api.ACTION_RETRY)
        if day == "2026-12-24":
            return {**DAY, "lastUpdated": "2026-12-24T00:00:00.0"}
        return DAY  # today's answer is still yesterday's reading

    monkeypatch.setattr(personal_api, "_json", fake)
    monkeypatch.setattr(personal_api, "_token", lambda force=False: "tok")
    monkeypatch.setenv(personal_api.KEY_ENV, "test-key-not-real")
    rows = pull_fitness_age([date(2026, 12, d) for d in (24, 25, 26, 27)])
    assert sorted(calls) == ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]
    assert [r["date"] for r in rows] == ["2026-12-24", "2026-12-26"]


def test_pull_skips_entirely_without_a_key(monkeypatch):
    monkeypatch.delenv(personal_api.KEY_ENV, raising=False)
    monkeypatch.setattr(personal_api, "_json", lambda *a, **k: pytest.fail("must not request"))
    assert pull_fitness_age([date(2026, 12, 27)]) == []


# --- storage and endpoint ----------------------------------------------------
def test_a_missing_achievable_age_is_not_written(monkeypatch):
    monkeypatch.setattr(influx_client, "InfluxDBClient", _FakeInfluxDBClient)
    repo = influx_client.InfluxRepo()
    rows = [{"date": "2026-12-26", "fitness_age": 44.43, "achievable_age": None, "actual_age": 49.0}]
    assert repo.write_fitness_age(rows) == 1
    (line,) = [p.to_line_protocol() for p in repo._write.records]
    midnight = int(datetime(2026, 12, 26, tzinfo=timezone.utc).timestamp())
    assert line == f"fitness_age actual_age=49,fitness_age=44.43 {midnight}"


def test_endpoint_returns_the_stored_rows(monkeypatch):
    seen = {}

    class FakeRepo:
        def query(self, flux):
            seen["flux"] = flux
            return [{"time": datetime(2026, 12, 26, tzinfo=timezone.utc), "fitness_age": 44.43}]

        def close(self):
            pass

    monkeypatch.setattr(health_router, "InfluxRepo", FakeRepo)
    resp = TestClient(app, base_url="http://testserver/api").get("/metrics/fitness-age?days=366")
    assert resp.status_code == 200
    assert '_measurement == "fitness_age"' in seen["flux"] and "-366d" in seen["flux"]
    assert resp.json()[0]["fitness_age"] == 44.43


# --- the sync window ---------------------------------------------------------
class WindowRepo:
    def __init__(self, stored):
        self.stored = stored

    def query(self, flux):
        if self.stored is None:
            raise RuntimeError("store unreadable")
        return [{"fitness_age": 44.4}] if self.stored else []


def test_first_pull_is_weekly_over_a_year_plus_the_window():
    days = sync_service._fitness_age_days(WindowRepo(False), days=4)
    today = date.today()
    assert days[0] == today - timedelta(weeks=52) and days[-1] == today
    assert len(days) == 53 + 3


@pytest.mark.parametrize("stored", [True, None])
def test_later_pulls_and_an_unreadable_store_use_the_incremental_window(stored):
    days = sync_service._fitness_age_days(WindowRepo(stored), days=4)
    assert days == [date.today() - timedelta(days=i) for i in (3, 2, 1, 0)]


# --- not shared with the coach -----------------------------------------------
def test_no_claude_payload_reads_fitness_age():
    for module in (prompt_builder, workout_context):
        assert "fitness_age" not in inspect.getsource(module)

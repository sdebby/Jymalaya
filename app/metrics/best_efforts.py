"""
Best efforts: the highest average power (bike) or speed (run) held for each
duration, over the last WINDOW_DAYS and over the WINDOW_DAYS before them, from
the stored 5 s FIT samples. Pure; the read is in app/routers/health.py.

These are the best of normal training, not tests: a lower number can mean only
that the duration was never pushed. Display only, nothing here reaches Claude.
"""

from __future__ import annotations

from datetime import date, timedelta

SAMPLE_SEC = 5
WINDOW_DAYS = 42
# A window with more missing samples than this is not an effort of that length.
MIN_COVERAGE = 0.9
# A run starts at 1 min: below that GPS speed is noise, not pace.
DURATIONS = {
    "bike": (5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600),
    "run": (60, 120, 300, 600, 1200, 1800, 3600),
}
FIELD = {"bike": "power_w", "run": "speed_mps"}


def _series(rows: list[dict], field: str) -> list[float | None]:
    """The samples on their 5 s activity clock, None where one is missing."""
    slots: dict[int, float] = {}
    for r in rows:
        t, v = r.get("t"), r.get(field)
        if isinstance(t, (int, float)) and isinstance(v, (int, float)) and t >= 0:
            slots[int(t // SAMPLE_SEC)] = float(v)
    return [slots.get(i) for i in range(max(slots) + 1)] if slots else []


def best_average(series: list[float | None], seconds: int) -> float | None:
    """
    The highest mean over any `seconds` in a row. A missing sample counts as 0
    (a short stop is not left out), and a window under MIN_COVERAGE is skipped.
    """
    size = max(1, seconds // SAMPLE_SEC)
    if len(series) < size:
        return None
    best, total, have = 0.0, 0.0, 0
    for i, v in enumerate(series):
        if v is not None:
            total += v
            have += 1
        if i >= size and series[i - size] is not None:
            total -= series[i - size]
            have -= 1
        if i >= size - 1 and have >= MIN_COVERAGE * size:
            best = max(best, total / size)
    return best if best > 0 else None


def best_efforts(workouts: list[dict], samples: list[dict], today: date) -> dict:
    """
    {"window_days", "run": {"durations", "now", "before"}, "bike": {...}}: one
    value per duration (W or m/s), null where no workout lasted that long. The
    windows go by the workout's local `date`, today included.
    """
    now_from = (today - timedelta(days=WINDOW_DAYS - 1)).isoformat()
    before_from = (today - timedelta(days=2 * WINDOW_DAYS - 1)).isoformat()
    by_id: dict[str, list[dict]] = {}
    for r in samples:
        by_id.setdefault(str(r.get("activity_id")), []).append(r)

    best = {s: {"now": {}, "before": {}} for s in DURATIONS}
    for w in workouts:
        sport, day = w.get("discipline"), str(w.get("date") or "")
        if sport not in DURATIONS or not before_from <= day <= today.isoformat():
            continue
        held = best[sport]["now" if day >= now_from else "before"]
        series = _series(by_id.get(str(w.get("activity_id")), []), FIELD[sport])
        for seconds in DURATIONS[sport]:
            value = best_average(series, seconds)
            if value is not None and value > held.get(seconds, 0):
                held[seconds] = round(value, 3)

    return {
        "window_days": WINDOW_DAYS,
        **{
            sport: {
                "durations": list(durations),
                "now": [best[sport]["now"].get(d) for d in durations],
                "before": [best[sport]["before"].get(d) for d in durations],
            }
            for sport, durations in DURATIONS.items()
        },
    }

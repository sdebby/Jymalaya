"""
Prescribed vs done: each workout matched to the session the plan asked for
(app/prescribed.py keeps those), the status of every prescribed session, and
how much of a session was held inside its prescribed targets.

Computed in code, the app/metrics/analysis.py split: Claude reads the result in
the analysis, the plan payload and the coach chat, and never recomputes it.

Matching, per discipline:
1. The athlete's own link (prescribed.LINKS_FILE) wins: a session, or "none"
   (not a planned session).
2. Same day: workout and session paired by the closest duration.
3. A workout still unmatched may take a session from a day either side (a
   swapped day).
One workout matches one session. Brick legs are stored and planned as separate
bike and run sessions, so they match like any other.

Status of a prescribed session: completed (duration within DURATION_TOLERANCE
and TSS within TSS_TOLERANCE of the prescription), modified (matched, outside
them, or another discipline by the athlete's link), missed (its day has passed
with no match), pending (today or later, not done yet). A workout with no match
is extra (only on a day the ledger covers). A session is missed only once a
sync has stored its day's workouts; before that it is pending. A miss is only
reported: nothing reschedules it.

Target hit (target_hit): the session's structure laid over the recorded 30 s
stream by cumulative duration (by the laps when there is one lap per segment),
and for each segment the share of time inside its band -- bike power (else HR),
run pace (else HR), swim pace (else HR), from the bands in
prompts/training_zones.txt. Not applicable, with a reason, for strength, a
workout with no samples, or a session with no target the recording can check:
never a misleading 0.
"""

from __future__ import annotations

import json
import logging
import math
from datetime import date, datetime, timedelta

from app import prescribed
from app.intervals.workout import BIKE_POWER_BANDS, RUN_HR_BANDS, SWIM_PACE_BANDS, _WATTS_RE, _zones

log = logging.getLogger("jymalaya.compliance")

DISCIPLINES = ("swim", "bike", "run", "strength")
SWAP_DAYS = 1
DURATION_TOLERANCE = 0.20
TSS_TOLERANCE = 0.25
# How far either side of a workout the fix-it control offers sessions.
CANDIDATE_DAYS = 2
# What the plan payload and the coach chat look back over.
WINDOW_DAYS = 14

# Target bands for scoring. Open at the easy end of Z1 and the hard end of Z5:
# a recovery segment run slower than Z1, or a VO2 rep above Z5, is not a miss.
# Run pace factors from prompts/training_zones.txt (faster end first).
RUN_PACE_FACTORS = {
    "Z1": (1.29, math.inf),
    "Z2": (1.14, 1.29),
    "Z3": (1.06, 1.14),
    "Z4": (1.00, 1.06),
    "Z5": (0.0, 1.00),
}
# A rounded target is not a cliff: a 30 s average 2% past the edge still counts.
BAND_TOLERANCE = 0.02
# Skip the start of a segment while the effort settles: HR lags by a minute or
# more, pace and power within a bucket. Only when the segment is long enough.
SETTLE_SEC = {"power_w": 30, "pace": 30, "hr": 90}
MIN_SPEED_MPS = {"run": 0.5, "swim": 0.3}


# ---------------------------------------------------------------- dates


def workout_date(w: dict) -> str | None:
    """The athlete's calendar day of a stored workout (the `date` field)."""
    if w.get("date"):
        return str(w["date"])
    t = w.get("time")
    return t.astimezone().date().isoformat() if isinstance(t, datetime) else None


def _days_apart(a: str, b: str) -> int:
    return abs((date.fromisoformat(a) - date.fromisoformat(b)).days)


def _minutes(w: dict) -> float:
    return (w.get("duration_sec") or 0) / 60.0


# ---------------------------------------------------------------- matching


def slots(ledger: dict, start: str, end: str) -> list[dict]:
    """Every prescribed session dated start..end, inclusive."""
    out = []
    for day in sorted(ledger):
        if not start <= day <= end:
            continue
        for i, s in enumerate(ledger[day].get("sessions") or []):
            if isinstance(s, dict):
                out.append({"date": day, "session_index": i, "session": s})
    return out


def _key(slot: dict) -> tuple[str, int]:
    return slot["date"], slot["session_index"]


def match(slot_list: list[dict], workouts: list[dict], links: dict) -> dict:
    """
    activity_id -> {"slot": slot | None, "source": "manual" | "auto"}. Only
    matched workouts and the athlete's "none" links are in it.
    """
    by_key = {_key(s): s for s in slot_list}
    used: set = set()
    out: dict = {}
    for w in workouts:
        aid = str(w.get("activity_id"))
        link = links.get(aid)
        if link == "none":
            out[aid] = {"slot": None, "source": "manual"}
        elif isinstance(link, dict):
            slot = by_key.get((link["date"], link["session_index"]))
            if slot is not None and _key(slot) not in used:
                out[aid] = {"slot": slot, "source": "manual"}
                used.add(_key(slot))
    for max_apart in (0, SWAP_DAYS):
        pairs = []
        for w in workouts:
            aid = str(w.get("activity_id"))
            day = workout_date(w)
            if aid in out or day is None or w.get("discipline") not in DISCIPLINES:
                continue
            for s in slot_list:
                if _key(s) in used or s["session"].get("discipline") != w.get("discipline"):
                    continue
                apart = _days_apart(day, s["date"])
                if apart > max_apart:
                    continue
                planned = s["session"].get("duration_min") or 0
                pairs.append((apart, abs(_minutes(w) - planned), s["date"], s["session_index"], aid, s))
        pairs.sort(key=lambda p: p[:4])
        for *_, aid, s in pairs:
            if aid in out or _key(s) in used:
                continue
            out[aid] = {"slot": s, "source": "auto"}
            used.add(_key(s))
    return out


def status_of(session: dict, workout: dict) -> str:
    """completed or modified, for a matched pair."""
    if session.get("discipline") != workout.get("discipline"):
        return "modified"
    planned_min = session.get("duration_min") or 0
    if planned_min > 0 and abs(_minutes(workout) - planned_min) > planned_min * DURATION_TOLERANCE:
        return "modified"
    planned_tss = session.get("estimated_tss") or 0
    done_tss = workout.get("tss")
    if planned_tss > 0 and done_tss is not None and abs(done_tss - planned_tss) > planned_tss * TSS_TOLERANCE:
        return "modified"
    return "completed"


# ---------------------------------------------------------------- target hit


def _mmss(seconds: float) -> str:
    total = round(seconds)
    return f"{total // 60}:{total % 60:02d}"


def _positive(v) -> float | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= 0:
        return None
    return float(v)


def _open_ends(zones: list[str], lo: float, hi: float) -> tuple[float, float]:
    if zones and zones[0] == "Z1":
        lo = 0.0
    if zones and zones[-1] == "Z5":
        hi = math.inf
    return lo, hi


def _union(bands: dict, zones: list[str]) -> tuple[float, float]:
    return min(bands[z][0] for z in zones), max(bands[z][1] for z in zones)


def segment_band(discipline: str, seg: dict, profile: dict, has: set) -> dict | None:
    """
    The band one segment is scored against: {"metric", "lo", "hi"} with pace
    in seconds per km (run) or per 100 m (swim), or None when the segment has no
    target the recording and the profile can check. `has` is the set of stream
    keys the workout recorded.
    """
    zones = _zones(seg.get("zone"))
    lthr = _positive(profile.get("lthr_bpm"))

    def hr_band():
        if not zones or lthr is None or "hr" not in has:
            return None
        lo, hi = _union(RUN_HR_BANDS, zones)
        lo, hi = _open_ends(zones, lthr * lo / 100, lthr * hi / 100)
        return {"metric": "hr", "lo": lo, "hi": hi}

    if discipline == "bike":
        if "power_w" in has:
            m = _WATTS_RE.match(str(seg.get("target_power_w") or ""))
            ftp = _positive(profile.get("ftp_w"))
            if m:
                lo, hi = sorted((float(m.group(1)), float(m.group(2) or m.group(1))))
            elif zones and ftp is not None:
                lo_pct, hi_pct = _union(BIKE_POWER_BANDS, zones)
                lo, hi = ftp * lo_pct / 100, ftp * hi_pct / 100
            else:
                return hr_band()
            lo, hi = _open_ends(zones or [], lo, hi)
            return {"metric": "power_w", "lo": lo, "hi": hi}
        return hr_band()
    if discipline in ("run", "swim"):
        threshold = _positive(
            profile.get("run_threshold_pace_sec_km" if discipline == "run" else "css_sec_100m")
        )
        if zones and threshold is not None and "speed_mps" in has:
            factors = RUN_PACE_FACTORS if discipline == "run" else SWIM_PACE_BANDS
            fast, slow = min(factors[z][0] for z in zones), max(factors[z][1] for z in zones)
            if discipline == "swim":
                # Open the easy end of Z1 and the hard end of Z5, as for run.
                if zones[0] == "Z1":
                    slow = math.inf
                if zones[-1] == "Z5":
                    fast = 0.0
            # For pace the band is in seconds: lo = fastest, hi = slowest.
            return {"metric": "pace", "lo": threshold * fast, "hi": threshold * slow}
        return hr_band()
    return None


def _value(sample: dict, metric: str, discipline: str) -> float | None:
    if metric == "pace":
        speed = sample.get("speed_mps")
        if not isinstance(speed, (int, float)) or speed < MIN_SPEED_MPS.get(discipline, 0.5):
            return None
        return (1000.0 if discipline == "run" else 100.0) / speed
    v = sample.get(metric)
    return float(v) if isinstance(v, (int, float)) else None


def _in_band(v: float, band: dict) -> bool:
    lo = band["lo"] * (1 - BAND_TOLERANCE)
    hi = band["hi"] * (1 + BAND_TOLERANCE) if math.isfinite(band["hi"]) else math.inf
    return lo <= v <= hi


def format_band(band: dict, discipline: str) -> str:
    lo, hi, metric = band["lo"], band["hi"], band["metric"]
    if metric == "pace":
        unit = "/km" if discipline == "run" else "/100m"
        if not math.isfinite(hi):
            return f"{_mmss(lo)}{unit} or slower"
        if lo <= 0:
            return f"{_mmss(hi)}{unit} or faster"
        return f"{_mmss(lo)}-{_mmss(hi)}{unit}"
    unit = " W" if metric == "power_w" else " bpm"
    if not math.isfinite(hi):
        return f"{round(lo)}{unit} or more"
    if lo <= 0:
        return f"up to {round(hi)}{unit}"
    return f"{round(lo)}-{round(hi)}{unit}"


def _format_value(v: float, metric: str, discipline: str) -> str:
    if metric == "pace":
        return _mmss(v) + ("/km" if discipline == "run" else "/100m")
    return f"{round(v)}" + (" W" if metric == "power_w" else " bpm")


def _segments_of(session: dict) -> list[dict]:
    """The session's structure, or one segment from zones_target when it has none."""
    structure = [s for s in session.get("structure") or [] if isinstance(s, dict)]
    if structure:
        return structure
    zones = sorted(
        z for z, share in (session.get("zones_target") or {}).items()
        if _zones(z) and str(share).strip("% ") not in ("", "0")
    )
    if not zones or not session.get("duration_min"):
        return []
    zone = zones[0] if len(zones) == 1 else f"{zones[0]}-{zones[-1]}"
    return [{"segment": session.get("title") or "Session", "zone": zone, "duration_min": session["duration_min"]}]


def _boundaries(segments: list[dict], laps: list[dict] | None) -> list[tuple[float, float]]:
    lap_secs = [l.get("duration_sec") for l in laps or []]
    if lap_secs and len(lap_secs) == len(segments) and all(_positive(s) for s in lap_secs):
        lengths = [float(s) for s in lap_secs]
    else:
        lengths = [max(0.0, float(s.get("duration_min") or 0) * 60) for s in segments]
    out, t = [], 0.0
    for length in lengths:
        out.append((t, t + length))
        t += length
    return out


def target_hit(
    session: dict, discipline: str, stream: dict | None, profile: dict, laps: list[dict] | None = None
) -> dict:
    """How much of the session was held inside its prescribed targets. Pure."""
    if discipline == "strength" or session.get("discipline") == "strength":
        return {"status": "not_applicable", "reason": "strength sessions have no intensity target"}
    samples = (stream or {}).get("samples") or []
    if not samples:
        return {"status": "not_applicable", "reason": "no recorded samples for this workout"}
    bucket = float((stream or {}).get("bucket_sec") or 30)
    segments = _segments_of(session)
    if not segments:
        return {"status": "not_applicable", "reason": "the prescribed session has no zone targets"}
    has = {k for s in samples for k, v in s.items() if v is not None}
    rows, counted_total, in_total = [], 0.0, 0.0
    for seg, (start, end) in zip(segments, _boundaries(segments, laps)):
        band = segment_band(discipline, seg, profile, has)
        in_seg = [s for s in samples if start <= (s.get("t") or 0) < end]
        row = {
            "segment": seg.get("segment"),
            "zone": seg.get("zone"),
            "planned_min": seg.get("duration_min"),
            "done_min": round(len(in_seg) * bucket / 60, 1),
        }
        if band is None:
            row["in_target_pct"] = None
            rows.append(row)
            continue
        row["target"] = format_band(band, discipline)
        settle = SETTLE_SEC[band["metric"]]
        if end - start > 2 * settle:
            in_seg = [s for s in in_seg if (s.get("t") or 0) >= start + settle]
        values = [v for v in (_value(s, band["metric"], discipline) for s in in_seg) if v is not None]
        if not values:
            row["in_target_pct"] = None
            rows.append(row)
            continue
        hits = sum(1 for v in values if _in_band(v, band))
        row["average"] = _format_value(sum(values) / len(values), band["metric"], discipline)
        row["in_target_pct"] = round(100 * hits / len(values))
        counted_total += len(values) * bucket
        in_total += hits * bucket
        rows.append(row)
    if counted_total <= 0:
        return {
            "status": "not_applicable",
            "reason": "no segment had a target the recording or the profile thresholds could check",
            "segments": rows,
        }
    return {"status": "ok", "pct": round(100 * in_total / counted_total), "segments": rows}


# ---------------------------------------------------------------- the window


def _row_for(slot: dict, workout: dict | None, entry: dict | None, synced_through: str) -> dict:
    s = slot["session"]
    row = {
        "date": slot["date"],
        "discipline": s.get("discipline"),
        "title": s.get("title"),
        "type": s.get("type"),
        "prescribed_min": s.get("duration_min"),
        "prescribed_tss": s.get("estimated_tss"),
    }
    if workout is None:
        # Missed only once the day's workouts are known to be stored: a day
        # after the last sync may hold a workout not synced yet.
        row["status"] = "missed" if slot["date"] < synced_through else "pending"
        return row
    row.update(
        status=status_of(s, workout),
        activity_id=str(workout.get("activity_id")),
        done_min=round(_minutes(workout)),
        done_tss=round(workout["tss"]) if isinstance(workout.get("tss"), (int, float)) else None,
    )
    if workout_date(workout) != slot["date"]:
        row["done_date"] = workout_date(workout)
    if entry and entry.get("source") == "manual":
        row["linked_by_athlete"] = True
    return row


def _extra_row(w: dict) -> dict:
    return {
        "date": workout_date(w),
        "discipline": w.get("discipline"),
        "title": w.get("title"),
        "status": "extra",
        "activity_id": str(w.get("activity_id")),
        "done_min": round(_minutes(w)),
        "done_tss": round(w["tss"]) if isinstance(w.get("tss"), (int, float)) else None,
    }


def _week_start(day: str) -> str:
    d = date.fromisoformat(day)
    return (d - timedelta(days=d.weekday())).isoformat()


def weekly_totals(rows: list[dict]) -> list[dict]:
    """Monday-start weeks, per discipline: planned vs done TSS and minutes, status counts."""
    weeks: dict[str, dict] = {}
    for r in rows:
        if r["status"] == "pending" or not r.get("date"):
            continue
        week = weeks.setdefault(_week_start(r["date"]), {})
        d = week.setdefault(
            r.get("discipline") or "other",
            {"planned_tss": 0, "done_tss": 0, "planned_min": 0, "done_min": 0,
             "completed": 0, "modified": 0, "missed": 0, "extra": 0},
        )
        d["planned_tss"] += round(r.get("prescribed_tss") or 0)
        d["planned_min"] += round(r.get("prescribed_min") or 0)
        d["done_tss"] += r.get("done_tss") or 0
        d["done_min"] += r.get("done_min") or 0
        d[r["status"]] += 1
    return [{"week_start": w, "disciplines": weeks[w]} for w in sorted(weeks)]


def build_rows(
    ledger: dict, workouts: list[dict], links: dict, start: str, end: str, synced_through: str
) -> tuple[list[dict], dict]:
    """
    The prescribed sessions dated start..end with their status, plus the
    extra workouts done in that range. Returns (rows, matches). Pure.

    `synced_through`: a session dated before it with no match is missed; on or
    after it, pending. An extra is reported only on a day the ledger covers --
    a workout from before prescriptions were kept is not extra, just unknown.
    """
    slot_list = slots(ledger, start, end)
    matches = match(slot_list, workouts, links)
    by_slot = {_key(m["slot"]): (aid, m) for aid, m in matches.items() if m["slot"] is not None}
    by_id = {str(w.get("activity_id")): w for w in workouts}
    rows = []
    for s in slot_list:
        aid, entry = by_slot.get(_key(s), (None, None))
        rows.append(_row_for(s, by_id.get(aid) if aid else None, entry, synced_through))
    for w in workouts:
        aid = str(w.get("activity_id"))
        day = workout_date(w)
        if w.get("discipline") not in DISCIPLINES or not day or not start <= day <= end:
            continue
        if day not in ledger:
            continue
        m = matches.get(aid)
        if m is None or m["slot"] is None:
            rows.append(_extra_row(w))
    rows.sort(key=lambda r: (r.get("done_date") or r["date"] or "", r["date"] or ""))
    return rows, matches


# ---------------------------------------------------------------- I/O edge

_HIT_CACHE: dict = {}


def _thresholds(profile: dict) -> tuple:
    return tuple(profile.get(k) for k in ("ftp_w", "lthr_bpm", "run_threshold_pace_sec_km", "css_sec_100m"))


def hit_for(repo, workout: dict, session: dict, profile: dict) -> dict:
    """target_hit for a stored workout, cached in memory (samples never change)."""
    from app.workout_detail import bucket_stream, stored_laps, stored_samples

    aid = str(workout.get("activity_id"))
    key = (aid, json.dumps(session, sort_keys=True), _thresholds(profile))
    if key in _HIT_CACHE:
        return _HIT_CACHE[key]
    rows = stored_samples(repo, aid)
    stream = bucket_stream(rows, workout.get("duration_sec")) if rows else None
    laps = stored_laps(repo, aid) if rows else []
    result = target_hit(session, workout.get("discipline") or "", stream, profile, laps)
    _HIT_CACHE[key] = result
    return result


def _stored_workouts(repo, days: int) -> list[dict]:
    from app.influx.client import drop_split_brick_parents
    from app.influx.queries import workouts_last_n_days

    return drop_split_brick_parents(repo.query(workouts_last_n_days(days)))


def synced_through(today: date) -> str:
    """
    The first calendar day whose workouts may not be stored yet: today while a
    sync is building the plan (it has just stored everything), else the local
    day of the last successful sync, never later than today.
    """
    from app import sync_service

    if sync_service.SYNC_PHASE.get("phase") == "coach":
        return today.isoformat()
    try:
        last = datetime.fromisoformat(sync_service.get_status().get("last_sync") or "")
    except (TypeError, ValueError):
        return today.isoformat()
    return min(last.astimezone().date(), today).isoformat()


def window(days: int = WINDOW_DAYS, today: date | None = None) -> dict | None:
    """
    Prescribed vs done over the last `days` days, through today: the block the
    plan payload and the coach chat carry. None when the ledger has nothing in
    the window. Never raises.
    """
    try:
        return _window(days, today or date.today())
    except Exception:
        log.warning("Could not build prescribed vs done", exc_info=True)
        return None


def _window(days: int, today: date) -> dict | None:
    from app.config import get_athlete_profile
    from app.influx.client import InfluxRepo

    ledger = prescribed.load_ledger()
    start = (today - timedelta(days=days - 1)).isoformat()
    end = today.isoformat()
    if not slots(ledger, start, end):
        return None
    profile = get_athlete_profile()
    repo = InfluxRepo()
    try:
        workouts = _stored_workouts(repo, days + SWAP_DAYS + 1)
        rows, matches = build_rows(
            ledger, workouts, prescribed.load_links(), start, end, synced_through(today)
        )
        by_id = {str(w.get("activity_id")): w for w in workouts}
        for r in rows:
            aid = r.get("activity_id")
            if r["status"] in ("completed", "modified") and aid in by_id:
                hit = hit_for(repo, by_id[aid], matches[aid]["slot"]["session"], profile)
                r["target_hit_pct"] = hit.get("pct") if hit.get("status") == "ok" else None
    finally:
        repo.close()
    return {"from": start, "to": end, "sessions": rows, "weekly": weekly_totals(rows)}


def prescription_for(activity_id: str, today: date | None = None) -> dict | None:
    """
    The prescribed session a stored workout is matched to, with its status,
    target hit and the sessions the athlete could link it to instead. None when
    the workout is not stored.
    """
    from app.config import get_athlete_profile
    from app.influx.client import InfluxRepo, drop_split_brick_parents
    from app.influx.queries import workout_by_activity_id

    today = today or date.today()
    repo = InfluxRepo()
    try:
        found = drop_split_brick_parents(repo.query(workout_by_activity_id(activity_id)))
        if not found:
            return None
        workout = found[-1]
        day = workout_date(workout)
        if not day:
            return None
        d = date.fromisoformat(day)
        start = (d - timedelta(days=CANDIDATE_DAYS + SWAP_DAYS)).isoformat()
        end = (d + timedelta(days=CANDIDATE_DAYS + SWAP_DAYS)).isoformat()
        ledger = prescribed.load_ledger()
        links = prescribed.load_links()
        span = max((today - date.fromisoformat(start)).days + 1, 1)
        workouts = [w for w in _stored_workouts(repo, span) if start <= (workout_date(w) or "") <= end]
        if not any(str(w.get("activity_id")) == activity_id for w in workouts):
            workouts.append(workout)
        slot_list = slots(ledger, start, end)
        matches = match(slot_list, workouts, links)
        entry = matches.get(activity_id)
        result: dict = {
            "activity_id": activity_id,
            "source": entry["source"] if entry else "auto",
            "match": None,
        }
        if entry and entry["slot"] is not None:
            slot = entry["slot"]
            hit = hit_for(repo, workout, slot["session"], get_athlete_profile())
            result["match"] = {
                "date": slot["date"],
                "session_index": slot["session_index"],
                "session": slot["session"],
                "status": status_of(slot["session"], workout),
                "target_hit": hit,
            }
        taken = {
            _key(m["slot"]): aid for aid, m in matches.items()
            if m["slot"] is not None and aid != activity_id
        }
        near = [
            s for s in slot_list if _days_apart(s["date"], day) <= CANDIDATE_DAYS
        ]
        near.sort(key=lambda s: (s["session"].get("discipline") != workout.get("discipline"),
                                 _days_apart(s["date"], day), s["date"], s["session_index"]))
        result["candidates"] = [
            {
                "date": s["date"],
                "session_index": s["session_index"],
                "discipline": s["session"].get("discipline"),
                "title": s["session"].get("title"),
                "duration_min": s["session"].get("duration_min"),
                "taken_by": taken.get(_key(s)),
            }
            for s in near
        ]
        return result
    finally:
        repo.close()


def clear_cache() -> None:
    _HIT_CACHE.clear()

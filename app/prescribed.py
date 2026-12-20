"""
The ledger of prescribed sessions: what the plan asked for on each day, kept
after the plan has moved on.

data/latest_recommendation.json is rewritten on every sync, so once a day has
passed the session prescribed for it used to be gone, and nothing could compare
what was done with what was asked (app/compliance.py does that now). Every write
of the plan file copies its days, today and later, into
data/prescribed_sessions.json, keyed by date. Things easy to re-break:

- A past day is never rewritten: it is the record of what was asked.
- Today is frozen once a workout is stored for today. The sync stores the
  morning's workout before it regenerates the plan, and _drop_completed_sessions
  then removes the done session from today's plan; rewriting today from that
  plan would erase the prescription the workout is judged against.
- Session indices are the ledger's own, so a manual link (LINKS_FILE) to
  (date, session_index) stays valid after any later plan rewrite.

Days older than RETENTION_DAYS are pruned on write. DELETE /api/data clears
both files.
"""

from __future__ import annotations

import copy
import json
import logging
import os
from datetime import date, datetime, timedelta, timezone

from app.config import ROOT

log = logging.getLogger("jymalaya.prescribed")

PRESCRIBED_FILE = ROOT / "data" / "prescribed_sessions.json"
# activity_id -> {"date", "session_index"} or "none" (not a planned session):
# the athlete's own correction of the automatic match.
LINKS_FILE = ROOT / "data" / "prescribed_links.json"

RETENTION_DAYS = 90


def _read(path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(path, data: dict) -> None:
    """Atomic: a crash mid-write never leaves half a ledger."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def load_ledger() -> dict:
    """date -> {"sessions", "is_rest_day", "recorded_at", "plan_generated_at"}."""
    return {d: e for d, e in _read(PRESCRIBED_FILE).items() if isinstance(e, dict)}


def _workout_logged_on(day: str) -> bool:
    """
    Whether a workout is stored for this calendar day. When storage cannot be
    read the answer is True: keeping a prescription that should have been
    updated costs less than erasing the one a workout is judged against.
    """
    from app.influx.client import InfluxRepo, drop_split_brick_parents
    from app.influx.queries import workouts_last_n_days

    try:
        repo = InfluxRepo()
        try:
            rows = drop_split_brick_parents(repo.query(workouts_last_n_days(2)))
        finally:
            repo.close()
    except Exception:
        log.warning("Could not read today's workouts; today's prescription is kept", exc_info=True)
        return True
    return any(r.get("date") == day for r in rows)


def record_plan(plan: dict, *, today: date | None = None, done_today: bool | None = None) -> None:
    """
    Copy the plan's days, from today on, into the ledger. Never raises: the
    ledger must never fail a plan write.

    `done_today` says whether a workout is already stored for today; None asks
    storage, and only when today already has an entry that could be frozen.
    """
    try:
        _record(plan, today or date.today(), done_today)
    except Exception:
        log.warning("Could not record the prescribed sessions", exc_info=True)


def _record(plan: dict, today: date, done_today: bool | None) -> None:
    ledger = load_ledger()
    today_iso = today.isoformat()
    now = datetime.now(timezone.utc).isoformat()
    generated = ((plan or {}).get("_meta") or {}).get("generated_at")
    changed = False
    for day in (plan or {}).get("days") or []:
        if not isinstance(day, dict):
            continue
        day_iso = day.get("date")
        try:
            if date.fromisoformat(str(day_iso)) < today:
                continue  # a past day is the record of what was asked
        except ValueError:
            continue
        if day_iso == today_iso and day_iso in ledger:
            if done_today is None:
                done_today = _workout_logged_on(today_iso)
            if done_today:
                continue
        sessions = [s for s in day.get("sessions") or [] if isinstance(s, dict)]
        ledger[day_iso] = {
            "sessions": copy.deepcopy(sessions),
            "is_rest_day": bool(day.get("is_rest_day")),
            "recorded_at": now,
            "plan_generated_at": generated,
        }
        changed = True
    cutoff = (today - timedelta(days=RETENTION_DAYS)).isoformat()
    pruned = {d: e for d, e in ledger.items() if d >= cutoff}
    if changed or len(pruned) != len(ledger):
        _write(PRESCRIBED_FILE, dict(sorted(pruned.items())))


def load_links() -> dict:
    out = {}
    for activity_id, link in _read(LINKS_FILE).items():
        if link == "none" or (
            isinstance(link, dict)
            and isinstance(link.get("date"), str)
            and isinstance(link.get("session_index"), int)
        ):
            out[activity_id] = link
    return out


def set_link(activity_id: str, link: dict | str | None) -> None:
    """A manual match: {"date", "session_index"}, "none", or None to go back to auto."""
    links = load_links()
    if link is None:
        links.pop(activity_id, None)
    else:
        links[activity_id] = link
    _write(LINKS_FILE, links)


def clear() -> str:
    """Delete the ledger and the manual links (the full data reset)."""
    removed = 0
    for path in (PRESCRIBED_FILE, LINKS_FILE):
        try:
            path.unlink()
            removed += 1
        except FileNotFoundError:
            pass
        except OSError as e:
            return f"failed ({e})"
    return "deleted" if removed else "absent"

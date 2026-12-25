"""
Plan mutation layer for the coach's plan-editing tools.

Operates directly on data/latest_recommendation.json (the source of truth read
by GET /recommend/latest). Sessions are addressed by (date, session_index) —
the plan JSON has no per-session IDs. Each public function is a complete
load -> validate -> mutate -> save cycle, so a failure in one tool call never
loses the edits of an earlier call in the same coach turn.

Every edit is also saved as an athlete request (app/plan_requests.py): the
edited day, as it stands after the edit, survives the next plan rebuild when
the athlete chooses to keep their changes. `note` is what the athlete asked
for, in their terms.
"""

from __future__ import annotations

import copy
import json
from datetime import date as date_type
from datetime import datetime, timezone

from app import plan_requests, prescribed
from app.config import ROOT
from app.models import PlanSessionEdit

# Owned here (not in recommend_service) to avoid a circular import:
# recommend_service -> ai.claude -> plan_editor. recommend_service re-imports it.
LATEST_FILE = ROOT / "data" / "latest_recommendation.json"


class PlanEditError(ValueError):
    """A plan edit could not be applied; the message is safe to show the model."""


def _load_plan() -> dict:
    if not LATEST_FILE.exists():
        raise PlanEditError(
            "No generated plan exists yet — ask the athlete to trigger a recommendation first."
        )
    try:
        plan = json.loads(LATEST_FILE.read_text(encoding="utf-8"))
    except (ValueError, OSError) as e:
        raise PlanEditError(f"The stored plan could not be read: {e}") from e
    if not isinstance(plan, dict) or not isinstance(plan.get("days"), list):
        raise PlanEditError("The stored plan has no days[] — regenerate the plan.")
    return plan


def _save_plan(plan: dict, dates: list[str], note: str | None, by: str = "coach") -> None:
    """Write the edited plan, then save the touched days as athlete requests."""
    meta = plan.setdefault("_meta", {})
    meta["modified_at"] = datetime.now(timezone.utc).isoformat()
    meta["modified_by"] = by
    for day in plan["days"]:
        if day.get("date") in dates:
            day["athlete_requested"] = True
    LATEST_FILE.parent.mkdir(parents=True, exist_ok=True)
    LATEST_FILE.write_text(json.dumps(plan, indent=2), encoding="utf-8")
    plan_requests.pin_days(plan, dates, note)
    prescribed.record_plan(plan)


def _find_day(plan: dict, date: str) -> dict:
    for day in plan["days"]:
        if day.get("date") == date:
            day.setdefault("sessions", [])
            return day
    valid = ", ".join(str(d.get("date")) for d in plan["days"])
    raise PlanEditError(f"No plan day with date {date!r}. Valid dates: {valid}.")


def _get_session(day: dict, index: int) -> dict:
    sessions = day.get("sessions") or []
    if not isinstance(index, int) or index < 0 or index >= len(sessions):
        raise PlanEditError(
            f"Day {day.get('date')} has {len(sessions)} session(s); "
            f"session_index {index} is out of range (zero-based)."
        )
    return sessions[index]


def find_session(date: str, session_index: int) -> dict:
    """
    A copy of the session at (date, session_index), for readers outside the
    coach tools (Send to device). Read-only: nothing is saved.
    """
    return copy.deepcopy(_get_session(_find_day(_load_plan(), date), session_index))


def _normalize_rest_flag(day: dict) -> None:
    day["is_rest_day"] = not day["sessions"]


def _segment_kind(seg: dict) -> str | None:
    name = str(seg.get("segment") or "").lower()
    for ch in " -_":
        name = name.replace(ch, "")
    if "warmup" in name:
        return "warmup"
    if "cooldown" in name:
        return "cooldown"
    return None


def order_segments(structure: list | None) -> list | None:
    """
    Put a session's warmup first and its cooldown last, keeping the rest in order.

    The model balances segment durations against the session total by tacking a
    segment on wherever it ends, which once left "Recovery 5" after the cooldown.
    Applied only when there is at most one of each: a multi-leg session written
    as one (a cooldown per leg) can legitimately have one mid-session.
    """
    if not isinstance(structure, list) or not all(isinstance(s, dict) for s in structure):
        return structure
    kinds = [_segment_kind(s) for s in structure]
    if kinds.count("warmup") > 1 or kinds.count("cooldown") > 1:
        return structure
    return (
        [s for s, k in zip(structure, kinds) if k == "warmup"]
        + [s for s, k in zip(structure, kinds) if k is None]
        + [s for s, k in zip(structure, kinds) if k == "cooldown"]
    )


def _validated(session: dict) -> dict:
    out = PlanSessionEdit.model_validate(session).model_dump(exclude_none=True)
    if "structure" in out:
        out["structure"] = order_segments(out["structure"])
    return out


def _identity(session: dict) -> dict:
    """What a session is recognised by when it is checked again later."""
    return {k: session.get(k) for k in ("discipline", "title", "duration_min")}


# How far a proposed workout's steps may be from its stated length, in minutes.
STRUCTURE_TOLERANCE_MIN = 1


def preview_session(
    date: str | None, session: dict, session_index: int | None = None
) -> dict:
    """
    A workout the coach shows in the chat without saving it (show_workout).

    Same validation as an edit, plus its steps must add up to its length: the
    athlete sees both side by side. `session_index` names the session it would
    replace; `replaces` keeps what that session was, for save_proposed. With no
    date it is a workout for no plan day, and cannot be saved.
    """
    shown = _validated(session)
    minutes = [seg.get("duration_min") for seg in shown.get("structure") or []]
    if minutes and all(minutes):
        total = sum(minutes)
        if abs(total - shown["duration_min"]) > STRUCTURE_TOLERANCE_MIN:
            raise PlanEditError(
                f"The structure adds up to {total:g} min but duration_min is "
                f"{shown['duration_min']:g}. Fix the segments and call again."
            )
    out = {"date": None, "day_name": None, "session_index": None, "session": shown, "saved": False}
    if not date:
        return out
    day = _find_day(_load_plan(), date)
    if date < date_type.today().isoformat():
        raise PlanEditError(f"{date} has passed.")
    out.update(date=date, day_name=date_type.fromisoformat(date).strftime("%A"))
    if session_index is not None:
        out["replaces"] = _identity(_get_session(day, session_index))
        out["session_index"] = session_index
    return out


def save_proposed(
    date: str,
    session: dict,
    session_index: int | None = None,
    replaces: dict | None = None,
    *,
    note: str | None = None,
) -> dict:
    """
    Save a workout the coach showed (the Save to plan button), exactly as shown.

    The plan can have changed since (a drag, a re-plan), and the index would
    then name another session, so a replacement is refused unless the session
    there is still the one it was shown against.
    """
    if session_index is None:
        return add_session(date, session, note=note)
    current = _identity(_get_session(_find_day(_load_plan(), date), session_index))
    if replaces is None or current != _identity(replaces):
        raise PlanEditError(
            "The plan has changed since the coach showed this workout. Ask for it again."
        )
    return update_session(date, session_index, session, note=note)


def _result(day: dict, **extra) -> dict:
    return {
        "ok": True,
        "date": day.get("date"),
        "day_is_rest_day": day.get("is_rest_day"),
        "day_sessions": len(day.get("sessions") or []),
        **extra,
    }


def update_session(
    date: str, session_index: int, session: dict, *, note: str | None = None
) -> dict:
    """Replace the whole session at (date, session_index) with `session`."""
    new_session = _validated(session)
    plan = _load_plan()
    day = _find_day(plan, date)
    _get_session(day, session_index)  # validates the index
    day["sessions"][session_index] = new_session
    _normalize_rest_flag(day)
    _save_plan(plan, [date], note)
    return _result(day, session_index=session_index)


def move_session(
    from_date: str, session_index: int, to_date: str, *, note: str | None = None, by: str = "coach"
) -> dict:
    """Move a session to another plan day (appended at the end of that day)."""
    plan = _load_plan()
    src = _find_day(plan, from_date)
    dst = _find_day(plan, to_date)
    _get_session(src, session_index)
    session = src["sessions"].pop(session_index)
    dst["sessions"].append(session)
    _normalize_rest_flag(src)
    _normalize_rest_flag(dst)
    # Both days changed: the source lost a session the athlete moved away.
    _save_plan(plan, [from_date, to_date], note, by)
    return _result(dst, moved_from=from_date, session_index=len(dst["sessions"]) - 1)


def remove_session(date: str, session_index: int, *, note: str | None = None) -> dict:
    """Delete the session at (date, session_index)."""
    plan = _load_plan()
    day = _find_day(plan, date)
    _get_session(day, session_index)
    day["sessions"].pop(session_index)
    _normalize_rest_flag(day)
    _save_plan(plan, [date], note)
    return _result(day)


def add_session(date: str, session: dict, *, note: str | None = None) -> dict:
    """Append a new session to the given plan day."""
    new_session = _validated(session)
    plan = _load_plan()
    day = _find_day(plan, date)
    day["sessions"].append(new_session)
    _normalize_rest_flag(day)
    _save_plan(plan, [date], note)
    return _result(day, session_index=len(day["sessions"]) - 1)

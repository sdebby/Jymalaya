"""Post-workout analysis endpoints (PRD section 7.9)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Path, Query
from pydantic import BaseModel, Field

from app import compliance, prescribed
from app.schedule_store import follow_prescribed

from app.ai.claude import ClaudeError
from app.analysis_service import (
    AnalysisError,
    DetailNotStored,
    analyze_workout,
    cached_analysis,
    forget_analysis,
    workout_streams,
)

router = APIRouter(tags=["analysis"])

# activity_id becomes a cache filename, so it is constrained here rather than
# sanitized later: this rejects path traversal before the value is ever joined to
# ANALYSIS_DIR. Real ids are digits, with a _bike/_run suffix on brick legs.
ActivityId = Path(pattern=r"^[A-Za-z0-9_-]+$", max_length=64)


@router.get("/workouts/{activity_id}/analysis")
def get_workout_analysis(activity_id: str = ActivityId):
    """The cached analysis for this workout; 404 when it has not been analyzed."""
    analysis = cached_analysis(activity_id)
    if analysis is None:
        raise HTTPException(status_code=404, detail="This workout has not been analyzed yet.")
    return analysis


@router.get("/workouts/{activity_id}/streams")
def get_workout_streams(activity_id: str = ActivityId):
    """
    The workout's stored samples (time, HR, power, speed, elevation, cadence)
    for the modal's graphs, plus power-zone seconds for a ride. 404 when the
    workout is unknown or no samples were stored for it.
    """
    try:
        return workout_streams(activity_id)
    except AnalysisError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.post("/workouts/{activity_id}/analyze")
def post_workout_analysis(
    activity_id: str = ActivityId,
    force: bool = Query(False, description="Re-analyze even when a cached analysis exists"),
):
    """
    Analyze a completed workout: read its stored samples, laps and planned
    workout, derive the coaching metrics, and have Claude review it. Returns the cached analysis
    unless `force`.
    """
    try:
        return analyze_workout(activity_id, force=force)
    except DetailNotStored as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except AnalysisError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ClaudeError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e


@router.get("/workouts/{activity_id}/prescribed")
def get_workout_prescribed(activity_id: str = ActivityId):
    """
    The session the plan prescribed for this workout (matched in code, or by
    the athlete), its status and target hit, and the sessions within two days
    the athlete could link it to instead.
    """
    found = compliance.prescription_for(activity_id)
    if found is None:
        raise HTTPException(status_code=404, detail=f"No stored workout with activity_id {activity_id}.")
    # Off in Settings: the modal hides its Prescribed line.
    return {**found, "enabled": follow_prescribed()}


class PrescribedLink(BaseModel):
    date: str | None = Field(None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    session_index: int | None = Field(None, ge=0)
    none: bool = False


@router.put("/workouts/{activity_id}/prescribed")
def put_workout_prescribed(body: PrescribedLink, activity_id: str = ActivityId):
    """
    Link the workout to a prescribed session by hand ({date, session_index}),
    or mark it as not a planned session ({none: true}). The cached analysis is
    dropped, since it was judged against the old match.
    """
    if body.none:
        link: dict | str = "none"
    else:
        if body.date is None or body.session_index is None:
            raise HTTPException(status_code=422, detail="Give date and session_index, or none: true.")
        sessions = (prescribed.load_ledger().get(body.date) or {}).get("sessions") or []
        if body.session_index >= len(sessions):
            raise HTTPException(status_code=404, detail="No prescribed session at that date and index.")
        link = {"date": body.date, "session_index": body.session_index}
    found = compliance.prescription_for(activity_id)
    if found is None:
        raise HTTPException(status_code=404, detail=f"No stored workout with activity_id {activity_id}.")
    prescribed.set_link(activity_id, link)
    forget_analysis(activity_id)
    return compliance.prescription_for(activity_id)


@router.delete("/workouts/{activity_id}/prescribed")
def delete_workout_prescribed(activity_id: str = ActivityId):
    """Forget the athlete's own link: the workout is matched automatically again."""
    prescribed.set_link(activity_id, None)
    forget_analysis(activity_id)
    found = compliance.prescription_for(activity_id)
    if found is None:
        raise HTTPException(status_code=404, detail=f"No stored workout with activity_id {activity_id}.")
    return found

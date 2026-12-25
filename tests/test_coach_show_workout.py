"""
Workouts the coach draws in the chat: the show_workout tool (saves nothing), the
list POST /coach returns, and POST /recommend/session, the card's Save to plan
button. Claude is scripted and the plan is a temp file.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import plan_editor, plan_requests
from app.ai import claude
from app.routers import coach as coach_router
from main import app

api = TestClient(app, base_url="http://testserver/api")

YESTERDAY, TODAY, TOMORROW, DAY_2 = (
    (date.today() + timedelta(days=d)).isoformat() for d in (-1, 0, 1, 2)
)
OLD_RIDE = {"discipline": "bike", "title": "4 x 3 min", "duration_min": 60, "estimated_tss": 65}


def _ride(main_min: float = 60) -> dict:
    return {
        "discipline": "bike",
        "title": "Long VO2max ride",
        "duration_min": 90,
        "estimated_tss": 95,
        "structure": [
            {"segment": "Warmup", "duration_min": 20, "zone": "Z2"},
            {"segment": "Steady", "duration_min": main_min, "zone": "Z2"},
            {"segment": "Cooldown", "duration_min": 10, "zone": "Z1"},
        ],
    }


@pytest.fixture()
def plan_file(tmp_path, monkeypatch):
    f = tmp_path / "latest_recommendation.json"
    days = [
        {"date": d, "day_name": d, "is_rest_day": False, "sessions": [dict(OLD_RIDE)]}
        for d in (YESTERDAY, TODAY, TOMORROW)
    ] + [{"date": DAY_2, "day_name": DAY_2, "is_rest_day": True, "sessions": []}]
    f.write_text(json.dumps({"days": days}), encoding="utf-8")
    monkeypatch.setattr(plan_editor, "LATEST_FILE", f)
    return f


def _sessions(plan_file, day: str) -> list[dict]:
    plan = json.loads(plan_file.read_text(encoding="utf-8"))
    return next(d for d in plan["days"] if d["date"] == day)["sessions"]


def _script(monkeypatch, *rounds):
    """Each round is a list of (tool, input) calls; a final text reply follows."""
    calls = []
    responses = [
        SimpleNamespace(
            stop_reason="tool_use",
            content=[
                SimpleNamespace(type="tool_use", id=f"t{i}", name=n, input=inp)
                for i, (n, inp) in enumerate(r)
            ],
        )
        for r in rounds
    ] + [SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text="Done.")])]

    def create(**kwargs):
        calls.append(kwargs)
        return responses[len(calls) - 1]

    client = SimpleNamespace(messages=SimpleNamespace(create=create))
    monkeypatch.setattr(claude, "_client", lambda: client)
    return calls


def _turn(monkeypatch, *rounds):
    calls = _script(monkeypatch, *rounds)
    shown: list[dict] = []
    _, plan_updated, _ = claude.coach_reply("make it 1:30", [], "ctx", shown=shown)
    return shown, plan_updated, calls


# --- show_workout --------------------------------------------------------------

def test_showing_a_workout_saves_nothing(plan_file, monkeypatch):
    before = plan_file.read_text(encoding="utf-8")
    shown, plan_updated, calls = _turn(
        monkeypatch,
        [("show_workout", {"date": TOMORROW, "session_index": 0, "session": _ride(), "athlete_request": "1:30 ride"})],
    )
    assert plan_updated is False
    assert plan_file.read_text(encoding="utf-8") == before
    assert plan_requests.active_requests() == []
    [w] = shown
    assert (w["date"], w["session_index"], w["saved"]) == (TOMORROW, 0, False)
    assert w["day_name"] == date.fromisoformat(TOMORROW).strftime("%A")
    assert w["session"]["title"] == "Long VO2max ride"
    assert w["replaces"] == {"discipline": "bike", "title": "4 x 3 min", "duration_min": 60}
    assert w["request"] == "1:30 ride"
    # The model is told it is not saved and not to write the steps out.
    [result] = calls[1]["messages"][-1]["content"]
    assert result["content"] == claude.SHOWN_RESULT and not result["is_error"]


def test_a_structure_that_does_not_add_up_goes_back_to_the_model(plan_file, monkeypatch):
    call = {"date": TOMORROW, "session_index": 0, "athlete_request": "x"}
    shown, _, calls = _turn(
        monkeypatch,
        [("show_workout", {**call, "session": _ride(55)})],
        [("show_workout", {**call, "session": _ride()})],
    )
    assert "adds up to 85 min" in calls[1]["messages"][2]["content"][0]["content"]
    assert len(shown) == 1


def test_a_workout_for_no_plan_day(plan_file):
    w = plan_editor.preview_session(None, _ride())
    assert w["date"] is None and w["session_index"] is None and w["saved"] is False


@pytest.mark.parametrize("day,index", [(YESTERDAY, 0), (TOMORROW, 3), ("2001-01-01", None)])
def test_an_unusable_address_is_refused(plan_file, day, index):
    with pytest.raises(plan_editor.PlanEditError):
        plan_editor.preview_session(day, _ride(), index)


# --- saved sessions are drawn too -----------------------------------------------

def test_a_saved_session_replaces_its_proposal(plan_file, monkeypatch):
    call = {"date": TOMORROW, "session_index": 0, "session": _ride(), "athlete_request": "x"}
    shown, plan_updated, _ = _turn(
        monkeypatch, [("show_workout", call)], [("update_plan_session", call)]
    )
    assert plan_updated is True
    [w] = shown
    assert w["saved"] is True and w["session_index"] == 0
    assert w["session"]["duration_min"] == 90


def test_a_saved_session_follows_a_move_and_leaves_on_removal(plan_file, monkeypatch):
    add = ("add_plan_session", {"date": TOMORROW, "session": _ride(), "athlete_request": "x"})
    move = ("move_plan_session", {"from_date": TOMORROW, "session_index": 1, "to_date": DAY_2, "athlete_request": "x"})
    shown, _, _ = _turn(monkeypatch, [add], [move])
    assert [(w["date"], w["session_index"]) for w in shown] == [(DAY_2, 0)]

    # Removing the session before it shifts its index; removing it drops it.
    first = ("remove_plan_session", {"date": TOMORROW, "session_index": 0, "athlete_request": "x"})
    shown, _, _ = _turn(monkeypatch, [add], [first])
    assert [(w["date"], w["session_index"]) for w in shown] == [(TOMORROW, 0)]
    shown, _, _ = _turn(monkeypatch, [add], [("remove_plan_session", {**first[1], "session_index": 1})])
    assert shown == []


# --- POST /coach ------------------------------------------------------------------

def _route(monkeypatch, body, reply="Here you go."):
    seen = {}

    def fake_reply(message, history, context, *, tools=True, shown=None):
        seen["context"] = context
        shown.append({"date": TOMORROW, "session": _ride(), "saved": False})
        return reply, False, False

    monkeypatch.setattr(coach_router, "coach_reply", fake_reply)
    monkeypatch.setattr(coach_router, "build_coach_context", lambda: "ATHLETE CONTEXT")
    monkeypatch.setattr(coach_router, "build_general_coach_context", lambda: "GENERAL CONTEXT")
    return api.post("/coach", json={"message": "hi", **body}), seen


def test_route_returns_the_workouts_and_never_an_empty_reply(monkeypatch):
    res, _ = _route(monkeypatch, {}, reply="")
    assert res.json()["workouts"][0]["session"]["duration_min"] == 90
    assert res.json()["reply"]


@pytest.mark.parametrize("include_context", [True, False])
def test_open_proposals_reach_the_coach_only_with_the_context_on(monkeypatch, include_context):
    proposed = [{"date": TOMORROW, "session_index": 0, "session": _ride()}]
    res, seen = _route(monkeypatch, {"proposed_workouts": proposed, "include_context": include_context})
    assert res.status_code == 200
    assert ("Long VO2max ride" in seen["context"]) is include_context


# --- POST /recommend/session ----------------------------------------------------

def _shown(index=0):
    return plan_editor.preview_session(TOMORROW, _ride(), index)


def test_save_replaces_exactly_what_was_shown(plan_file):
    w = _shown()
    res = api.post("/recommend/session", json={**w, "request": "1:30 ride"})
    assert res.status_code == 200 and res.json()["session_index"] == 0
    assert _sessions(plan_file, TOMORROW) == [w["session"]]
    [req] = plan_requests.active_requests()
    assert req["date"] == TOMORROW


def test_save_adds_when_it_replaces_nothing(plan_file):
    res = api.post("/recommend/session", json=_shown(None))
    assert res.json()["session_index"] == 1
    assert len(_sessions(plan_file, TOMORROW)) == 2


def test_save_is_refused_when_the_plan_moved_on(plan_file):
    w = _shown()
    plan_editor.update_session(TOMORROW, 0, {**OLD_RIDE, "title": "Something else"})
    assert api.post("/recommend/session", json=w).status_code == 409
    assert _sessions(plan_file, TOMORROW)[0]["title"] == "Something else"


def test_save_refuses_a_past_day_or_none(plan_file):
    assert api.post("/recommend/session", json={"date": YESTERDAY, "session": _ride()}).status_code == 409
    assert api.post("/recommend/session", json={"session": _ride()}).status_code == 422

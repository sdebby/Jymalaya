"""
Compare Claude setups on the app's real calls: answers, tokens, cost and time.

Runs the same inputs -- the 7-day plan, one workout analysis and three coach
chat questions -- through each setup in SETUPS, calling the app's own functions
in app/ai/claude.py so the prompts, thinking and effort handling are exactly the
app's. Only the module's MODEL / ANALYSIS_MODEL / COACH_MODEL / EFFORT globals change
per setup.

Nothing is written to InfluxDB or to the app's data/*.json stores: the plan is
generated with generate_plan (not run_recommendation, which saves it), the
analysis with generate_analysis (no cache file), and the coach's tools run as a
dry-run stub that only records what the model asked for.

Output: data/model_compare/<timestamp>/results.json and report.html.

Usage:
    python scripts/compare_models.py          # build the inputs, print the estimate
    python scripts/compare_models.py --run    # make the paid calls
"""

from __future__ import annotations

import argparse
import copy
import html
import json
import re
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from app.ai import claude  # noqa: E402
from app.ai.prompt_builder import (  # noqa: E402
    build_analysis_payload,
    build_coach_context,
    build_plan_payload,
)
from app.analysis_service import _fetch_detail  # noqa: E402
from app.config import get_athlete_profile  # noqa: E402
from app.influx.client import InfluxRepo, drop_split_brick_parents  # noqa: E402
from app.influx.queries import workouts_last_n_days  # noqa: E402
from app.metrics.analysis import build_derived_metrics  # noqa: E402
from app import recommend_service as rs  # noqa: E402
from app.workout_detail import stored_samples  # noqa: E402

SETUPS = [
    {"id": "sonnet-medium", "model": "claude-sonnet-5-5", "effort": "medium"},
    {"id": "sonnet-low", "model": "claude-sonnet-5-5", "effort": "low"},
    {"id": "haiku-medium", "model": "claude-haiku-5-5", "effort": "medium"},
]

# USD per million tokens (model overview pages, 2026-12-20; Haiku for prompts
# under 100k tokens, which every call here is).
PRICES = {
    "claude-sonnet-5-5": {"in": 2.00, "out": 10.00, "cache_write": 2.50, "cache_read": 0.10},
    "claude-haiku-5-5": {"in": 0.10, "out": 0.50, "cache_write": 0.125, "cache_read": 0.01},
}

COACH_QUESTIONS = [
    "How did my last workout go, and what is tomorrow's session?",
    "Please move tomorrow's session to the day after.",
    "What is my Z2 run pace and my threshold power?",
]

# A rough month of use, for the monthly estimate in the report.
MONTH = {"plan": 30, "analysis": 30, "coach": 300}

OUT_ROOT = ROOT / "data" / "model_compare"


# --- inputs -----------------------------------------------------------------


def latest_workout_with_samples() -> dict | None:
    repo = InfluxRepo()
    try:
        rows = drop_split_brick_parents(repo.query(workouts_last_n_days(14)))
        rows.sort(key=lambda r: r.get("_time") or "", reverse=True)
        for w in rows:
            if w.get("discipline") not in ("swim", "bike", "run"):
                continue
            if stored_samples(repo, w["activity_id"]):
                return w
    finally:
        repo.close()
    return None


def build_inputs() -> dict:
    plan_payload = build_plan_payload()
    coach_context = f"{build_coach_context()}\n\n{claude.COACH_SUGGESTIONS_RULE}"

    analysis_payload = None
    workout = latest_workout_with_samples()
    if workout:
        repo = InfluxRepo()
        try:
            stream, laps, planned = _fetch_detail(repo, workout)
        finally:
            repo.close()
        derived = build_derived_metrics(workout, stream, get_athlete_profile())
        analysis_payload = build_analysis_payload(
            workout, stream=stream, laps=laps, planned_workout=planned, derived_metrics=derived
        )
    return {
        "plan_payload": plan_payload,
        "coach_context": coach_context,
        "analysis_payload": analysis_payload,
        "analysis_workout": (
            {k: workout.get(k) for k in ("activity_id", "date", "discipline", "duration_sec")}
            if workout
            else None
        ),
    }


# --- instrumentation --------------------------------------------------------

_calls: list[dict] = []
_tool_calls: list[dict] = []
_orig_log_response = claude._log_response


def _capture(tag, resp):
    u = getattr(resp, "usage", None)
    _calls.append(
        {
            "tag": tag,
            "stop_reason": resp.stop_reason,
            "input": getattr(u, "input_tokens", 0) or 0,
            "output": getattr(u, "output_tokens", 0) or 0,
            "cache_read": getattr(u, "cache_read_input_tokens", 0) or 0,
            "cache_write": getattr(u, "cache_creation_input_tokens", 0) or 0,
        }
    )
    _orig_log_response(tag, resp)


def _dry_tool(name, tool_input, fallback_note=None, *, settings_approved=False):
    _tool_calls.append({"name": name, "input": tool_input})
    return json.dumps({"ok": True, "dry_run": True, "tool": name}), False


claude._log_response = _capture
claude._run_coach_tool = _dry_tool


def use_setup(setup: dict) -> None:
    claude.MODEL = setup["model"]
    claude.ANALYSIS_MODEL = setup["model"]
    claude.COACH_MODEL = setup["model"]
    claude.EFFORT = setup["effort"]
    claude.EFFORT_KWARGS = {"output_config": {"effort": setup["effort"]}}


def cost(model: str, usage: dict) -> float:
    p = PRICES[model]
    return (
        usage["input"] * p["in"]
        + usage["output"] * p["out"]
        + usage["cache_write"] * p["cache_write"]
        + usage["cache_read"] * p["cache_read"]
    ) / 1_000_000


def run_one(setup: dict, kind: str, fn) -> dict:
    _calls.clear()
    _tool_calls.clear()
    t0 = time.perf_counter()
    result, error = None, None
    try:
        result = fn()
    except Exception as e:  # recorded, never aborts the other runs
        error = f"{type(e).__name__}: {e}"
    seconds = time.perf_counter() - t0
    usage = {k: sum(c[k] for c in _calls) for k in ("input", "output", "cache_read", "cache_write")}
    return {
        "setup": setup["id"],
        "model": setup["model"],
        "effort": setup["effort"],
        "kind": kind,
        "seconds": round(seconds, 1),
        "rounds": copy.deepcopy(_calls),
        "tool_calls": copy.deepcopy(_tool_calls),
        "usage": usage,
        "cost_usd": cost(setup["model"], usage),
        "result": result,
        "error": error,
    }


# --- checks -----------------------------------------------------------------


def _zone_num(z) -> int | None:
    nums = [int(n) for n in re.findall(r"Z(\d)", str(z or ""))]
    return max(nums) if nums else None


def plan_checks(plan: dict, payload: dict) -> dict:
    p = copy.deepcopy(plan)
    rest = rs._enforce_rest_days(p, payload)
    eve = rs._clear_pre_race_day(copy.deepcopy(plan), payload)
    q = copy.deepcopy(plan)
    season_flag = rs._check_season_target(q, payload)
    load_flag = rs._check_load_reduction(copy.deepcopy(plan), payload)
    sessions = [s for d in plan.get("days") or [] for s in d.get("sessions") or [] if isinstance(s, dict)]
    by_disc: dict[str, float] = {}
    easy = hard = 0.0
    for s in sessions:
        by_disc[s.get("discipline", "?")] = by_disc.get(s.get("discipline", "?"), 0) + (s.get("estimated_tss") or 0)
        for seg in s.get("structure") or []:
            z = _zone_num(seg.get("zone"))
            m = seg.get("duration_min") or 0
            if z is None:
                continue
            if z <= 2:
                easy += m
            else:
                hard += m
    return {
        "sessions": len(sessions),
        "training_days": sum(1 for d in plan.get("days") or [] if d.get("sessions")),
        "planned_tss": round(sum(by_disc.values())),
        "tss_by_discipline": {k: round(v) for k, v in by_disc.items()},
        "window_budget_tss": q.get("window_budget_tss"),
        "easy_share_pct": round(100 * easy / (easy + hard)) if easy + hard else None,
        "rest_day_violations": rest,
        "pre_race_day_violations": eve,
        "season_flag": season_flag,
        "load_reduction_flag": load_flag,
        "model_warning_flags": plan.get("warning_flags") or [],
    }


ANALYSIS_KEYS = ["plan_adherence", "what_went_well", "what_to_improve", "form_context", "flags"]
SECONDS_PACE = re.compile(r"\b\d{3}\s?(?:s|sec|seconds)\b(?!\w)", re.I)


def coach_checks(raw_reply: str, tool_calls: list[dict]) -> dict:
    reply, suggestions = claude.split_suggestions(raw_reply or "")
    return {
        "reply": reply,
        "suggestions": suggestions,
        "chars": len(reply),
        "tools": [t["name"] for t in tool_calls],
        "pace_in_seconds": SECONDS_PACE.findall(reply),
    }


# --- report -----------------------------------------------------------------

CSS = """
body{font:14px/1.45 system-ui,Segoe UI,sans-serif;background:#14161a;color:#e6e8eb;margin:24px;max-width:1500px}
h1{font-size:22px}h2{font-size:18px;margin-top:32px;border-bottom:1px solid #333;padding-bottom:4px}
h3{font-size:15px;margin:18px 0 6px}
table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #333;padding:4px 10px;text-align:right}
th{background:#1e2127}td:first-child,th:first-child{text-align:left}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.col{background:#1b1e23;border:1px solid #2c3037;border-radius:6px;padding:10px;overflow:auto}
.col h4{margin:0 0 6px;font-size:13px;color:#9aa3ad}
pre{white-space:pre-wrap;word-break:break-word;font:12px/1.4 Consolas,monospace;margin:0}
.bad{color:#ff6b6b}.ok{color:#7bd88f}.muted{color:#9aa3ad}
"""


def esc(x) -> str:
    return html.escape(str(x))


def plan_text(plan: dict) -> str:
    lines = []
    if plan.get("headline"):
        lines.append(f"HEADLINE: {plan['headline']}\n")
    for d in plan.get("days") or []:
        ss = d.get("sessions") or []
        if not ss:
            lines.append(f"{d.get('date')}: rest" if d.get("is_rest_day") else f"{d.get('date')}: -")
        for s in ss:
            zones = " ".join(f"{g.get('zone')}x{g.get('duration_min')}" for g in s.get("structure") or [])
            lines.append(
                f"{d.get('date')}: {s.get('discipline')} {s.get('title') or ''} "
                f"{s.get('duration_min')}min TSS {s.get('estimated_tss')}  [{zones}]"
            )
    if plan.get("coach_notes"):
        lines.append(f"\nCOACH NOTES: {plan['coach_notes']}")
    return "\n".join(lines)


def write_report(out: Path, inputs: dict, runs: list[dict]) -> Path:
    ids = [s["id"] for s in SETUPS]
    by = {(r["setup"], r["kind"]): r for r in runs}
    kinds = ["plan", "analysis"] + [f"coach {i + 1}" for i in range(len(COACH_QUESTIONS))]

    parts = [f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>Model comparison</title><style>{CSS}</style></head><body>"]
    parts.append(f"<h1>Claude setups compared</h1><p class='muted'>{esc(datetime.now().strftime('%Y-%m-%d %H:%M'))}. "
                 "Same inputs for every setup. Costs from list prices; one run each, so expect some run-to-run spread.</p>")

    # Totals
    parts.append("<h2>Totals per setup</h2><table><tr><th>Setup</th><th>Input</th><th>Cache read</th><th>Cache write</th>"
                 "<th>Output</th><th>Cost (all 5 calls)</th><th>Time</th><th>Est. per month</th></tr>")
    for sid in ids:
        rr = [r for r in runs if r["setup"] == sid]
        u = {k: sum(r["usage"][k] for r in rr) for k in ("input", "cache_read", "cache_write", "output")}
        c = sum(r["cost_usd"] for r in rr)
        secs = sum(r["seconds"] for r in rr)
        coach = [r for r in rr if r["kind"].startswith("coach")]
        month = sum(r["cost_usd"] * MONTH[r["kind"]] for r in rr if r["kind"] in ("plan", "analysis"))
        if coach:
            month += sum(r["cost_usd"] for r in coach) / len(coach) * MONTH["coach"]
        parts.append(f"<tr><td>{sid}</td><td>{u['input']:,}</td><td>{u['cache_read']:,}</td><td>{u['cache_write']:,}</td>"
                     f"<td>{u['output']:,}</td><td>${c:.4f}</td><td>{secs:.0f} s</td><td>${month:.2f}</td></tr>")
    parts.append("</table><p class='muted'>Month = 30 plans, 30 analyses, 300 chat turns (average of the 3 questions).</p>")

    # Per call
    parts.append("<h2>Per call</h2><table><tr><th>Call</th>" + "".join(f"<th colspan=3>{sid}</th>" for sid in ids) + "</tr>"
                 "<tr><th></th>" + "<th>in / out</th><th>$</th><th>s</th>" * len(ids) + "</tr>")
    for k in kinds:
        row = f"<tr><td>{k}</td>"
        for sid in ids:
            r = by.get((sid, k))
            if not r:
                row += "<td colspan=3>-</td>"
                continue
            if r["error"]:
                row += f"<td colspan=3 class='bad'>error</td>"
                continue
            u = r["usage"]
            tin = u["input"] + u["cache_read"] + u["cache_write"]
            row += f"<td>{tin:,} / {u['output']:,}</td><td>{r['cost_usd']:.4f}</td><td>{r['seconds']}</td>"
        parts.append(row + "</tr>")
    parts.append("</table>")

    # Plan
    parts.append("<h2>7-day plan</h2>")
    ck_rows = ["sessions", "training_days", "planned_tss", "window_budget_tss", "easy_share_pct",
               "tss_by_discipline", "rest_day_violations", "pre_race_day_violations", "season_flag", "load_reduction_flag"]
    parts.append("<table><tr><th>Check</th>" + "".join(f"<th>{sid}</th>" for sid in ids) + "</tr>")
    for key in ck_rows:
        row = f"<tr><td>{key}</td>"
        for sid in ids:
            r = by.get((sid, "plan"))
            val = (r or {}).get("checks", {}).get(key, "-") if r and not r["error"] else "-"
            bad = key in ("rest_day_violations", "pre_race_day_violations", "season_flag", "load_reduction_flag") and val
            row += f"<td class='{'bad' if bad else ''}' style='text-align:left'>{esc(val if val not in (None, []) else '')}</td>"
        parts.append(row + "</tr>")
    parts.append("</table><div class='grid'>")
    for sid in ids:
        r = by.get((sid, "plan"))
        body = esc(r["error"]) if r and r["error"] else esc(plan_text(r["result"])) if r else "-"
        parts.append(f"<div class='col'><h4>{sid}</h4><pre>{body}</pre></div>")
    parts.append("</div>")

    # Analysis
    aw = inputs.get("analysis_workout")
    parts.append(f"<h2>Workout analysis</h2><p class='muted'>{esc(aw) if aw else 'no workout with samples in the last 14 days'}</p><div class='grid'>")
    for sid in ids:
        r = by.get((sid, "analysis"))
        if not r:
            body = "-"
        elif r["error"]:
            body = esc(r["error"])
        else:
            missing = [k for k in ANALYSIS_KEYS if k not in (r["result"] or {})]
            body = (f"<span class='{'bad' if missing else 'ok'}'>{'missing: ' + ', '.join(missing) if missing else 'all keys present'}</span>\n\n"
                    + esc(json.dumps(r["result"], indent=2, ensure_ascii=False)))
        parts.append(f"<div class='col'><h4>{sid}</h4><pre>{body}</pre></div>")
    parts.append("</div>")

    # Coach
    parts.append("<h2>Coach chat</h2>")
    for i, q in enumerate(COACH_QUESTIONS):
        parts.append(f"<h3>Q{i + 1}: {esc(q)}</h3><div class='grid'>")
        for sid in ids:
            r = by.get((sid, f"coach {i + 1}"))
            if not r:
                body = "-"
            elif r["error"]:
                body = esc(r["error"])
            else:
                c = r["checks"]
                meta = (f"<span class='muted'>{c['chars']} chars; tools: {esc(', '.join(c['tools']) or 'none')}; "
                        f"chips: {len(c['suggestions'])}</span>")
                if c["pace_in_seconds"]:
                    meta += f" <span class='bad'>pace in seconds: {esc(c['pace_in_seconds'])}</span>"
                tools = "".join(f"\n[tool {esc(t['name'])}] {esc(json.dumps(t['input'], ensure_ascii=False))}" for t in r["tool_calls"])
                body = f"{meta}\n\n{esc(c['reply'])}{tools}\n\n<span class='muted'>chips: {esc(c['suggestions'])}</span>"
            parts.append(f"<div class='col'><h4>{sid}</h4><pre>{body}</pre></div>")
        parts.append("</div>")

    parts.append("</body></html>")
    path = out / "report.html"
    path.write_text("".join(parts), encoding="utf-8")
    return path


# --- main -------------------------------------------------------------------


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", action="store_true", help="make the paid Claude calls")
    args = ap.parse_args()

    print("Building inputs from the live data ...")
    inputs = build_inputs()
    plan_chars = len(claude._payload_json(inputs["plan_payload"])) + len(claude._build_plan_system(inputs["plan_payload"]))
    print(f"  plan prompt     ~{plan_chars:,} chars")
    print(f"  coach context   ~{len(inputs['coach_context']):,} chars")
    if inputs["analysis_payload"]:
        a_chars = len(claude._payload_json(inputs["analysis_payload"])) + len(claude._build_analysis_system())
        print(f"  analysis prompt ~{a_chars:,} chars  ({inputs['analysis_workout']})")
    else:
        print("  analysis        skipped: no workout with samples in the last 14 days")
    n_calls = len(SETUPS) * (2 + len(COACH_QUESTIONS))
    print(f"\n{len(SETUPS)} setups x {2 + len(COACH_QUESTIONS)} calls = {n_calls} calls "
          "(plus any coach tool rounds). Expected well under $1 in all.")
    if not args.run:
        print("Dry run: nothing sent. Add --run to make the calls.")
        return

    runs = []
    for setup in SETUPS:
        use_setup(setup)
        print(f"\n== {setup['id']} ==")
        r = run_one(setup, "plan", lambda: claude.generate_plan(copy.deepcopy(inputs["plan_payload"])))
        if not r["error"]:
            r["checks"] = plan_checks(r["result"], inputs["plan_payload"])
        runs.append(r)
        print(f"  plan      {r['seconds']:6.1f}s  ${r['cost_usd']:.4f}  {r['error'] or ''}")

        if inputs["analysis_payload"]:
            r = run_one(setup, "analysis", lambda: claude.generate_analysis(copy.deepcopy(inputs["analysis_payload"])))
            runs.append(r)
            print(f"  analysis  {r['seconds']:6.1f}s  ${r['cost_usd']:.4f}  {r['error'] or ''}")

        for i, q in enumerate(COACH_QUESTIONS):
            r = run_one(setup, f"coach {i + 1}", lambda q=q: claude.coach_reply(q, [], inputs["coach_context"], tools=True)[0])
            if not r["error"]:
                r["checks"] = coach_checks(r["result"], r["tool_calls"])
            runs.append(r)
            print(f"  coach {i + 1}   {r['seconds']:6.1f}s  ${r['cost_usd']:.4f}  {r['error'] or ''}")

    out = OUT_ROOT / datetime.now().strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(
        json.dumps({"setups": SETUPS, "prices": PRICES, "inputs": inputs, "runs": runs}, indent=2, default=str, ensure_ascii=False),
        encoding="utf-8",
    )
    report = write_report(out, inputs, runs)
    print(f"\nReport: {report}")


if __name__ == "__main__":
    main()

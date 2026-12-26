import { useMemo, useState } from "react";
import { C, DISCIPLINE_COLOR, zoneNumber } from "../theme";
import { Timeline } from "../charts/Timeline";
import { buildTimeline, rangeAverages, weeklyRunPace } from "../timeline";
import { localISO, type ViewModel } from "../derive";
import { KpiGrid } from "./KpiGrid";
import { Empty } from "./primitives";
import { SessionModal } from "./SessionModal";
import type { CoachAttachment, Plan, PlanAttachment, PlanSession, RaceEvent, WorkoutRow } from "../types";

// The page head: the day the timeline points at, and the eight KPI tiles under it.
export function TrendsPage({ vm, workouts, plan, events, onDay }: { vm: ViewModel; workouts: WorkoutRow[]; plan: Plan | null; events: RaceEvent[]; onDay: (d: { date: string; offset: number; to?: string } | null) => void }) {
  const model = useMemo(() => buildTimeline(vm.timeline, workouts, plan, events), [vm.timeline, workouts, plan, events]);
  const runPace = useMemo(() => (model ? weeklyRunPace(model, workouts) : []), [model, workouts]);
  // Null is "today", so new data keeps the timeline on the current day.
  const [picked, setPicked] = useState<number | null>(null);
  const idx = model ? Math.min(picked ?? model.today, model.points.length - 1) : 0;
  // The days marked by dragging, kept as dates so a refresh does not shift them.
  const [marked, setMarked] = useState<{ from: string; to: string } | null>(null);
  const sel = useMemo(() => {
    if (!model || !marked) return null;
    const inside = model.points.flatMap((p, i) => (p.date >= marked.from && p.date <= marked.to ? [i] : []));
    if (inside.length < 2) return null;
    const [a, b] = [inside[0], inside[inside.length - 1]];
    return { a, b, avg: rangeAverages(model, workouts, a, b) };
  }, [model, marked, workouts]);
  const mark = (i: number, j: number) => {
    if (!model) return;
    if (i === j) return pick(i);
    const [from, to] = [model.points[Math.min(i, j)].date, model.points[Math.max(i, j)].date];
    setMarked({ from, to });
    onDay({ date: from, offset: Math.min(i, j) - model.today, to });
  };
  const pick = (i: number) => {
    if (!model) return;
    setMarked(null);
    const off = i - model.today;
    setPicked(off === 0 ? null : i);
    onDay(off === 0 ? null : { date: model.points[i].date, offset: off });
  };
  return (
    <>
      <KpiGrid data={vm.kpis} open />
      <section aria-label="Training timeline">
        {model ? <Timeline model={model} idx={idx} onIdx={pick} sel={sel} onMark={mark} hrvAvg={vm.recovery.hrv?.avg ?? null} rhrAvg={vm.recovery.restingHr?.avg ?? null} runPace={runPace} vo2max={vm.vo2max?.series ?? []} /> : <Empty label="No load data yet. Run a Garmin sync." />}
      </section>
    </>
  );
}

// The shape of a session: one bar per step, as wide as it is long and as tall
// as its zone.
function MiniGraph({ session }: { session: PlanSession }) {
  const segs = session.structure?.filter((s) => (s.duration_min ?? 0) > 0) ?? [];
  const color = DISCIPLINE_COLOR[session.discipline] ?? C.muted;
  return (
    <span aria-hidden="true" style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 36, minWidth: 0 }}>
      {segs.map((s, i) => {
        const z = zoneNumber(s.zone);
        return <span key={i} style={{ flex: `${s.duration_min} 1 0`, minWidth: 1, height: `${z * 20}%`, background: color, opacity: z > 1 ? 1 : 0.5, borderRadius: 1 }} />;
      })}
    </span>
  );
}

// What is still ahead in the plan; a row opens the session.
export function ComingUp({ plan, onAskCoach }: { plan: Plan | null; onAskCoach: (a: CoachAttachment) => void }) {
  const [detail, setDetail] = useState<PlanAttachment | null>(null);
  const today = localISO(new Date());
  const rows: PlanAttachment[] = [...(plan?.days ?? [])]
    .filter((d) => d.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .flatMap((d) => (d.sessions ?? []).map((s, i) => ({ kind: "plan" as const, session: s, date: d.date, dayName: d.day_name, sessionIndex: i })));
  const min = rows.reduce((t, r) => t + (r.session.duration_min || 0), 0);
  const tss = rows.reduce((t, r) => t + (r.session.estimated_tss || 0), 0);
  return (
    <section>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "4px 16px", alignItems: "baseline", marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>Coming up</h2>
        {rows.length > 0 && (
          <span style={{ color: C.muted2, fontSize: 15 }}>
            {(min / 60).toFixed(1)} hours and {Math.round(tss)} TSS left
          </span>
        )}
      </div>
      {plan?.headline && <p style={{ margin: "0 0 14px", maxWidth: 680, color: C.textChip, fontSize: 15 }}>{plan.headline}</p>}
      {rows.length === 0 && <div style={{ borderTop: `1px solid ${C.border}`, padding: "14px 4px", color: C.muted2 }}>{plan ? "Nothing left in this plan." : "No plan yet. Sync Garmin or press Re-sync plan."}</div>}
      {rows.map((r) => (
        <button key={`${r.date}-${r.sessionIndex}`} type="button" onClick={() => setDetail(r)} className="row-button">
          <span style={{ fontWeight: 600 }}>
            {r.date === today ? "Today" : `${r.dayName.slice(0, 3)} ${Number(r.date.slice(8))}`}
          </span>
          <span style={{ minWidth: 0 }}>
            <strong>{r.session.title || r.session.discipline}</strong>
            <br />
            <span style={{ fontSize: 14, color: C.muted2 }}>
              <span style={{ textTransform: "capitalize" }}>{r.session.discipline}</span>, {r.session.duration_min ?? "–"} min, {r.session.estimated_tss ?? "–"} TSS
            </span>
          </span>
          <MiniGraph session={r.session} />
        </button>
      ))}
      {detail && <SessionModal session={detail.session} date={detail.date} dayName={detail.dayName} sessionIndex={detail.sessionIndex} onClose={() => setDetail(null)} onAskCoach={() => onAskCoach(detail)} />}
    </section>
  );
}

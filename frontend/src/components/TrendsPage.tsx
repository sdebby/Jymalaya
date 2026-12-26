import { useMemo, useState } from "react";
import { C, DISCIPLINE_COLOR, zoneNumber } from "../theme";
import { Timeline } from "../charts/Timeline";
import { buildTimeline, rangeAverages, weeklyRunPace } from "../timeline";
import { disciplineCards, groupWorkoutsByDate, localISO, type RecoverySeries, type ViewModel } from "../derive";
import { signedInt } from "../formZones";
import { Empty } from "./primitives";
import { SessionModal } from "./SessionModal";
import type { CoachAttachment, Plan, PlanAttachment, PlanSession, RaceEvent, WorkoutRow } from "../types";

interface Fact {
  name: string;
  value: string;
  unit: string;
  sub: string;
  color: string;
}

function facts(vm: ViewModel, workouts: WorkoutRow[]): Fact[] {
  // The 7 calendar days ending today, on the stored date: the sessions the
  // timeline shows, not a rolling 168 hours.
  const byDate = groupWorkoutsByDate(workouts);
  const week7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - i);
    return byDate.get(localISO(d)) ?? [];
  }).flat();
  const total = (f: (w: WorkoutRow) => number | undefined) => week7.reduce((s, w) => s + (f(w) || 0), 0);
  const sport = disciplineCards(workouts, 28)
    .filter((d) => d.name !== "strength")
    .map((d) => {
      const [value, unit = ""] = d.distLabel.split(" ");
      return { name: `${d.name[0].toUpperCase()}${d.name.slice(1)}, 4 weeks`, value, unit, sub: `${d.timeLabel} h, ${d.tss} TSS`, color: d.color };
    });
  const week = (name: string, s: RecoverySeries | null, unit: string, color: string): Fact => {
    const xs = (s?.values.slice(-7) ?? []).filter((v): v is number => v != null);
    return { name: `${name}, 7-day average`, value: xs.length ? String(Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)) : "–", unit, sub: s ? `28-day average ${s.avg}` : "no readings yet", color };
  };
  return [
    { name: "Last 7 days", value: String(Math.round(total((w) => w.tss))), unit: "TSS", sub: `${(total((w) => w.duration_sec) / 3600).toFixed(1)} hours over ${week7.length} session${week7.length === 1 ? "" : "s"}`, color: C.text },
    ...sport,
    { name: "Fitness change", value: signedInt(vm.deltas.ctl28), unit: "points", sub: "over 28 days", color: C.ctl },
    { name: "Fatigue change", value: signedInt(vm.deltas.atl7), unit: "points", sub: "over 7 days", color: C.atl },
    week("HRV", vm.recovery.hrv, "ms", C.hrv),
    week("Resting HR", vm.recovery.restingHr, "bpm", C.restingHr),
  ];
}

// The page head: the day the timeline points at, and eight numbers under it.
export function TrendsPage({ vm, workouts, plan, events, onDay }: { vm: ViewModel; workouts: WorkoutRow[]; plan: Plan | null; events: RaceEvent[]; onDay: (d: { date: string; offset: number; to?: string } | null) => void }) {
  const model = useMemo(() => buildTimeline(vm.timeline, workouts, plan, events), [vm.timeline, workouts, plan, events]);
  const runPace = useMemo(() => (model ? weeklyRunPace(model, workouts) : []), [model, workouts]);
  const list = useMemo(() => facts(vm, workouts), [vm, workouts]);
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
      <div role="group" aria-label="Recent training and recovery" style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
        {list.map((f) => (
          <div key={f.name} style={{ borderTop: `1px solid ${C.border}`, padding: "10px 16px 12px 0" }}>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{f.name}</div>
            <div style={{ fontSize: 24, lineHeight: 1.3, fontWeight: 700, color: f.color }}>
              {f.value} <span style={{ fontSize: 14, fontWeight: 400, color: C.muted2 }}>{f.unit}</span>
            </div>
            <div style={{ fontSize: 14, color: C.muted2 }}>{f.sub}</div>
          </div>
        ))}
      </div>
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

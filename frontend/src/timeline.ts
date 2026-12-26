// The timeline's data: the stored days, then the plan's days with fitness,
// fatigue and form projected through them. Pure, no React.

import { groupWorkoutsByDate, localISO, type TimelineDay } from "./derive";
import { step } from "./forecast";
import type { Plan, RaceEvent, WorkoutRow } from "./types";

export interface TimelineSession {
  discipline: string;
  tss: number;
  planned: boolean;
}
export interface TimelinePoint extends TimelineDay {
  sessions: TimelineSession[];
}
export interface TimelineModel {
  points: TimelinePoint[];
  today: number; // index of the last stored day
  races: { i: number; name: string }[];
}

// A Monday-start week's average run pace, and the days of the timeline it covers.
export interface PaceWeek {
  from: number;
  to: number; // never past today
  monday: string;
  pace: number; // seconds per km
}

// The plain mean of the week's runs, like the phone's Run Pace Trend card. A
// week with no run is left out, so the line passes over it.
export function weeklyRunPace(model: TimelineModel, workouts: WorkoutRow[]): PaceWeek[] {
  const mondayOf = (iso: string) => {
    const d = new Date(`${iso}T12:00:00`);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return localISO(d);
  };
  const paces = new Map<string, number[]>();
  for (const [date, rows] of groupWorkoutsByDate(workouts)) {
    const xs = rows.flatMap((w) => (w.discipline === "run" && w.avg_pace_sec_per_km ? [w.avg_pace_sec_per_km] : []));
    if (xs.length) paces.set(mondayOf(date), [...(paces.get(mondayOf(date)) ?? []), ...xs]);
  }
  const weeks = new Map<string, PaceWeek>();
  for (let i = 0; i <= model.today; i++) {
    const monday = mondayOf(model.points[i].date);
    const xs = paces.get(monday);
    if (!xs) continue;
    const w = weeks.get(monday);
    if (w) w.to = i;
    else weeks.set(monday, { from: i, to: i, monday, pace: xs.reduce((a, b) => a + b, 0) / xs.length });
  }
  return [...weeks.values()];
}

export const mean = (xs: (number | null | undefined)[]): number | null => {
  const ys = xs.filter((v): v is number => v != null);
  return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null;
};

// What the graphs read while days a to b (both included) are marked: planned
// days count as they are drawn, a night with no reading is skipped, and the
// pace is the plain mean of the runs on those days, as each weekly dot is.
export interface RangeAverages {
  ctl: number;
  atl: number;
  tsb: number;
  tss: number; // per day, rest days included
  sessions: number;
  hrv: number | null;
  hrvNights: number;
  rhr: number | null;
  rhrNights: number;
  pace: number | null; // seconds per km
  runs: number;
}

export function rangeAverages(model: TimelineModel, workouts: WorkoutRow[], a: number, b: number): RangeAverages {
  const days = model.points.slice(a, b + 1);
  const byDate = groupWorkoutsByDate(workouts);
  const paces = days.flatMap((d) => (byDate.get(d.date) ?? []).flatMap((w) => (w.discipline === "run" && w.avg_pace_sec_per_km ? [w.avg_pace_sec_per_km] : [])));
  return {
    ctl: mean(days.map((d) => d.ctl)) ?? 0,
    atl: mean(days.map((d) => d.atl)) ?? 0,
    tsb: mean(days.map((d) => d.tsb)) ?? 0,
    tss: mean(days.map((d) => d.sessions.reduce((s, x) => s + x.tss, 0))) ?? 0,
    sessions: days.reduce((s, d) => s + d.sessions.length, 0),
    hrv: mean(days.map((d) => d.hrv)),
    hrvNights: days.filter((d) => d.hrv != null).length,
    rhr: mean(days.map((d) => d.rhr)),
    rhrNights: days.filter((d) => d.rhr != null).length,
    pace: mean(paces),
    runs: paces.length,
  };
}

export function buildTimeline(days: TimelineDay[], workouts: WorkoutRow[], plan: Plan | null, events: RaceEvent[]): TimelineModel | null {
  if (days.length < 2) return null;
  const byDate = groupWorkoutsByDate(workouts);
  const planned = new Map((plan?.days ?? []).map((d) => [d.date, d.sessions ?? []]));
  const plannedOn = (date: string): TimelineSession[] =>
    (planned.get(date) ?? []).map((s) => ({ discipline: s.discipline, tss: s.estimated_tss || 0, planned: true }));

  const points: TimelinePoint[] = days.map((d) => ({
    ...d,
    sessions: (byDate.get(d.date) ?? []).map((w) => ({ discipline: w.discipline, tss: w.tss || 0, planned: false })),
  }));
  const today = points.length - 1;
  const now = points[today];

  // Today's stored load already counts its completed workouts and the day's
  // decay; only what is still planned for today is added on top.
  const pending = plannedOn(now.date);
  now.sessions = [...now.sessions, ...pending];
  const left = pending.reduce((s, x) => s + x.tss, 0);
  let ctl = now.ctl + left / 42;
  let atl = now.atl + left / 7;

  for (const date of [...planned.keys()].sort()) {
    if (date <= now.date) continue;
    const sessions = plannedOn(date);
    [ctl, atl] = step(ctl, atl, sessions.reduce((s, x) => s + x.tss, 0));
    points.push({ date, ctl, atl, tsb: ctl - atl, hrv: null, rhr: null, sessions });
  }

  const at = new Map(points.map((p, i) => [p.date, i]));
  const races = events.flatMap((e) => {
    const i = at.get(e.race_date);
    return i === undefined ? [] : [{ i, name: e.name || "Race" }];
  });
  return { points, today, races };
}

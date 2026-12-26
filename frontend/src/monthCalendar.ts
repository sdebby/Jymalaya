// The month calendar's data: whole weeks covering one month, each day with its
// logged workouts, planned sessions and events, and each week with its totals
// and the fitness, fatigue and form it ended on. Pure, no React.

import { groupWorkoutsByDate, localISO, type TimelineDay } from "./derive";
import { buildTimeline } from "./timeline";
import type { Plan, PlanSession, RaceEvent, WorkoutRow } from "./types";

export interface CalendarDay {
  date: string;
  day: number; // day of the month
  dayName: string;
  inMonth: boolean;
  isToday: boolean;
  workouts: WorkoutRow[];
  // Still to do. index is the session's place in its plan day, its address.
  planned: { session: PlanSession; index: number }[];
  events: RaceEvent[];
}

export interface CalendarWeek {
  start: string;
  days: CalendarDay[];
  sec: number;
  meters: number; // logged only: a planned session has no distance
  tss: number;
  bySport: { discipline: string; tss: number }[];
  hasPlanned: boolean;
  // "end": the week's last day. "now": today, in the current week. "planned":
  // projected to the last plan day in the week. null: nothing known.
  load: { ctl: number; atl: number; tsb: number; at: "end" | "now" | "planned" } | null;
}

const ORDER = ["swim", "bike", "run", "strength", "other"];
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// First day shown for a month: the week start on or before the 1st.
export function gridStart(month: Date, weekStart: 0 | 1): Date {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  return addDays(first, -((first.getDay() - weekStart + 7) % 7));
}

export function buildMonth(month: Date, weekStart: 0 | 1, load: TimelineDay[], workouts: WorkoutRow[], plan: Plan | null, events: RaceEvent[]): CalendarWeek[] {
  const today = localISO(new Date());
  const byDate = groupWorkoutsByDate(workouts);
  const planDays = new Map((plan?.days ?? []).map((d) => [d.date, d.sessions ?? []]));
  // The same projection as the Trends timeline, so both pages agree.
  const points = buildTimeline(load, [], plan, [])?.points ?? [];
  const start = gridStart(month, weekStart);
  const next = new Date(month.getFullYear(), month.getMonth() + 1, 1);

  const weeks: CalendarWeek[] = [];
  for (let first = start; first < next; first = addDays(first, 7)) {
    const days: CalendarDay[] = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(first, i);
      const date = localISO(d);
      days.push({
        date,
        day: d.getDate(),
        dayName: d.toLocaleDateString(undefined, { weekday: "long" }),
        inMonth: d.getMonth() === month.getMonth(),
        isToday: date === today,
        workouts: byDate.get(date) ?? [],
        planned: date < today ? [] : (planDays.get(date) ?? []).map((session, index) => ({ session, index })),
        events: events.filter((e) => e.race_date === date),
      });
    }

    let sec = 0;
    let meters = 0;
    const sport = new Map<string, number>();
    const add = (discipline: string, tss: number) => {
      const key = ORDER.includes(discipline) ? discipline : "other";
      sport.set(key, (sport.get(key) ?? 0) + tss);
    };
    for (const d of days) {
      for (const w of d.workouts) {
        sec += w.duration_sec || 0;
        meters += w.distance_m || 0;
        add(w.discipline, w.tss || 0);
      }
      for (const { session: s } of d.planned) {
        sec += (s.duration_min || 0) * 60;
        add(s.discipline, s.estimated_tss || 0);
      }
    }

    const from = days[0].date;
    const to = days[6].date;
    const at = to < today ? "end" : from <= today ? "now" : "planned";
    const point = at === "now" ? points.find((p) => p.date === today) : points.filter((p) => p.date >= from && p.date <= to).pop();
    weeks.push({
      start: from,
      days,
      sec,
      meters,
      tss: [...sport.values()].reduce((a, b) => a + b, 0),
      bySport: ORDER.flatMap((k) => ((sport.get(k) ?? 0) > 0 ? [{ discipline: k, tss: sport.get(k)! }] : [])),
      hasPlanned: days.some((d) => d.planned.length > 0),
      load: point ? { ctl: point.ctl, atl: point.atl, tsb: point.tsb, at } : null,
    });
  }
  return weeks;
}

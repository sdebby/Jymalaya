// Aerobic efficiency per workout: output per heartbeat, higher is fitter.
//
//   run   metres of graded pace (NGP) per beat, so a hilly run is not marked down
//   bike  normalized power over average heart rate, W per bpm
//
// Indoor and outdoor never share an average: on the bike the trainer reads far
// lower than the road at the same effort, so mixing them would draw a trend out
// of where the athlete rode.
import type { WorkoutRow } from "./types";
import { groupWorkoutsByDate, localISO } from "./derive";

export type EffortSport = "run" | "bike";

export const EFFICIENCY_DAYS = 84;
const MEAN_DAYS = 28;

export interface EfficiencyPoint {
  i: number; // day index, 0 the oldest, EFFICIENCY_DAYS - 1 today
  date: string;
  value: number;
  indoor: boolean;
}

function valueOf(w: WorkoutRow): number | null {
  if (!w.avg_hr) return null;
  if (w.discipline === "bike") return w.normalized_power ? w.normalized_power / w.avg_hr : null;
  // No graded pace on runs synced before the FIT samples: average pace is not
  // the same number, so those runs are left out.
  return w.ngp_sec_per_km ? 60000 / w.ngp_sec_per_km / w.avg_hr : null;
}

const isIndoor = (w: WorkoutRow) => /indoor|virtual|treadmill/.test(w.garmin_type ?? "");

export function efficiencyDates(today = new Date()): string[] {
  return Array.from({ length: EFFICIENCY_DAYS }, (_, i) =>
    localISO(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (EFFICIENCY_DAYS - 1 - i))),
  );
}

export function efficiencyPoints(workouts: WorkoutRow[], sport: EffortSport, dates: string[]): EfficiencyPoint[] {
  const byDay = groupWorkoutsByDate(workouts);
  return dates.flatMap((date, i) =>
    (byDay.get(date) ?? []).flatMap((w) => {
      const value = w.discipline === sport ? valueOf(w) : null;
      return value == null ? [] : [{ i, date, value, indoor: isIndoor(w) }];
    }),
  );
}

// The mean of the 28 days up to each point, one entry per point.
export function trailingMean(points: EfficiencyPoint[]): { i: number; value: number }[] {
  return points.map((p) => {
    const near = points.filter((q) => q.i <= p.i && q.i > p.i - MEAN_DAYS);
    return { i: p.i, value: near.reduce((s, q) => s + q.value, 0) / near.length };
  });
}

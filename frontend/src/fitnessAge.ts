// Garmin's fitness age, read off the stored points. Lower is younger.
import type { FitnessAgeRow } from "./types";

export const FITNESS_AGE_DAYS = 366;
const CHANGE_DAYS = 84; // the headline compares with 12 weeks before

export interface FitnessAgePoint {
  date: string; // ISO day
  age: number;
  achievable: number | null; // null while Garmin gives none
  actual: number | null;
}

export const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);

export function fitnessAgePoints(rows: FitnessAgeRow[]): FitnessAgePoint[] {
  return rows.map((r) => ({
    date: r.time.slice(0, 10), // midnight UTC is the calendar day itself
    age: r.fitness_age,
    achievable: r.achievable_age ?? null,
    actual: r.actual_age ?? null,
  }));
}

// Years gained (+) or lost (-) since the reading 12 weeks before the latest, to
// one decimal; null with less history than that.
export function fitnessAgeChange(points: FitnessAgePoint[]): number | null {
  const last = points[points.length - 1];
  if (!last) return null;
  const before = points.filter((p) => dayNumber(p.date) <= dayNumber(last.date) - CHANGE_DAYS).pop();
  return before ? Math.round((last.age - before.age) * 10) / 10 : null;
}

export function againstActual(p: FitnessAgePoint): string {
  if (p.actual == null) return "";
  const diff = Math.round((p.actual - p.age) * 10) / 10;
  if (diff === 0) return `the same as your age, ${Math.round(p.actual)}`;
  return `${Math.abs(diff).toFixed(1)} years ${diff > 0 ? "younger" : "older"} than your age, ${Math.round(p.actual)}`;
}

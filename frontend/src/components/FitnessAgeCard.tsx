// Garmin's fitness age today and over the last 12 months, the last row of the
// Progress page. It loads its own data, again whenever the workouts refresh (a sync).
import { useEffect, useState } from "react";
import { api } from "../api";
import { C } from "../theme";
import { FITNESS_AGE_DAYS, againstActual, fitnessAgeChange, fitnessAgePoints, type FitnessAgePoint } from "../fitnessAge";
import type { WorkoutRow } from "../types";
import { FitnessAgeChart } from "../charts/FitnessAgeChart";
import { Card, CardHead, ChartBox, Empty } from "./primitives";
import { Key, KeyRow } from "./ProgressRow";

export function FitnessAgeCard({ workouts }: { workouts: WorkoutRow[] }) {
  // undefined while loading, null when the request failed.
  const [points, setPoints] = useState<FitnessAgePoint[] | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    api.fitnessAge(FITNESS_AGE_DAYS).then(fitnessAgePoints).catch(() => null).then((p) => !cancelled && setPoints(p));
    return () => {
      cancelled = true;
    };
  }, [workouts]);

  const last = points?.[points.length - 1];
  const change = points ? fitnessAgeChange(points) : null;
  const achievable = last?.achievable;

  return (
    <Card style={{ height: last ? undefined : 120 }}>
      <CardHead title={<>Fitness Age <span style={{ color: C.muted, fontWeight: 400 }}>· Garmin's estimate, last 12 months</span></>} />
      {points && last ? (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "2px 16px", padding: "6px 13px 0", fontSize: 14 }}>
            <span style={{ fontSize: 30, fontWeight: 600, lineHeight: 1.1, fontVariantNumeric: "tabular-nums" }}>{last.age.toFixed(1)}</span>
            <span>{againstActual(last)}</span>
            {change != null && (
              <span style={{ color: change > 0 ? C.red : change < 0 ? C.successBright : C.muted }}>
                {change === 0 ? "no change" : `${change > 0 ? "+" : "-"}${Math.abs(change).toFixed(1)}`} in 12 weeks
              </span>
            )}
          </div>
          <KeyRow>
            <Key color={C.fitnessAge} line="solid">Fitness age</Key>
            <Key color={C.muted3} line="dashed">Achievable{achievable != null ? `, ${achievable.toFixed(1)} now` : ""}</Key>
            <span>lower is younger</span>
          </KeyRow>
          <div style={{ height: 178, display: "flex" }}>
            <ChartBox>
              <FitnessAgeChart points={points} />
            </ChartBox>
          </div>
        </>
      ) : (
        <Empty
          label={
            points === undefined
              ? "Loading fitness age..."
              : points === null
                ? "Could not load the fitness age."
                : "No fitness age yet. Sync Garmin to load the last 12 months."
          }
        />
      )}
    </Card>
  );
}

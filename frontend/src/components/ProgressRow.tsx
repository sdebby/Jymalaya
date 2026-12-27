// Aerobic efficiency beside the best-efforts curve: is the engine better, and
// where. Both read 12 weeks, more than the dashboard's own 60-day workout
// fetch, so the row loads its own data and again whenever that one refreshes.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../api";
import { C } from "../theme";
import { pace } from "../format";
import { EFFICIENCY_DAYS, efficiencyDates, efficiencyPoints, type EffortSport } from "../efficiency";
import type { BestEfforts, WorkoutRow } from "../types";
import { EfficiencyChart } from "../charts/EfficiencyChart";
import { LineChart } from "../charts/LineChart";
import { Card, CardHead, ChartBox, Empty } from "./primitives";
import { ToggleButton } from "./settingsControls";

const COLOR: Record<EffortSport, string> = { run: C.fit, bike: C.fat };

const durationLabel = (sec: number) => (sec < 60 ? `${sec}s` : `${sec / 60}m`);

// Round gridlines: every 100 W, or every 30 s of pace (drawn as speed).
function curveTicks(sport: EffortSport, lo: number, hi: number): number[] {
  const [from, to, step] = sport === "run" ? [1000 / hi, 1000 / lo, 30] : [lo, hi, 100];
  const out: number[] = [];
  for (let v = Math.ceil(from / step) * step; v <= to; v += step) out.push(sport === "run" ? 1000 / v : v);
  return out;
}

function SportToggle({ sport, onChange }: { sport: EffortSport; onChange: (s: EffortSport) => void }) {
  return (
    <span style={{ display: "flex", gap: 6 }}>
      {(["run", "bike"] as const).map((s) => (
        <ToggleButton key={s} active={sport === s} onClick={() => onChange(s)} label={s === "run" ? "Run" : "Bike"} fontSize={12} padding="4px 10px" color={COLOR[s]} />
      ))}
    </span>
  );
}

// Swatches are drawn as on the chart: a filled or hollow dot, a line or dashes.
export function Key({ color, line, hollow, children }: { color: string; line?: string; hollow?: boolean; children: ReactNode }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      {line ? (
        <span style={{ width: 16, borderTop: `2px ${line} ${color}` }} />
      ) : (
        <span style={{ width: 8, height: 8, boxSizing: "border-box", borderRadius: "50%", background: hollow ? "none" : color, border: `1.5px solid ${color}` }} />
      )}
      {children}
    </span>
  );
}

export function KeyRow({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 14px", padding: "4px 13px 0", fontSize: 12, color: C.muted }}>{children}</div>;
}

export function ProgressRow({ workouts }: { workouts: WorkoutRow[] }) {
  const [rows, setRows] = useState<WorkoutRow[]>(workouts);
  // undefined while loading, null when the request failed.
  const [efforts, setEfforts] = useState<BestEfforts | null | undefined>(undefined);
  const [effSport, setEffSport] = useState<EffortSport>("run");
  const [curveSport, setCurveSport] = useState<EffortSport>("bike");

  useEffect(() => {
    let cancelled = false;
    // One day over, since the read goes back from this moment, not midnight.
    api.workouts(EFFICIENCY_DAYS + 1).catch(() => workouts).then((w) => !cancelled && setRows(w));
    api.bestEfforts().catch(() => null).then((b) => !cancelled && setEfforts(b));
    return () => {
      cancelled = true;
    };
  }, [workouts]);

  const dates = useMemo(() => efficiencyDates(), [rows]);
  const points = useMemo(() => efficiencyPoints(rows, effSport, dates), [rows, effSport, dates]);
  const indoor = points.some((p) => p.indoor);
  const unit = effSport === "run" ? "m/beat" : "W/bpm";

  const curve = efforts?.[curveSport];
  // Drawn as speed, so a faster pace sits higher; read as pace.
  const fmt = (v: number) => (curveSport === "run" ? pace(1000 / v) : `${Math.round(v)}`);
  const perUnit = curveSport === "run" ? "/km" : " W";
  const labels = curve?.durations.map(durationLabel) ?? [];
  const held = curve ? [...curve.now, ...curve.before].filter((v): v is number => v != null) : [];
  const threshold = curve?.threshold ?? undefined;
  const lo = Math.min(...held, threshold ?? Infinity);
  const hi = Math.max(...held, threshold ?? -Infinity);

  return (
    <div className="m-1col" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
      <Card style={{ height: 270 }}>
        <CardHead
          title={<>Aerobic Efficiency <span style={{ color: C.muted, fontWeight: 400 }}>· {effSport === "run" ? "graded speed" : "normalized power"} per heartbeat, last 12 weeks</span></>}
          right={<SportToggle sport={effSport} onChange={setEffSport} />}
        />
        {points.length ? (
          <>
            <KeyRow>
              <Key color={COLOR[effSport]}>{effSport === "run" ? "Run" : "Ride"}</Key>
              <Key color={COLOR[effSport]} line="solid">4-week average</Key>
              {indoor && <Key color={COLOR[effSport]} hollow>{effSport === "run" ? "Treadmill" : "Trainer, averaged apart"}</Key>}
              <span>higher is fitter</span>
            </KeyRow>
            <ChartBox>
              <EfficiencyChart key={effSport} points={points} dates={dates} color={COLOR[effSport]} unit={unit} />
            </ChartBox>
          </>
        ) : (
          <Empty label={effSport === "run" ? "No runs with heart rate and graded pace in the last 12 weeks." : "No rides with heart rate and power in the last 12 weeks."} />
        )}
      </Card>
      <Card style={{ height: 270 }}>
        <CardHead
          title={<>Best Efforts <span style={{ color: C.muted, fontWeight: 400 }}>· {curveSport === "run" ? "fastest pace /km" : "highest power, W,"} held for each duration</span></>}
          right={<SportToggle sport={curveSport} onChange={setCurveSport} />}
        />
        {curve && held.length ? (
          <>
            <KeyRow>
              <Key color={COLOR[curveSport]} line="solid">Last 6 weeks</Key>
              <Key color={C.muted3} line="dotted">6 weeks before</Key>
              {threshold != null && <Key color={C.muted} line="dashed">{curveSport === "run" ? "Threshold" : "FTP"} {fmt(threshold)}{perUnit}</Key>}
            </KeyRow>
            <ChartBox>
              <LineChart
                key={curveSport}
                n={labels.length}
                series={[
                  { values: curve.before, color: C.muted3, dash: "1 5" },
                  { values: curve.now, color: COLOR[curveSport], dots: true },
                ]}
                area={false}
                min={lo}
                max={hi}
                ticks={curveTicks(curveSport, lo, hi)}
                domainPad={0.08}
                padTop={8}
                refLine={threshold}
                yFmt={fmt}
                xLabels={labels.map((label, i) => ({ i, label }))}
                legend={[
                  { label: "Before", color: C.muted3 },
                  { label: "Now", color: COLOR[curveSport] },
                ]}
                showLegend={false}
                xTip={labels.map((l) => `Best ${l}`)}
                tipFmt={(v) => fmt(v) + perUnit}
              />
            </ChartBox>
          </>
        ) : (
          <Empty
            label={
              efforts === undefined
                ? "Loading best efforts..."
                : efforts === null
                  ? "Could not load the best efforts."
                  : `No ${curveSport === "run" ? "runs" : "rides with power"} with detailed data in the last 12 weeks.`
            }
          />
        )}
      </Card>
    </div>
  );
}

// The Trends page's one chart: 8 weeks and the planned days ahead on a single
// time axis, one track per question (fitness and fatigue, form over its zones,
// sessions, HRV, resting HR, run pace, VO2max). Moving across it, or the slider under it, picks a
// day, and every track reads out that day's value.
//
// The tracks are plain SVG stretched to the column (preserveAspectRatio="none"
// with non-scaling strokes), so all text is HTML and never distorts.
import type { CSSProperties, ReactNode } from "react";
import { alpha, C, DISCIPLINE_COLOR } from "../theme";
import { FORM_ZONES, formZoneOf, signedInt } from "../formZones";
import type { Vo2maxSeries } from "../derive";
import { pace } from "../format";
import type { PaceWeek, TimelineModel, TimelinePoint } from "../timeline";

const LABEL_W = 132;
const READ_W = 128;
const PAD = 10; // above and below each track's plot

type Pick = (p: TimelinePoint) => number | null;

function path(points: TimelinePoint[], pick: Pick, lo: number, hi: number, from = 0, to = points.length - 1): string {
  const n = points.length;
  let d = "";
  let pen = false;
  for (let i = from; i <= to; i++) {
    const v = pick(points[i]);
    if (v == null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${((i / (n - 1)) * 1000).toFixed(1)} ${(100 - ((v - lo) / (hi - lo)) * 100).toFixed(2)}`;
    pen = true;
  }
  return d;
}

function range(points: TimelinePoint[], picks: Pick[], pad: number): [number, number] {
  const xs = points.flatMap((p) => picks.map((f) => f(p))).filter((v): v is number => v != null);
  return xs.length ? [Math.min(...xs) - pad, Math.max(...xs) + pad] : [0, 1];
}

const big = (color: string): CSSProperties => ({ fontSize: 24, fontWeight: 700, lineHeight: 1.3, color });
const small: CSSProperties = { fontSize: 14, color: C.muted2 };

function Track({ title, sub, height, children, read }: { title: string; sub: string; height: number; children: ReactNode; read: ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `${LABEL_W}px minmax(0, 1fr) ${READ_W}px`, borderTop: `1px solid ${C.border}` }}>
      <div style={{ padding: "12px 12px 12px 0" }}>
        <div style={{ fontSize: 15, fontWeight: 700 }}>{title}</div>
        <div style={{ fontSize: 13, color: C.muted2 }}>{sub}</div>
      </div>
      <div style={{ position: "relative", height }}>{children}</div>
      <div style={{ padding: "10px 0 0 16px", lineHeight: 1.4 }}>{read}</div>
    </div>
  );
}

function Lines({ label, lines }: { label: string; lines: { d: string; color: string; w: number; dashed?: boolean }[] }) {
  return (
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label={label} style={{ position: "absolute", left: 0, top: PAD, width: "100%", height: `calc(100% - ${2 * PAD}px)`, overflow: "visible" }}>
      {lines.map((l, i) => (
        <path key={i} d={l.d} fill="none" stroke={l.color} strokeWidth={l.w} strokeDasharray={l.dashed ? "5 5" : undefined} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const SPORT: Record<string, string> = { swim: "Swim", bike: "Bike", run: "Run", strength: "Strength" };

export function Timeline({ model, idx, onIdx, hrvAvg, rhrAvg, runPace, vo2max }: { model: TimelineModel; idx: number; onIdx: (i: number) => void; hrvAvg: number | null; rhrAvg: number | null; runPace: PaceWeek[]; vo2max: Vo2maxSeries[] }) {
  const { points, today, races } = model;
  const n = points.length;
  const last = n - 1;
  const p = points[idx];
  const x = (i: number) => (i / last) * 100;

  const [, loadHi] = range(points, [(q) => q.ctl, (q) => q.atl], 4);
  const [formMin, formMax] = range(points, [(q) => q.tsb], 3);
  // Always enough of the axis to show Fresh, Grey and Optimal.
  const fLo = Math.min(-23, formMin);
  const fHi = Math.max(30, formMax);
  const fy = (v: number) => ((fHi - v) / (fHi - fLo)) * 100;
  const [hLo, hHi] = range(points, [(q) => q.hrv], 3);
  const [rLo, rHi] = range(points, [(q) => q.rhr], 2);
  // The series is one value per day ending today, so it lines up from its end.
  // Nothing is projected past today.
  const voAt = (s: Vo2maxSeries, i: number) => (i > today ? null : s.values[s.values.length - 1 - (today - i)] ?? null);
  const voAll = vo2max.flatMap((s) => s.values);
  const [vLo, vHi] = voAll.length ? [Math.min(...voAll) - 0.5, Math.max(...voAll) + 0.5] : [0, 1];
  // One dot in the middle of each week, the faster pace higher.
  const paces = runPace.map((w) => w.pace);
  const [pFast, pSlow] = paces.length ? [Math.min(...paces) - 5, Math.max(...paces) + 5] : [0, 1];
  const paceDots = runPace.map((w) => ({ w, x: x((w.from + w.to) / 2), y: ((w.pace - pFast) / (pSlow - pFast)) * 100 }));
  const paceWeek = runPace.find((w) => idx >= w.from && idx <= w.to);
  const dayTss = (q: TimelinePoint) => q.sessions.reduce((s, y) => s + y.tss, 0);
  const tssHi = Math.max(60, ...points.map(dayTss)) * 1.05;

  const split = (pick: Pick, lo: number, hi: number, color: string, w: number) => [
    { d: path(points, pick, lo, hi, 0, today), color, w },
    { d: path(points, pick, lo, hi, today), color, w, dashed: true },
  ];

  // A date every other week, clear of "Today".
  const ticks: number[] = [];
  for (let i = 0; i < today - 5; i += 14) ticks.push(i);

  const pickAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const i = Math.max(0, Math.min(last, Math.round(((e.clientX - b.left) / b.width) * last)));
    if (i !== idx) onIdx(i);
  };
  const sports = [...new Set(p.sessions.map((s) => SPORT[s.discipline] ?? "Other"))].join(", ");

  return (
    <div style={{ overflowX: "auto" }}>
      <div style={{ minWidth: 680 }}>
        <div style={{ position: "relative" }}>
          <Track
            title="Fitness"
            sub="and fatigue"
            height={180}
            read={
              <>
                <div><span style={big(C.ctl)}>{Math.round(p.ctl)}</span> <span style={small}>fitness</span></div>
                <div><span style={big(C.atl)}>{Math.round(p.atl)}</span> <span style={small}>fatigue</span></div>
              </>
            }
          >
            <Lines label="Fitness and fatigue: the last eight weeks, then the planned days" lines={[...split((q) => q.ctl, 0, loadHi, C.ctl, 3), ...split((q) => q.atl, 0, loadHi, C.atl, 1.75)]} />
          </Track>

          <Track
            title="Form"
            sub="fitness less fatigue"
            height={140}
            read={
              <>
                <div style={big(C.tsb)}>{signedInt(p.tsb)}</div>
                <div style={small}>{formZoneOf(p.tsb).name}</div>
              </>
            }
          >
            {FORM_ZONES.map((z) => {
              const top = Math.max(0, fy(Math.min(z.to, fHi)));
              const bottom = Math.min(100, fy(Math.max(z.from, fLo)));
              if (bottom <= top) return null;
              return (
                <div key={z.name} style={{ position: "absolute", left: 0, right: 0, top: `calc(${PAD}px + (100% - ${2 * PAD}px) * ${top / 100})`, height: `calc((100% - ${2 * PAD}px) * ${(bottom - top) / 100})`, background: alpha(z.color, z.name === "Grey Zone" ? 5 : 14), overflow: "hidden" }}>
                  {bottom - top > 17 && <span style={{ position: "absolute", left: 8, top: 1, fontSize: 13, color: C.muted2 }}>{z.short}</span>}
                </div>
              );
            })}
            <Lines label="Form over its zones" lines={split((q) => q.tsb, fLo, fHi, C.tsb, 2.25)} />
          </Track>

          <Track
            title="Sessions"
            sub="TSS per day"
            height={120}
            read={
              <>
                <div><span style={big(C.text)}>{Math.round(dayTss(p))}</span> <span style={small}>TSS</span></div>
                <div style={small}>{sports || "Rest"}</div>
              </>
            }
          >
            <div style={{ position: "absolute", left: 0, right: 0, top: PAD, bottom: 0 }}>
              {points.flatMap((q, i) => {
                let y = 0;
                return q.sessions.map((s, k) => {
                  const h = (s.tss / tssHi) * 100;
                  const color = DISCIPLINE_COLOR[s.discipline] ?? C.muted;
                  const bar = (
                    <div key={`${i}-${k}`} style={{ position: "absolute", bottom: `${y}%`, left: `calc(${x(i)}% - .6%)`, width: "1.2%", height: `${h}%`, minHeight: 2, background: s.planned ? "transparent" : color, border: `1.5px solid ${color}`, borderRadius: 2 }} />
                  );
                  y += h;
                  return bar;
                });
              })}
            </div>
          </Track>

          <Track
            title="HRV"
            sub="overnight, ms"
            height={88}
            read={
              <>
                <div style={big(C.hrv)}>{p.hrv != null ? Math.round(p.hrv) : "–"}</div>
                <div style={small}>{hrvAvg != null ? `average ${hrvAvg}` : "no readings"}</div>
              </>
            }
          >
            <Lines label="Overnight heart rate variability" lines={[{ d: path(points, (q) => q.hrv, hLo, hHi), color: C.hrv, w: 2.25 }]} />
          </Track>

          <Track
            title="Resting HR"
            sub="beats per minute"
            height={88}
            read={
              <>
                <div style={big(C.restingHr)}>{p.rhr != null ? Math.round(p.rhr) : "–"}</div>
                <div style={small}>{rhrAvg != null ? `average ${rhrAvg}` : "no readings"}</div>
              </>
            }
          >
            <Lines label="Resting heart rate" lines={[{ d: path(points, (q) => q.rhr, rLo, rHi), color: C.restingHr, w: 2.25 }]} />
          </Track>

          <Track
            title="Run pace"
            sub="weekly average"
            height={100}
            read={
              <>
                <div><span style={big(C.fit)}>{paceWeek ? pace(paceWeek.pace) : "–"}</span>{paceWeek && <span style={small}> /km</span>}</div>
                <div style={small}>{paceWeek ? `week of ${dayLabel(paceWeek.monday)}` : idx > today ? "not projected" : "no runs"}</div>
              </>
            }
          >
            <Lines
              label="Average run pace of each week, faster is higher"
              lines={[{ d: paceDots.map((q, i) => `${i ? "L" : "M"}${(q.x * 10).toFixed(1)} ${q.y.toFixed(2)}`).join(""), color: C.fit, w: 2.25 }]}
            />
            {paceDots.map((q) => (
              <div key={q.w.monday} style={{ position: "absolute", left: `${q.x}%`, top: `calc(${PAD}px + (100% - ${2 * PAD}px) * ${q.y / 100})`, width: 8, height: 8, margin: "-4px 0 0 -4px", borderRadius: "50%", background: C.fit }} />
            ))}
          </Track>

          <Track
            title="VO2max"
            sub={vo2max.length > 1 ? "run and bike" : "ml/kg/min"}
            height={100}
            read={
              vo2max.length ? (
                vo2max.map((s) => (
                  <div key={s.discipline}>
                    <span style={big(s.color)}>{voAt(s, idx)?.toFixed(1) ?? "–"}</span> <span style={small}>{SPORT[s.discipline]?.toLowerCase()}</span>
                  </div>
                ))
              ) : (
                <div style={small}>no readings</div>
              )
            }
          >
            <Lines
              label="Running and cycling VO2max"
              lines={vo2max.map((s) => {
                const at = new Map(points.map((q, i) => [q, voAt(s, i)]));
                return { d: path(points, (q) => at.get(q) ?? null, vLo, vHi), color: s.color, w: 2.25 };
              })}
            />
          </Track>

          {/* One layer over every track: the planned days, races and the day picked. */}
          <div
            onPointerMove={(e) => e.pointerType === "mouse" && pickAt(e)}
            onPointerDown={pickAt}
            onPointerLeave={(e) => e.pointerType === "mouse" && onIdx(today)}
            style={{ position: "absolute", left: LABEL_W, right: READ_W, top: 0, bottom: 0, cursor: "crosshair" }}
          >
            <div style={{ position: "absolute", left: `${x(today)}%`, right: 0, top: 0, bottom: 0, background: C.future }} />
            {races.map((r) => (
              <div key={r.name + r.i} style={{ position: "absolute", left: `${x(r.i)}%`, top: 0, bottom: 0, borderLeft: `1px dashed ${C.muted2}` }}>
                <span style={{ position: "absolute", top: 4, whiteSpace: "nowrap", fontSize: 13, color: C.muted2, ...(x(r.i) > 80 ? { right: 6 } : { left: 6 }) }}>{r.name}</span>
              </div>
            ))}
            <div style={{ position: "absolute", left: `${x(idx)}%`, top: 0, bottom: 0, borderLeft: `2px solid ${C.text}`, marginLeft: -1 }} />
          </div>
        </div>

        <div style={{ padding: `10px ${READ_W}px 0 ${LABEL_W}px`, borderTop: `1px solid ${C.border}` }}>
          <div style={{ position: "relative", height: 22, fontSize: 14, color: C.muted2 }}>
            {ticks.map((i) => (
              <span key={i} style={{ position: "absolute", left: `${x(i)}%`, whiteSpace: "nowrap" }}>{dayLabel(points[i].date)}</span>
            ))}
            <span style={{ position: "absolute", left: `${x(today)}%`, transform: "translateX(-100%)", color: C.text, fontWeight: 700 }}>Today</span>
            {last - today >= 4 && <span style={{ position: "absolute", right: 0, whiteSpace: "nowrap" }}>{dayLabel(points[last].date)}</span>}
          </div>
          <input
            type="range"
            min={0}
            max={last}
            value={idx}
            onChange={(e) => onIdx(Number(e.target.value))}
            aria-label="Day shown on the timeline"
            aria-valuetext={dayLabel(p.date)}
            style={{ width: "100%", height: 32, margin: 0, accentColor: C.action }}
          />
        </div>
      </div>
    </div>
  );
}

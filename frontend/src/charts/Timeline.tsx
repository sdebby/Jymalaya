// The Trends page's one chart: 8 weeks and the planned days ahead on a single
// time axis, one track per question (fitness and fatigue, form over its zones,
// sessions, HRV, resting HR, run pace, VO2max). Moving across it, or the slider under it, picks a
// day, and every track reads out that day's value. Dragging across it with the
// mouse marks a range instead: every track then draws and reads the average of
// those days, until a click on the graphs, the slider or Clear.
//
// The tracks are plain SVG stretched to the column (preserveAspectRatio="none"
// with non-scaling strokes), so all text is HTML and never distorts.
//
// On a phone the label and the reading sit above each plot, which takes the full
// width, and the day picked is named in a line that stays under the top strip. A
// tap or a sideways swipe on a graph picks a day; an up or down swipe scrolls.
import { Fragment, useRef, type CSSProperties, type ReactNode } from "react";
import { alpha, C, DISCIPLINE_COLOR } from "../theme";
import { FORM_ZONES, formZoneOf, signedInt } from "../formZones";
import type { Vo2maxSeries } from "../derive";
import { pace } from "../format";
import { useMobile } from "../mobile";
import { mean, type PaceWeek, type RangeAverages, type TimelineModel, type TimelinePoint } from "../timeline";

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

// `layer` is the phone's own copy of the layer over the plots, one per track.
function Track({ title, sub, height, children, read, layer }: { title: string; sub: string; height: number; children: ReactNode; read: ReactNode; layer?: ReactNode }) {
  if (useMobile()) {
    return (
      <div style={{ borderTop: `1px solid ${C.border}`, padding: "10px 0 6px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, minHeight: 42 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{title}</div>
            <div style={{ fontSize: 13, color: C.muted2 }}>{sub}</div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "baseline", columnGap: 12, lineHeight: 1.3, whiteSpace: "nowrap" }}>{read}</div>
        </div>
        <div style={{ position: "relative", height }}>
          {children}
          {layer}
        </div>
      </div>
    );
  }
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

// The average of the marked days, drawn over just those days. `y` is a percent
// of the plot from its top.
function AvgLine({ x0, x1, y, color }: { x0: number; x1: number; y: number; color: string }) {
  return <div style={{ position: "absolute", left: `${x0}%`, width: `${x1 - x0}%`, top: `calc(${PAD}px + (100% - ${2 * PAD}px) * ${Math.max(0, Math.min(100, y)) / 100})`, borderTop: `2px dotted ${color}`, marginTop: -1 }} />;
}

const whole = (v: number | null) => (v != null ? String(Math.round(v)) : "–");
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const longDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
const SPORT: Record<string, string> = { swim: "Swim", bike: "Bike", run: "Run", strength: "Strength" };

export function Timeline({ model, idx, onIdx, sel, onMark, hrvAvg, rhrAvg, runPace, vo2max }: { model: TimelineModel; idx: number; onIdx: (i: number) => void; sel: { a: number; b: number; avg: RangeAverages } | null; onMark: (from: number, to: number) => void; hrvAvg: number | null; rhrAvg: number | null; runPace: PaceWeek[]; vo2max: Vo2maxSeries[] }) {
  const { points, today, races } = model;
  const mobile = useMobile();
  const n = points.length;
  const last = n - 1;
  const p = points[idx];
  const x = (i: number) => (i / last) * 100;
  const avg = sel?.avg;
  // An average line on a track whose axis runs from lo (bottom) to hi (top).
  const avgLine = (v: number | null | undefined, lo: number, hi: number, color: string) =>
    sel && v != null && <AvgLine x0={x(sel.a)} x1={x(sel.b)} y={((hi - v) / (hi - lo)) * 100} color={color} />;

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
  const voAvg = (s: Vo2maxSeries) => sel && mean(points.slice(sel.a, sel.b + 1).map((_, k) => voAt(s, sel.a + k)));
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

  // A date every other week, clear of "Today" (which needs more days on a phone).
  const ticks: number[] = [];
  for (let i = 0; i < today - (mobile ? 16 : 5); i += 14) ticks.push(i);

  const dayAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(last, Math.round(((e.clientX - b.left) / b.width) * last)));
  };
  // The day the mouse button went down on, while it is held.
  const anchor = useRef<number | null>(null);
  // Where a finger went down, until the browser takes the touch for a scroll.
  const touch = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.pointerType !== "mouse") {
      touch.current = { x: e.clientX, y: e.clientY, moved: false };
      return;
    }
    const i = dayAt(e);
    onIdx(i);
    anchor.current = i;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const i = dayAt(e);
    if (e.pointerType !== "mouse") {
      const t = touch.current;
      if (!t) return;
      const dx = Math.abs(e.clientX - t.x);
      if (!t.moved && (dx < 8 || dx < Math.abs(e.clientY - t.y))) return;
      t.moved = true;
      if (sel || i !== idx) onIdx(i);
      return;
    }
    if (anchor.current != null) onMark(anchor.current, i);
    else if (!sel && i !== idx) onIdx(i);
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = touch.current;
    touch.current = null;
    if (t && !t.moved && Math.hypot(e.clientX - t.x, e.clientY - t.y) < 8) onIdx(dayAt(e));
  };
  const plannedDays = sel ? Math.max(0, sel.b - Math.max(sel.a - 1, today)) : 0;
  // The planned days, races and the day picked, drawn over the plots.
  const layer = (names: boolean) => (
    <div
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => (touch.current = null)}
      onLostPointerCapture={() => (anchor.current = null)}
      onPointerLeave={(e) => e.pointerType === "mouse" && !sel && onIdx(today)}
      style={{ position: "absolute", left: mobile ? 0 : LABEL_W, right: mobile ? 0 : READ_W, top: 0, bottom: 0, cursor: "crosshair", userSelect: "none", touchAction: "pan-y" }}
    >
      <div style={{ position: "absolute", left: `${x(today)}%`, right: 0, top: 0, bottom: 0, background: C.future }} />
      {races.map((r) => (
        <div key={r.name + r.i} style={{ position: "absolute", left: `${x(r.i)}%`, top: 0, bottom: 0, borderLeft: `1px dashed ${C.muted2}` }}>
          {names && <span style={{ position: "absolute", top: 4, whiteSpace: "nowrap", fontSize: 13, color: C.muted2, ...(x(r.i) > 80 ? { right: 6 } : { left: 6 }) }}>{r.name}</span>}
        </div>
      ))}
      {sel ? (
        <div style={{ position: "absolute", left: `${x(sel.a)}%`, width: `${x(sel.b) - x(sel.a)}%`, top: 0, bottom: 0, boxSizing: "border-box", background: alpha(C.action, 12), borderLeft: `1px solid ${C.action}`, borderRight: `1px solid ${C.action}` }} />
      ) : (
        <div style={{ position: "absolute", left: `${x(idx)}%`, top: 0, bottom: 0, borderLeft: `2px solid ${C.text}`, marginLeft: -1 }} />
      )}
    </div>
  );
  const sports = [...new Set(p.sessions.map((s) => SPORT[s.discipline] ?? "Other"))].join(", ");

  return (
    <div style={mobile ? undefined : { overflowX: "auto" }}>
      <div style={mobile ? undefined : { minWidth: 680 }}>
        {mobile && (
          <div style={{ position: "sticky", top: "var(--m-strip, 0px)", zIndex: 2, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, minHeight: 44, background: C.pageBg, fontSize: 15, fontWeight: 600 }}>
            <span>{sel ? `${dayLabel(points[sel.a].date)} to ${dayLabel(points[sel.b].date)}` : idx === today ? "Today" : longDay(p.date)}</span>
            {(sel || idx !== today) && (
              <button type="button" onClick={() => onIdx(today)} style={{ minHeight: 44, padding: 0, border: 0, background: "none", color: C.action, font: "inherit", cursor: "pointer" }}>
                Back to today
              </button>
            )}
          </div>
        )}
        <div style={{ position: "relative" }}>
          <Track
            title="Fitness"
            layer={mobile && layer(true)}
            sub="and fatigue"
            height={180}
            read={
              <>
                <div><span style={big(C.ctl)}>{Math.round(avg?.ctl ?? p.ctl)}</span> <span style={small}>{avg ? "avg fitness" : "fitness"}</span></div>
                <div><span style={big(C.atl)}>{Math.round(avg?.atl ?? p.atl)}</span> <span style={small}>{avg ? "avg fatigue" : "fatigue"}</span></div>
              </>
            }
          >
            <Lines label="Fitness and fatigue: the last eight weeks, then the planned days" lines={[...split((q) => q.ctl, 0, loadHi, C.ctl, 3), ...split((q) => q.atl, 0, loadHi, C.atl, 1.75)]} />
            {avgLine(avg?.ctl, 0, loadHi, C.ctl)}
            {avgLine(avg?.atl, 0, loadHi, C.atl)}
          </Track>

          <Track
            title="Form"
            layer={mobile && layer(false)}
            sub="fitness less fatigue"
            height={140}
            read={
              <>
                <div><span style={big(C.tsb)}>{signedInt(avg?.tsb ?? p.tsb)}</span>{avg && <span style={small}> avg form</span>}</div>
                <div style={small}>{formZoneOf(avg?.tsb ?? p.tsb).name}</div>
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
            {avgLine(avg?.tsb, fLo, fHi, C.tsb)}
          </Track>

          <Track
            title="Sessions"
            layer={mobile && layer(false)}
            sub="TSS per day"
            height={120}
            read={
              <>
                <div><span style={big(C.text)}>{Math.round(avg?.tss ?? dayTss(p))}</span> <span style={small}>{avg ? "avg TSS/day" : "TSS"}</span></div>
                <div style={small}>{avg ? count(avg.sessions, "session") : sports || "Rest"}</div>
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
              {sel && avg && <div style={{ position: "absolute", left: `${x(sel.a)}%`, width: `${x(sel.b) - x(sel.a)}%`, bottom: `${(avg.tss / tssHi) * 100}%`, borderTop: `2px dotted ${C.text}` }} />}
            </div>
          </Track>

          <Track
            title="HRV"
            layer={mobile && layer(false)}
            sub="overnight, ms"
            height={88}
            read={
              <>
                <div style={big(C.hrv)}>{whole(avg ? avg.hrv : p.hrv)}</div>
                <div style={small}>{avg ? (avg.hrvNights ? `avg of ${count(avg.hrvNights, "night")}` : "no readings") : hrvAvg != null ? `average ${hrvAvg}` : "no readings"}</div>
              </>
            }
          >
            <Lines label="Overnight heart rate variability" lines={[{ d: path(points, (q) => q.hrv, hLo, hHi), color: C.hrv, w: 2.25 }]} />
            {avgLine(avg?.hrv, hLo, hHi, C.hrv)}
          </Track>

          <Track
            title="Resting HR"
            layer={mobile && layer(false)}
            sub="beats per minute"
            height={88}
            read={
              <>
                <div style={big(C.restingHr)}>{whole(avg ? avg.rhr : p.rhr)}</div>
                <div style={small}>{avg ? (avg.rhrNights ? `avg of ${count(avg.rhrNights, "night")}` : "no readings") : rhrAvg != null ? `average ${rhrAvg}` : "no readings"}</div>
              </>
            }
          >
            <Lines label="Resting heart rate" lines={[{ d: path(points, (q) => q.rhr, rLo, rHi), color: C.restingHr, w: 2.25 }]} />
            {avgLine(avg?.rhr, rLo, rHi, C.restingHr)}
          </Track>

          <Track
            title="Run pace"
            layer={mobile && layer(false)}
            sub="weekly average"
            height={100}
            read={
              avg ? (
              <>
                <div><span style={big(C.fit)}>{avg.pace != null ? pace(avg.pace) : "–"}</span>{avg.pace != null && <span style={small}> /km</span>}</div>
                <div style={small}>{avg.runs ? `avg of ${count(avg.runs, "run")}` : "no runs"}</div>
              </>
              ) : (
              <>
                <div><span style={big(C.fit)}>{paceWeek ? pace(paceWeek.pace) : "–"}</span>{paceWeek && <span style={small}> /km</span>}</div>
                <div style={small}>{paceWeek ? `week of ${dayLabel(paceWeek.monday)}` : idx > today ? "not projected" : "no runs"}</div>
              </>
              )
            }
          >
            <Lines
              label="Average run pace of each week, faster is higher"
              lines={[{ d: paceDots.map((q, i) => `${i ? "L" : "M"}${(q.x * 10).toFixed(1)} ${q.y.toFixed(2)}`).join(""), color: C.fit, w: 2.25 }]}
            />
            {paceDots.map((q) => (
              <div key={q.w.monday} style={{ position: "absolute", left: `${q.x}%`, top: `calc(${PAD}px + (100% - ${2 * PAD}px) * ${q.y / 100})`, width: 8, height: 8, margin: "-4px 0 0 -4px", borderRadius: "50%", background: C.fit }} />
            ))}
            {avgLine(avg?.pace, pSlow, pFast, C.fit)}
          </Track>

          <Track
            title="VO2max"
            layer={mobile && layer(false)}
            sub={vo2max.length > 1 ? "run and bike" : "ml/kg/min"}
            height={100}
            read={
              vo2max.length ? (
                vo2max.map((s) => (
                  <div key={s.discipline}>
                    <span style={big(s.color)}>{(sel ? voAvg(s) : voAt(s, idx))?.toFixed(1) ?? "–"}</span> <span style={small}>{sel && "avg "}{SPORT[s.discipline]?.toLowerCase()}</span>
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
            {vo2max.map((s) => <Fragment key={s.discipline}>{avgLine(voAvg(s), vLo, vHi, s.color)}</Fragment>)}
          </Track>

          {/* One layer over every track. */}
          {!mobile && layer(true)}
        </div>

        <div style={{ position: "relative", padding: mobile ? "10px 0 0" : `10px ${READ_W}px 0 ${LABEL_W}px`, borderTop: `1px solid ${C.border}` }}>
          <div style={{ position: "relative", height: 22, fontSize: 14, color: C.muted2 }}>
            {ticks.map((i) => (
              <span key={i} style={{ position: "absolute", left: `${x(i)}%`, whiteSpace: "nowrap" }}>{dayLabel(points[i].date)}</span>
            ))}
            <span style={{ position: "absolute", left: `${x(today)}%`, transform: "translateX(-100%)", color: C.text, fontWeight: 700 }}>Today</span>
            {!mobile && last - today >= 4 && <span style={{ position: "absolute", right: 0, whiteSpace: "nowrap" }}>{dayLabel(points[last].date)}</span>}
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
          {!mobile && (
            <div style={{ position: "absolute", right: 0, top: 10, width: READ_W, paddingLeft: 16, boxSizing: "border-box", fontSize: 13, lineHeight: 1.4, color: C.muted2 }}>
              {sel ? (
                <>
                  {count(sel.b - sel.a + 1, "day")}
                  {plannedDays > 0 && `, ${plannedDays} planned`}
                  <button type="button" onClick={() => onIdx(today)} style={{ display: "block", padding: 0, border: 0, background: "none", color: C.action, font: "inherit", fontWeight: 600, cursor: "pointer" }}>Clear</button>
                </>
              ) : (
                "Drag across the graphs for averages"
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

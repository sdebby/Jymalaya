// Garmin's fitness age over the last year: the solid line is the reading, the
// dashed one the lowest age Garmin says the athlete can reach (it breaks where
// Garmin gave none). Readings sit on their own day, so weekly and daily ones mix.
import { useState } from "react";
import { C } from "../theme";
import { dayNumber, type FitnessAgePoint } from "../fitnessAge";
import { useChartWidth } from "./useChartWidth";

const H = 168;
const PAD = { l: 40, r: 14, t: 10, b: 22 };
const MIN_LABEL_GAP = 46;

const label = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", opts);

// The first of each month between two days, as ISO days.
function monthStarts(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  for (;;) {
    if (++m > 12) [y, m] = [y + 1, 1];
    const iso = `${y}-${String(m).padStart(2, "0")}-01`;
    if (iso > to) return out;
    out.push(iso);
  }
}

export function FitnessAgeChart({ points }: { points: FitnessAgePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const { ref, w } = useChartWidth(H, 900);
  const first = points[0];
  const last = points[points.length - 1];
  const d0 = dayNumber(first.date);
  const span = Math.max(1, dayNumber(last.date) - d0);

  const values = points.flatMap((p) => (p.achievable == null ? [p.age] : [p.age, p.achievable]));
  const vmin = Math.floor(Math.min(...values));
  const vmax = Math.max(Math.ceil(Math.max(...values)), vmin + 2);
  const step = Math.ceil((vmax - vmin) / 6);
  const ticks = Array.from({ length: Math.floor((vmax - vmin) / step) + 1 }, (_, i) => vmin + i * step);

  const iw = w - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (iso: string) => PAD.l + ((dayNumber(iso) - d0) / span) * iw;
  const y = (v: number) => PAD.t + ih - ((v - vmin) / (vmax - vmin)) * ih;
  const path = (pick: (p: FitnessAgePoint) => number | null) => {
    let pen = "M";
    return points
      .map((p) => {
        const v = pick(p);
        if (v == null) {
          pen = "M";
          return "";
        }
        const cmd = `${pen}${x(p.date).toFixed(1)} ${y(v).toFixed(1)}`;
        pen = "L";
        return cmd;
      })
      .join("");
  };

  let labelled = -Infinity;
  const months = monthStarts(first.date, last.date).filter((iso) => {
    const at = x(iso);
    if (at - labelled < MIN_LABEL_GAP || at > w - PAD.r - 12) return false;
    labelled = at;
    return true;
  });
  // A birthday raises the fitness age by itself, so the jump is named.
  const birthday = points.findIndex((p, i) => i > 0 && p.actual != null && points[i - 1].actual != null && p.actual > points[i - 1].actual!);
  const bx = birthday > 0 ? (x(points[birthday - 1].date) + x(points[birthday].date)) / 2 : 0;
  const bLeft = bx > w - 80;

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const ctm = e.currentTarget.getScreenCTM();
    if (!ctm) return;
    const px = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse()).x;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p.date) - px) < Math.abs(x(points[best].date) - px)) best = i;
    });
    setHover(best);
  }

  const at = hover != null ? points[hover] : undefined;
  const tipW = 132;
  return (
    <div ref={ref} style={{ width: "100%", height: "100%" }}>
      <svg
        viewBox={`0 0 ${w} ${H}`}
        width="100%"
        height="100%"
        style={{ display: "block" }}
        role="img"
        aria-label={`Fitness age from ${first.age.toFixed(1)} on ${first.date} to ${last.age.toFixed(1)} on ${last.date}`}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={w - PAD.r} y1={y(v)} y2={y(v)} stroke={C.gridline} />
            <text x={PAD.l - 6} y={y(v) + 3} fontSize={10.5} fill={C.muted} textAnchor="end">{v}</text>
          </g>
        ))}
        {months.map((iso) => (
          <text key={iso} x={x(iso)} y={H - 6} fontSize={10.5} fill={C.muted} textAnchor="middle">{label(iso, { month: "short" })}</text>
        ))}
        {birthday > 0 && (
          <>
            <line x1={bx} x2={bx} y1={PAD.t} y2={PAD.t + ih} stroke={C.crosshair} strokeDasharray="1 4" />
            <text x={bLeft ? bx - 6 : bx + 6} y={PAD.t + 9} fontSize={10.5} fill={C.muted} textAnchor={bLeft ? "end" : "start"}>
              Turned {Math.round(points[birthday].actual!)}
            </text>
          </>
        )}
        <path d={path((p) => p.achievable)} fill="none" stroke={C.muted3} strokeWidth={1.5} strokeDasharray="6 4" />
        <path d={path((p) => p.age)} fill="none" stroke={C.fitnessAge} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(last.date)} cy={y(last.age)} r={4.5} fill={C.fitnessAge} stroke={C.card} strokeWidth={2} />
        {at && (
          <g pointerEvents="none">
            <line x1={x(at.date)} x2={x(at.date)} y1={PAD.t} y2={PAD.t + ih} stroke={C.crosshair} />
            <circle cx={x(at.date)} cy={y(at.age)} r={4} fill={C.fitnessAge} stroke={C.card} strokeWidth={1.5} />
            <g transform={`translate(${x(at.date) + 10 + tipW > w ? x(at.date) - tipW - 10 : x(at.date) + 10} ${PAD.t + ih - 40})`}>
              <rect width={tipW} height={34} rx={4} fill={C.bar} stroke={C.cardBorder} />
              <text x={8} y={14} fontSize={10.5} fill={C.muted3}>{label(at.date, { day: "numeric", month: "short", year: "numeric" })}</text>
              <text x={8} y={28} fontSize={11} fontWeight={600} fill={C.text}>Fitness age {at.age.toFixed(1)}</text>
            </g>
          </g>
        )}
      </svg>
    </div>
  );
}

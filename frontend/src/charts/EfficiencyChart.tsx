// Aerobic efficiency: one dot per workout over the last 12 weeks and the 4-week
// trailing average. Outdoor is a filled dot and a solid line, indoor a hollow
// dot and a dotted one. Hover reads the nearest workout.
import { useState } from "react";
import { C } from "../theme";
import { monthDay } from "../format";
import { trailingMean, type EfficiencyPoint } from "../efficiency";
import { useChartWidth } from "./useChartWidth";

const H = 200;
const PAD = { l: 40, r: 14, t: 8, b: 22 };

export function EfficiencyChart({ points, dates, color, unit }: { points: EfficiencyPoint[]; dates: string[]; color: string; unit: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const { ref, w } = useChartWidth(H, 620);
  const n = dates.length;
  const values = points.map((p) => p.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max((hi - lo) * 0.14, 0.02);
  const [vmin, vmax] = [lo - pad, hi + pad];
  const iw = w - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (i / (n - 1)) * iw;
  const y = (v: number) => PAD.t + ih - ((v - vmin) / (vmax - vmin)) * ih;

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const ctm = e.currentTarget.getScreenCTM();
    if (!ctm) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    let best = 0;
    points.forEach((q, k) => {
      if (Math.hypot(x(q.i) - p.x, y(q.value) - p.y) < Math.hypot(x(points[best].i) - p.x, y(points[best].value) - p.y)) best = k;
    });
    setHover(best);
  }

  const at = hover != null ? points[hover] : undefined;
  const tipW = 118;
  return (
    <div ref={ref} style={{ width: "100%", height: "100%" }}>
      <svg
        viewBox={`0 0 ${w} ${H}`}
        width="100%"
        height="100%"
        style={{ display: "block" }}
        role="img"
        aria-label={`${points.length} workouts, from ${values[0].toFixed(2)} to ${values[values.length - 1].toFixed(2)} ${unit}`}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {[0, 1, 2, 3, 4].map((t) => {
          const v = vmin + ((vmax - vmin) * t) / 4;
          return (
            <g key={t}>
              <line x1={PAD.l} x2={w - PAD.r} y1={y(v)} y2={y(v)} stroke={C.gridline} />
              <text x={PAD.l - 6} y={y(v) + 3} fontSize={10.5} fill={C.muted} textAnchor="end">{v.toFixed(2)}</text>
            </g>
          );
        })}
        {[0, 14, 28, 42, 56, 70, n - 1].map((i) => (
          <text key={i} x={x(i)} y={H - 6} fontSize={10.5} fill={C.muted} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}>
            {i === n - 1 ? "now" : monthDay(`${dates[i]}T12:00:00`)}
          </text>
        ))}
        {[false, true].map((indoor) => {
          const mean = trailingMean(points.filter((p) => p.indoor === indoor));
          return (
            mean.length > 1 && (
              <polyline
                key={String(indoor)}
                points={mean.map((m) => `${x(m.i).toFixed(1)},${y(m.value).toFixed(1)}`).join(" ")}
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={indoor ? "1 5" : undefined}
              />
            )
          );
        })}
        {points.map((p, k) => (
          <circle key={k} cx={x(p.i)} cy={y(p.value)} r={k === hover ? 5 : 3.6} fill={p.indoor ? C.card : color} stroke={p.indoor ? color : C.card} strokeWidth={1.5} />
        ))}
        {at && (
          <g pointerEvents="none" transform={`translate(${x(at.i) + 10 + tipW > w ? x(at.i) - tipW - 10 : x(at.i) + 10} ${Math.min(Math.max(y(at.value) - 17, 2), H - PAD.b - 36)})`}>
            <rect width={tipW} height={34} rx={4} fill={C.bar} stroke={C.cardBorder} />
            <text x={8} y={14} fontSize={10.5} fill={C.muted3}>
              {monthDay(`${at.date}T12:00:00`)}
              {at.indoor ? ", indoor" : ""}
            </text>
            <text x={8} y={28} fontSize={11} fontWeight={600} fill={C.text}>{at.value.toFixed(2)} {unit}</text>
          </g>
        )}
      </svg>
    </div>
  );
}

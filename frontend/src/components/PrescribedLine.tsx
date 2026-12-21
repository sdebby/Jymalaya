import { useEffect, useState } from "react";
import { C } from "../theme";
import { api } from "../api";
import type { WorkoutPrescription } from "../types";

// The session the plan prescribed for this workout, in one slim line of the
// completed-workout modal, with a Change select to fix the automatic match.
// The match itself is computed by the backend (app/compliance.py); re-linking
// drops the cached analysis there, so onRelinked clears it here too.
export function PrescribedLine({ activityId, onRelinked }: { activityId: string; onRelinked: () => void }) {
  const [found, setFound] = useState<WorkoutPrescription | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    setFound(undefined);
    api.workoutPrescription(activityId, ctl.signal).then(setFound, () => {});
    return () => ctl.abort();
  }, [activityId]);

  // Nothing prescribed near this workout and nothing linked: workouts from
  // before prescriptions were kept. No line at all, rather than an empty one.
  // Switched off in Settings: the coach does not judge against prescriptions,
  // so the line goes too.
  if (!found || found.enabled === false) return null;
  if (!found.match && found.candidates.length === 0 && found.source !== "manual") return null;

  async function change(value: string) {
    setSaving(true);
    setError(null);
    try {
      let link: { date: string; sessionIndex: number } | "none" | "auto";
      if (value === "none" || value === "auto") link = value;
      else {
        const [date, index] = value.split("|");
        link = { date, sessionIndex: Number(index) };
      }
      setFound(await api.linkPrescription(activityId, link));
      onRelinked();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const m = found.match;
  const hit = m?.target_hit;
  const current = m ? `${m.date}|${m.session_index}` : found.source === "manual" ? "none" : "";

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 13, color: C.mutedBright2 }}>
      <span style={{ fontSize: 10, letterSpacing: ".06em", textTransform: "uppercase", color: C.mutedBright }}>Prescribed</span>
      {m ? (
        <span>
          <strong style={{ color: C.white }}>{m.session.title || m.session.discipline}</strong>
          {" · "}
          {dayLabel(m.date)}
          {m.session.duration_min != null && ` · ${Math.round(m.session.duration_min)} min`}
          {m.session.estimated_tss != null && ` · ${Math.round(m.session.estimated_tss)} TSS`}
          {" · "}
          <span style={{ color: m.status === "completed" ? C.successBright : C.text, fontWeight: 600 }}>{m.status}</span>
          {hit?.status === "ok" && hit.pct != null && ` · ${hit.pct}% on target`}
          {found.source === "manual" && " · linked by you"}
        </span>
      ) : (
        <span>{found.source === "manual" ? "not a planned session (set by you)" : "no planned session matched"}</span>
      )}
      <select
        value={current}
        disabled={saving}
        onChange={(e) => change(e.target.value)}
        title="Change which planned session this workout counts as"
        style={{
          marginLeft: "auto",
          background: "#181b1f",
          color: C.text,
          border: `1px solid ${C.cardBorder}`,
          borderRadius: 4,
          padding: "4px 8px",
          fontSize: 11.5,
          fontWeight: 600,
          outline: "none",
          cursor: saving ? "default" : "pointer",
          maxWidth: "min(340px, 100%)",
          minWidth: 0,
        }}
      >
        {current === "" && <option value="">Change</option>}
        <option value="auto">Match automatically</option>
        {found.candidates.map((c) => (
          <option key={`${c.date}|${c.session_index}`} value={`${c.date}|${c.session_index}`}>
            {dayLabel(c.date)} · {c.discipline} · {c.title || "session"}
            {c.duration_min != null ? ` · ${Math.round(c.duration_min)} min` : ""}
            {c.taken_by ? " (matched to another workout)" : ""}
          </option>
        ))}
        <option value="none">Not a planned session</option>
      </select>
      {error && <span style={{ flexBasis: "100%", color: C.red, fontSize: 12 }}>Change failed: {error}</span>}
    </div>
  );
}

// "Thu, Dec 18" from an ISO calendar day, read as a local date (never via UTC,
// which moves the day west of UTC).
function dayLabel(iso: string): string {
  const [y, mo, d] = iso.split("-").map(Number);
  const date = new Date(y, mo - 1, d);
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

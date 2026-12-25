import { C, DISCIPLINE_COLOR } from "../theme";
import { monthDay } from "../format";
import { WorkoutGraph } from "../charts/WorkoutGraph";
import { cap } from "./SessionModal";
import type { AthleteProfile, CoachWorkout } from "../types";

// Where a workout shown in the chat stands: "open" can still be saved.
export type CoachWorkoutState = "open" | "saved" | "replaced" | "passed" | "no_day";

export const COACH_WORKOUT_STATE_TEXT: Record<CoachWorkoutState, string> = {
  open: "not saved yet",
  saved: "saved to plan",
  replaced: "replaced by a later version",
  passed: "this day has passed",
  no_day: "not for a plan day",
};

// A workout the coach proposed or saved, drawn in the chat in place of its
// steps in text. Clicking it opens the full session modal.
export function CoachWorkoutCard({
  workout,
  state,
  profile,
  saving,
  error,
  onOpen,
  onSave,
  fill,
}: {
  workout: CoachWorkout;
  state: CoachWorkoutState;
  profile: AthleteProfile | null;
  saving: boolean;
  error: string | null;
  onOpen: () => void;
  onSave: () => void;
  fill: boolean;
}) {
  const s = workout.session;
  const accent = DISCIPLINE_COLOR[s.discipline] ?? C.muted;
  const facts = [
    workout.date && `${workout.day_name ?? ""} ${monthDay(workout.date)}`.trim(),
    s.duration_min != null && `${s.duration_min} min`,
    s.estimated_tss != null && `${Math.round(s.estimated_tss)} TSS`,
  ].filter(Boolean);
  const button: React.CSSProperties = { cursor: "pointer", borderRadius: 6, padding: fill ? "9px 14px" : "6px 12px", fontSize: fill ? 13 : 11.5, fontWeight: 600, fontFamily: "inherit", whiteSpace: "nowrap" };

  return (
    <div
      style={{ width: fill ? "100%" : 520, maxWidth: "100%", boxSizing: "border-box", background: C.modalInner, border: `1px solid ${C.cardBorder}`, borderTop: `3px solid ${accent}`, borderRadius: 8, padding: "10px 13px", display: "flex", flexDirection: "column", gap: 8, opacity: state === "replaced" ? 0.6 : 1 }}
    >
      <div onClick={onOpen} title="Open the workout" style={{ cursor: "pointer", display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 13.5, fontWeight: 700, color: C.white }}>{s.title || `${cap(s.discipline)} session`}</span>
          <span style={{ fontSize: 11.5, color: C.mutedBright2 }}>{facts.join(" · ")}</span>
        </div>
        {s.structure?.some((x) => (x.duration_min ?? 0) > 0) && (
          <WorkoutGraph discipline={s.discipline} segments={s.structure} profile={profile} h={110} />
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        {state === "open" && (
          <button onClick={onSave} disabled={saving} style={{ ...button, background: C.form, border: `1px solid ${C.form}`, color: "#fff", opacity: saving ? 0.7 : 1 }}>
            {saving ? "Saving…" : "Save to plan"}
          </button>
        )}
        <button onClick={onOpen} style={{ ...button, background: "transparent", border: `1px solid ${C.modalControlBorder}`, color: C.textChip }}>
          Open workout
        </button>
        <span style={{ marginLeft: "auto", fontSize: 10.5, color: state === "saved" ? C.fit : C.muted2 }}>{COACH_WORKOUT_STATE_TEXT[state]}</span>
      </div>
      {error && <span style={{ fontSize: 11.5, color: C.red }}>Save failed: {error}</span>}
    </div>
  );
}

import { useEffect, useRef, useState, type CSSProperties } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { alpha, C, DISCIPLINE_COLOR } from "../theme";
import { api, isAbortError } from "../api";
import {
  clearChat,
  loadChat,
  loadIncludeContext,
  saveChat,
  saveIncludeContext,
  type ChatMsg,
} from "../chatStore";
import { GENERAL_SUGGESTIONS, localISO, syncSuggestions } from "../derive";
import { km, monthDay } from "../format";
import { COACH_WORKOUT_STATE_TEXT, CoachWorkoutCard, type CoachWorkoutState } from "./CoachWorkoutCard";
import { SessionModal } from "./SessionModal";
import type { AthleteProfile, CoachAttachment, CoachWorkout, Plan, PlanAttachment, SeasonWeekAttachment, WorkoutRow } from "../types";

// Only the most recent turns go to Claude; the panel still shows the full 7 days.
const HISTORY_SENT_TO_API = 20;

// Slash commands surfaced in the hint popup when the user types "/".
const COMMANDS = [
  { cmd: "/last", desc: "send your latest workout to the coach — add a question after it" },
  { cmd: "/summary", desc: "show the current plan's coach summary (from the last sync)" },
  { cmd: "/clear", desc: "reset the chat and delete the saved history" },
  { cmd: "/help", desc: "list all chat commands" },
];

// The /help reply, built from the same list that drives the hint popup.
const HELP_TEXT =
  "**Chat commands**\n" + COMMANDS.map((c) => `\`${c.cmd}\` — ${c.desc}`).join("\n");

const FAILED_TEXT = "I couldn't reach the coach just now — please try again in a moment.";

// Shown when a command that sends training data is used with the context
// toggle off, rather than quietly sending the data anyway.
const NO_CONTEXT_TEXT =
  "Include context is off, so I'm not looking at your training data. Switch **Include context** on next to Send and ask again.";

// Send / Stop share the composer button shape; only the colours differ.
const BTN: CSSProperties = {
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
  padding: "0 18px",
  borderRadius: 6,
  fontSize: 13.5,
  fontWeight: 600,
  flex: "none",
};

// Stop only abandons the browser's wait: the backend turn keeps running, so a
// plan edit the coach had already made stands. We deliberately don't refetch
// here -- a dashboard refresh remounts every panel and would yank the athlete
// away from the chat they are still using.
const STOPPED_TEXT =
  "Stopped. The coach may still finish on the server — reload the page to see any plan change it made.";

function greeting(): ChatMsg {
  return {
    role: "coach",
    text: "Hi — I'm your coach. Ask about tomorrow's session, how to handle fatigue, or what to do this weekend.\nType /help to see the chat commands.",
    ts: Date.now(),
  };
}

// One line naming a completed workout in the chat. Its full recorded data
// (streams, laps, zones, ratings, the cached analysis) is not in the message:
// the request names the workout in workout_ids and the backend adds the data to
// the coach's system context (app/ai/workout_context.py), so it is neither
// shown in the bubble nor repeated through the history.
function workoutHeader(w: WorkoutRow, when: string): string {
  const distance =
    w.distance_m == null ? null : w.discipline === "swim" ? `${Math.round(w.distance_m)} m` : `${km(w.distance_m)} km`;
  const parts = [
    when,
    w.discipline,
    w.title,
    w.duration_sec != null && `${Math.round(w.duration_sec / 60)} min`,
    distance,
    w.tss != null && `TSS ${Math.round(w.tss)}`,
    w.is_brick_split && "part of a brick",
  ].filter(Boolean);
  return `${parts.join(", ")} (activity ${w.activity_id}, full recorded data attached)`;
}

// The most recent workout, sent to the coach on /last.
function lastWorkout(workouts: WorkoutRow[]): WorkoutRow | null {
  if (!workouts.length) return null;
  return [...workouts].sort((a, b) => b.time.localeCompare(a.time))[0];
}

// The distinct workouts attached in the turns sent to Claude plus this one,
// newest first: the backend reads each one's full data (at most 3).
const MAX_ATTACHED_WORKOUTS = 3;
function attachedWorkoutIds(history: ChatMsg[], current?: string): string[] {
  // The backend's activity-id pattern: an odd value from storage must not 422 the turn.
  const ids = [current, ...[...history].reverse().map((m) => m.workoutId)].filter(
    (id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id),
  );
  return [...new Set(ids)].slice(0, MAX_ATTACHED_WORKOUTS);
}

// Where the workout `i` of message `at` stands. A proposal gives way to a later
// one for the same day and sport, or to its own message's one once that is
// saved, so the same workout cannot be saved twice.
function coachWorkoutState(messages: ChatMsg[], at: number, i: number): CoachWorkoutState {
  const w = messages[at].workouts![i];
  if (w.saved) return "saved";
  const same = (x: CoachWorkout) => x.date === w.date && x.session.discipline === w.session.discipline;
  if (messages[at].workouts!.some((x, k) => k !== i && x.saved && same(x))) return "replaced";
  if (messages.slice(at + 1).some((m) => m.workouts?.some(same))) return "replaced";
  if (!w.date) return "no_day";
  return w.date < localISO(new Date()) ? "passed" : "open";
}

// The proposals still on the table in the turns sent to Claude, newest first:
// the history carries only text, so these go along for "yes, save it".
const MAX_PROPOSED_WORKOUTS = 3;
function openProposals(messages: ChatMsg[]): CoachWorkout[] {
  const from = Math.max(0, messages.length - HISTORY_SENT_TO_API);
  return messages
    .flatMap((m, at) =>
      at < from ? [] : (m.workouts ?? []).filter((_, i) => ["open", "no_day"].includes(coachWorkoutState(messages, at, i))),
    )
    .reverse()
    .slice(0, MAX_PROPOSED_WORKOUTS);
}

// A saved workout's place in the current plan, for Send to device: undefined
// once the session there is another one (moved, edited or re-planned since).
function indexInPlan(plan: Plan | null, w: CoachWorkout): number | undefined {
  if (!w.saved || w.session_index == null) return undefined;
  const s = plan?.days?.find((d) => d.date === w.date)?.sessions?.[w.session_index];
  return s && JSON.stringify(s) === JSON.stringify(w.session) ? w.session_index : undefined;
}

// Markdown rendering of the cached plan for /summary — same numbers as the
// post-sync PlanSummaryModal, shown locally in the chat without a Claude call.
function formatPlanSummary(plan: Plan): string {
  const trained = (plan.days ?? []).filter((d) => !d.is_rest_day);
  const sessions = trained.reduce((a, d) => a + d.sessions.length, 0);
  const totalTss = trained.reduce(
    (a, d) => a + d.sessions.reduce((s, x) => s + (x.estimated_tss || 0), 0),
    0,
  );
  const totalHours =
    trained.reduce((a, d) => a + d.sessions.reduce((s, x) => s + (x.duration_min || 0), 0), 0) / 60;

  const generated = plan._meta?.generated_at
    ? ` · generated ${new Date(plan._meta.generated_at).toLocaleString()}`
    : "";
  const chips = [
    plan.periodization_phase && `**Phase:** ${plan.periodization_phase}`,
    plan.weekly_tss_target != null && `**Target:** ${Math.round(plan.weekly_tss_target)} TSS`,
    `**Planned:** ${totalHours.toFixed(1)} h · ${Math.round(totalTss)} TSS`,
    `**Sessions:** ${sessions}`,
  ]
    .filter(Boolean)
    .join(" · ");

  const parts = [`**Current 7-day plan**${generated}`, chips];
  if (plan.summary) parts.push(plan.summary);
  if (plan.coach_notes) parts.push(`**Coach notes**\n${plan.coach_notes}`);
  return parts.join("\n\n");
}

// Readable dump of an attached planned session, prepended to the user's question.
// The "plan reference" line gives the coach the exact (date, index) address its
// plan-editing tools need.
function formatPlanSession(a: PlanAttachment): string {
  const s = a.session;
  const lines = [
    `day: ${a.dayName} ${a.date}`,
    `discipline: ${s.discipline}`,
    s.title && `title: ${s.title}`,
    s.type && `type: ${s.type}`,
    s.duration_min != null && `duration: ${s.duration_min} min`,
    s.estimated_tss != null && `estimated TSS: ${s.estimated_tss}`,
    s.zones_target &&
      `target zones: ${Object.entries(s.zones_target)
        .map(([z, v]) => `${z} ${v}`)
        .join(" · ")}`,
    s.notes && `notes: ${s.notes}`,
  ].filter(Boolean) as string[];
  if (s.structure?.length) {
    lines.push("structure:");
    for (const seg of s.structure) {
      const parts = [
        seg.segment,
        seg.duration_min != null ? `${seg.duration_min} min` : null,
        seg.zone,
        seg.target_power_w ? `${seg.target_power_w} W` : null,
        seg.notes,
      ].filter(Boolean);
      lines.push(`  - ${parts.join(", ")}`);
    }
  }
  lines.push(`plan reference: date=${a.date}, session_index=${a.sessionIndex}`);
  return lines.join("\n");
}

// A season-plan week attached from its week panel: the week's targets and the
// address the adjust_season_plan tool uses (the week's first day).
function formatSeasonWeek(a: SeasonWeekAttachment): string {
  const w = a.week;
  const lines = [
    `season plan week ${w.index} of ${a.weeksInPlan}, starting ${a.dayName} ${a.date}`,
    `phase: ${w.phase}, kind: ${w.kind}`,
    `target: ${Math.round(w.target_tss)} TSS (${w.target_hours.toFixed(1)} h)`,
    w.actual_tss != null && `done so far: ${Math.round(w.actual_tss)} TSS`,
    w.focus && `focus: ${w.focus}`,
    w.pinned && `pinned by the athlete${w.pin_note ? `: ${w.pin_note}` : ""}`,
    `season plan reference: week_start=${a.date}`,
  ].filter(Boolean) as string[];
  return lines.join("\n");
}

// The chip's subject: what to colour it by and what to call it. A season week
// has no discipline, so it takes the muted dot.
function attachmentSubject(a: CoachAttachment): { discipline: string; label: string } {
  if (a.kind === "season_week") return { discipline: "other", label: `Season week ${a.week.index}, ${a.week.phase}` };
  return a.kind === "workout"
    ? { discipline: a.workout.discipline, label: a.workout.title || a.workout.discipline }
    : { discipline: a.session.discipline, label: a.session.title || a.session.discipline };
}

function attachmentWhen(a: CoachAttachment): string {
  if (a.kind === "season_week") return "season plan";
  return a.kind === "workout" ? "completed" : "planned";
}

function attachmentText(a: CoachAttachment): string {
  if (a.kind === "season_week") return `About this season plan week:\n${formatSeasonWeek(a)}`;
  // A completed workout has no plan reference line: it is history, so the
  // coach's plan-editing tools do not address it.
  return a.kind === "workout"
    ? `About this completed workout: ${workoutHeader(a.workout, `${a.dayName} ${a.date}`)}`
    : `About this planned workout:\n${formatPlanSession(a)}`;
}

// Speech bubble with a spark, from assets/coach-icon.svg. Inlined rather than
// imported so it picks up the theme's form/fit colors.
function CoachIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path
        d="M4.2 2.6 H11.8 A2.6 2.6 0 0 1 14.4 5.2 V8.2 A2.6 2.6 0 0 1 11.8 10.8 H7.6 L4.6 13.4 V10.8 A2.6 2.6 0 0 1 2 8.2 V5.2 A2.6 2.6 0 0 1 4.2 2.6 Z"
        stroke={C.action}
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M8 4.5 L8.75 6 L10.2 6.7 L8.75 7.4 L8 8.9 L7.25 7.4 L5.8 6.7 L7.25 6 Z" fill={C.fit} />
    </svg>
  );
}

export function CoachChat({
  workouts,
  plan,
  tsb,
  attachment,
  dropHint = null,
  onClearAttachment,
  onPlanUpdated,
  fill = false,
  visible = true,
}: {
  workouts: WorkoutRow[];
  plan: Plan | null;
  tsb: number | null | undefined;
  attachment: CoachAttachment | null;
  // A completed workout is being carried toward the chat, which takes the drop.
  dropHint?: { color: string; over: boolean } | null;
  onClearAttachment: () => void;
  onPlanUpdated: () => void;
  // The phone layout: the chat is a whole tab and fills its height.
  fill?: boolean;
  // False while another page or tab hides the (still mounted) chat.
  visible?: boolean;
}) {
  const [messages, setMessages] = useState<ChatMsg[]>(() => {
    const saved = loadChat();
    return saved.length ? saved : [greeting()];
  });
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  // "Include context": on = the backend sends the athlete's data (and the coach
  // can edit the plan); off = a general triathlon question, no data sent.
  const [includeContext, setIncludeContext] = useState(loadIncludeContext);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // The request the Stop button aborts. `kind` decides what stopping means:
  // only a coach turn can have changed the plan behind our back.
  const pending = useRef<{ ctrl: AbortController; kind: "coach" | "summary" } | null>(null);

  // The workout modal: opens by itself when a reply brings a workout, and from
  // its card. Message timestamp + position, so it survives new messages.
  const [openWorkout, setOpenWorkout] = useState<{ ts: number; i: number } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<{ key: string; text: string } | null>(null);
  // Checked before the state lands: two clicks in one tick must not add twice.
  const saveBusy = useRef(false);

  // The cards' graphs turn zones into watts and pace from the profile.
  const hasWorkouts = messages.some((m) => m.workouts?.length);
  const [profile, setProfile] = useState<AthleteProfile | null>(null);
  useEffect(() => {
    if (!hasWorkouts) return;
    let live = true;
    api
      .athlete()
      .then((p) => live && setProfile(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [hasWorkouts]);

  // Save a shown workout exactly as shown. Rejects on failure (the modal shows
  // the reason itself; the card's button goes through saveFromCard).
  async function saveWorkout(ts: number, i: number, w: CoachWorkout) {
    if (saveBusy.current) return;
    saveBusy.current = true;
    setSaving(`${ts}-${i}`);
    setSaveError(null);
    try {
      const at = await api.saveCoachWorkout(w);
      setMessages((all) =>
        all.map((m) =>
          m.ts === ts && m.workouts
            ? {
                ...m,
                workouts: m.workouts.map((x, k) => (k === i ? { ...x, saved: true, session_index: at.session_index } : x)),
                // A "Save this to my plan" chip would now add it a second time.
                suggestions: m.suggestions?.filter((q) => !/\bsave\b/i.test(q)),
              }
            : m,
        ),
      );
      onPlanUpdated();
    } finally {
      saveBusy.current = false;
      setSaving(null);
    }
  }

  function saveFromCard(ts: number, i: number, w: CoachWorkout) {
    saveWorkout(ts, i, w).catch((e) =>
      setSaveError({ key: `${ts}-${i}`, text: e instanceof Error ? e.message : String(e) }),
    );
  }

  // Command hint: shown while the input is a "/" prefix that hasn't been completed yet.
  const cmdHints = input.startsWith("/")
    ? COMMANDS.filter((c) => c.cmd.startsWith(input.trim()) && input.trim() !== c.cmd)
    : [];

  // The three chips: the follow-up questions the coach ended its latest reply
  // with. A clean chat (nothing asked yet), or one where no reply carried any,
  // gets questions about the last sync instead -- or general ones with the
  // context toggle off, since those must not name the athlete's data.
  const asked = messages.some((m) => m.role === "user");
  const fromCoach = asked
    ? [...messages].reverse().find((m) => m.role === "coach" && m.suggestions?.length)?.suggestions
    : undefined;
  const suggestions = fromCoach ?? (includeContext ? syncSuggestions(workouts, plan, tsb) : GENERAL_SUGGESTIONS);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    // Not on every message change: saving a card further up must not scroll away from it.
    // Again on being shown: an answer that came while hidden could not scroll.
  }, [messages.length, loading, visible]);

  useEffect(() => {
    saveChat(messages);
  }, [messages]);

  // A workout was just attached from the Predicted Week panel: bring the chat
  // into view and put the cursor in the input so the user can type their question.
  // Attaching a workout IS a request to discuss it, so it turns the context
  // toggle back on rather than silently dropping the attachment on send.
  // A workout dragged onto the chat is already in view, and a scroll would move
  // the chip out from under the copy flying onto it.
  useEffect(() => {
    if (attachment) {
      const dropped = attachment.kind === "workout" && !!attachment.droppedAt;
      // A phone already shows the chat as its own tab, and focusing would throw
      // the keyboard over the chip the athlete has just brought in.
      if (!fill) {
        if (!dropped) scrollRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
        inputRef.current?.focus({ preventScroll: dropped });
      }
      setIncludeContext((on) => {
        if (!on) saveIncludeContext(true);
        return true;
      });
    }
  }, [attachment]);

  // Off means no training data leaves the browser, and an attached workout is
  // exactly that -- so detach it instead of keeping a chip that won't be sent.
  function toggleContext() {
    const next = !includeContext;
    setIncludeContext(next);
    saveIncludeContext(next);
    if (!next && attachment) onClearAttachment();
  }

  async function ask(text: string) {
    let t = text.trim();
    if (!t || loading) return;
    // The completed workout this message sends, if any (attachment or /last).
    let workoutId: string | undefined;

    // Slash commands are handled locally before anything goes to the API.
    if (t.startsWith("/")) {
      const [cmd, ...rest] = t.split(/\s+/);
      const extra = rest.join(" ");
      if (cmd === "/clear") {
        setInput("");
        resetChat();
        return;
      }
      if (cmd === "/help") {
        setInput("");
        setMessages((m) => [...m, { role: "coach", text: HELP_TEXT, ts: Date.now() }]);
        return;
      }
      if (cmd === "/summary") {
        // Answered locally from the cached plan — no sync, no Claude call.
        setInput("");
        setLoading(true);
        const ctrl = beginRequest("summary");
        let plan: Plan | null;
        try {
          plan = await api.recommendation(ctrl.signal);
        } catch {
          return; // stopped by the user: stop() has already restored the UI
        } finally {
          endRequest(ctrl);
        }
        setMessages((m) => [
          ...m,
          {
            role: "coach",
            text: plan
              ? formatPlanSummary(plan)
              : "No plan yet — run a sync (or trigger a recommendation) first.",
            ts: Date.now(),
          },
        ]);
        setLoading(false);
        return;
      }
      if (cmd === "/last") {
        // The whole command is a workout dump; it has no meaning with the
        // context toggle off, and must not sneak the data past it.
        if (!includeContext) {
          setInput("");
          setMessages((m) => [...m, { role: "coach", text: NO_CONTEXT_TEXT, ts: Date.now() }]);
          return;
        }
        const last = lastWorkout(workouts);
        if (!last) {
          setInput("");
          setMessages((m) => [
            ...m,
            { role: "coach", text: "No workouts synced yet — run a Garmin sync first.", ts: Date.now() },
          ]);
          return;
        }
        const when = last.date ?? last.time.slice(0, 10);
        workoutId = last.activity_id;
        t =
          `Here is my last workout: ${workoutHeader(last, when)}\n\n` +
          (extra || "Analyze this workout for me — how did it go, and what should I take from it?");
      } else {
        setInput("");
        setMessages((m) => [
          ...m,
          { role: "coach", text: `Unknown command ${cmd} — type /help to see the available commands.`, ts: Date.now() },
        ]);
        return;
      }
    }

    // An attached workout rides along with the question (not with slash
    // commands — those carry their own context). Attaching turns the toggle
    // back on, so the guard here is belt-and-braces.
    if (attachment && includeContext && !text.trim().startsWith("/")) {
      t = `${attachmentText(attachment)}\n\n${t}`;
      if (attachment.kind === "workout") workoutId = attachment.workout.activity_id;
      onClearAttachment();
    }

    const sent = messages.slice(-HISTORY_SENT_TO_API);
    const history = sent.map((m) => ({ role: m.role, text: m.text }));
    // With the context off no training data goes, attached earlier or not.
    const workoutIds = includeContext ? attachedWorkoutIds(sent, workoutId) : [];
    setMessages((m) => [...m, { role: "user", text: t, ts: Date.now(), workoutId }]);
    setInput("");
    setLoading(true);
    const ctrl = beginRequest("coach");
    let res: Awaited<ReturnType<typeof api.coach>>;
    try {
      res = await api.coach(t, history, includeContext, ctrl.signal, workoutIds, includeContext ? openProposals(messages) : []);
    } catch (e) {
      if (isAbortError(e)) return; // stopped by the user; stop() handled the UI
      res = null;
    } finally {
      endRequest(ctrl);
    }
    const ts = Date.now();
    setMessages((m) => [
      ...m,
      {
        role: "coach",
        text: res?.reply ?? FAILED_TEXT,
        ts,
        workouts: res?.workouts?.length ? res.workouts : undefined,
        planUpdated: res?.plan_updated || undefined,
        settingsUpdated: res?.settings_updated || undefined,
        suggestions: res?.suggestions?.length ? res.suggestions : undefined,
        error: !res || res.error || undefined,
      },
    ]);
    setLoading(false);
    if (res?.workouts?.length) setOpenWorkout({ ts, i: 0 });
    // The coach edited the stored plan, or saved new thresholds (which rewrote
    // the last 7 days' TSS and the load series): refetch the dashboard.
    if (res?.plan_updated || res?.settings_updated) onPlanUpdated();
  }

  function beginRequest(kind: "coach" | "summary"): AbortController {
    const ctrl = new AbortController();
    pending.current = { ctrl, kind };
    return ctrl;
  }

  // Clear the pending slot unless Stop already replaced/cleared it.
  function endRequest(ctrl: AbortController) {
    if (pending.current?.ctrl === ctrl) pending.current = null;
  }

  // Stop waiting for the in-flight answer and hand the input back to the user.
  function stop() {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    p.ctrl.abort();
    setLoading(false);
    setMessages((m) => [
      ...m,
      { role: "coach", text: p.kind === "coach" ? STOPPED_TEXT : "Stopped.", ts: Date.now() },
    ]);
    inputRef.current?.focus();
  }

  function resetChat() {
    clearChat();
    setMessages([greeting()]);
  }

  const droppedAt = attachment?.kind === "workout" ? attachment.droppedAt : undefined;
  // Like a Predicted Week day taking a plan card: dashed while it can take the
  // workout, the workout's colour once the cursor is over it.
  const dropStyle: CSSProperties = dropHint
    ? dropHint.over
      ? { border: `1px solid ${dropHint.color}`, boxShadow: `0 0 0 1px ${dropHint.color}, 0 6px 18px rgba(0,0,0,.35)`, background: `linear-gradient(${alpha(dropHint.color, 8)}, ${alpha(dropHint.color, 8)}), ${C.card}` }
      : { border: `1px dashed ${C.muted}` }
    : {};

  const contextSwitch = (
    <div
      onClick={toggleContext}
      title={
        includeContext
          ? "Your training data, plan and form are sent with the question — switch off for general questions"
          : "No training data is sent — the coach answers general questions only, and cannot change your plan"
      }
      style={{ display: "flex", alignItems: "center", gap: 7, cursor: "pointer", flex: "none", padding: "0 2px", userSelect: "none" }}
    >
      {/* Pill switch: the track carries the state colour, the knob slides. */}
      <span
        style={{
          width: 26,
          height: 15,
          borderRadius: 999,
          flex: "none",
          display: "flex",
          alignItems: "center",
          padding: 2,
          background: includeContext ? C.action : C.inner2,
          border: `1px solid ${includeContext ? C.action : C.cardBorder}`,
          transition: "background .15s, border-color .15s",
        }}
      >
        <span
          style={{
            width: 11,
            height: 11,
            borderRadius: "50%",
            background: includeContext ? "#fff" : C.muted2,
            transform: `translateX(${includeContext ? 11 : 0}px)`,
            transition: "transform .15s, background .15s",
          }}
        />
      </span>
      <span style={{ fontSize: 13, color: includeContext ? C.textChip : C.muted }}>
        Include context
      </span>
    </div>
  );

  const openAt = openWorkout ? messages.findIndex((m) => m.ts === openWorkout.ts && m.workouts?.[openWorkout.i]) : -1;
  const opened = openWorkout && openAt >= 0 ? messages[openAt].workouts![openWorkout.i] : null;
  const openedState = opened ? coachWorkoutState(messages, openAt, openWorkout!.i) : null;

  return (
    <>
    <div
      data-chat-drop
      className="chat-drop-zone"
      style={{ background: C.card, border: `1px solid ${C.cardBorder}`, borderRadius: 3, display: "flex", flexDirection: "column", height: fill ? "100%" : 440, minHeight: 0, ...dropStyle }}
    >
      <div style={{ padding: "11px 14px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `1px solid ${C.cardBorder}` }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <div style={{ width: 22, height: 22, display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
            <CoachIcon />
          </div>
          <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.25 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: C.text }}>Coach</span>
            <span style={{ fontSize: 12, color: C.muted }}>{fill ? "last 7 days saved" : "Ask about your training · last 7 days saved"}</span>
          </div>
        </div>
        {/* On a phone the switch moves up here, leaving the input row its width. */}
        {fill && <div style={{ marginLeft: "auto", marginRight: 12 }}>{contextSwitch}</div>}
        <div
          onClick={resetChat}
          title="Clear the saved conversation"
          style={{ cursor: "pointer", fontSize: 12, color: C.muted, border: `1px solid ${C.cardBorder}`, borderRadius: 4, padding: fill ? "6px 11px" : "3px 9px" }}
        >
          Clear
        </div>
      </div>

      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: "auto", overscrollBehavior: "contain", padding: fill ? 12 : 16, display: "flex", flexDirection: "column", gap: 12 }}>
        {messages.map((m, i) => (
          <div key={i} style={{ display: "flex", flexDirection: "column", gap: 3, alignItems: m.role === "user" ? "flex-end" : "flex-start" }}>
            <div
              style={{
                maxWidth: fill ? "88%" : "76%",
                background: m.role === "user" ? alpha(C.action, 20) : C.inner2,
                border: `1px solid ${m.role === "user" ? C.action : C.cardBorder}`,
                color: m.role === "user" ? C.text : m.error ? C.red : C.textSoft,
                fontWeight: m.error ? 700 : undefined,
                borderRadius: 10,
                padding: "9px 13px",
                fontSize: fill ? 14 : 13.5,
                lineHeight: 1.55,
                // Markdown supplies its own block layout for coach replies.
                whiteSpace: m.role === "user" || m.error ? "pre-wrap" : "normal",
              }}
            >
              {/* An error is backend text, not a coach reply: shown verbatim, not as markdown. */}
              {m.role === "coach" && !m.error ? (
                <div className="coach-md">
                  <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>{m.text}</ReactMarkdown>
                </div>
              ) : (
                m.text
              )}
            </div>
            {m.workouts?.map((w, k) => (
              <CoachWorkoutCard
                key={k}
                workout={w}
                state={coachWorkoutState(messages, i, k)}
                profile={profile}
                saving={saving === `${m.ts}-${k}`}
                error={saveError?.key === `${m.ts}-${k}` ? saveError.text : null}
                onOpen={() => setOpenWorkout({ ts: m.ts, i: k })}
                onSave={() => saveFromCard(m.ts, k, w)}
                fill={fill}
              />
            ))}
            {m.planUpdated && (
              <span style={{ fontSize: 12, color: C.fit, paddingLeft: 4 }}>plan updated</span>
            )}
            {m.settingsUpdated && (
              <span style={{ fontSize: 12, color: C.fit, paddingLeft: 4 }}>settings updated</span>
            )}
          </div>
        ))}
        {loading && (
          <div style={{ display: "flex", justifyContent: "flex-start" }}>
            <div
              role="status"
              aria-label="Coach is thinking"
              style={{ background: C.inner2, border: `1px solid ${C.cardBorder}`, color: C.muted2, borderRadius: 10, padding: "9px 13px", fontSize: 13.5 }}
            >
              <span className="typing-dots">
                <span />
                <span />
                <span />
              </span>
            </div>
          </div>
        )}
      </div>

      {/* One sideways-scrolling row on a phone, so the chips never eat the messages. */}
      <div className={fill ? "m-hscroll" : undefined} style={{ padding: fill ? "0 12px 8px" : "0 16px 10px", display: "flex", gap: 8, flexWrap: "wrap" }}>
        {!loading && suggestions.map((s) => (
          <div
            key={s}
            onClick={() => ask(s)}
            style={{ cursor: "pointer", fontSize: 13, color: C.textChip, background: C.inner2, border: `1px solid ${C.cardBorder}`, borderRadius: 16, padding: fill ? "8px 13px" : "5px 11px", whiteSpace: fill ? "nowrap" : undefined }}
          >
            {s}
          </div>
        ))}
      </div>

      {cmdHints.length > 0 && (
        <div style={{ margin: "0 16px 8px", background: C.inner2, border: `1px solid ${C.cardBorder}`, borderRadius: 6, overflow: "hidden" }}>
          <div style={{ padding: "5px 11px", fontSize: 12, letterSpacing: ".05em", textTransform: "uppercase", color: C.muted, borderBottom: `1px solid ${C.cardBorder}` }}>
            Commands · Tab to complete
          </div>
          {cmdHints.map((c) => (
            <div
              key={c.cmd}
              onClick={() => {
                setInput(c.cmd + " ");
                inputRef.current?.focus();
              }}
              style={{ cursor: "pointer", display: "flex", alignItems: "baseline", gap: 10, padding: "6px 11px" }}
            >
              <span style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{c.cmd}</span>
              <span style={{ fontSize: 13, color: C.muted2 }}>{c.desc}</span>
            </div>
          ))}
        </div>
      )}

      {attachment && (
        <div
          key={droppedAt ?? "attachment"}
          data-chat-attachment
          className={droppedAt ? "chat-attachment-dropped" : undefined}
          style={{
            margin: "0 16px 8px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: C.inner2,
            border: `1px solid ${C.cardBorder}`,
            borderRadius: 6,
            padding: "6px 11px",
            ["--settle-color" as string]: DISCIPLINE_COLOR[attachmentSubject(attachment).discipline] ?? C.muted,
          }}
        >
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: DISCIPLINE_COLOR[attachmentSubject(attachment).discipline] ?? C.muted, flex: "none" }} />
          <span style={{ fontSize: 13, color: C.text, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {attachmentSubject(attachment).label}
          </span>
          <span style={{ fontSize: 12, color: C.muted2, flex: "none" }}>
            {attachment.dayName} · {monthDay(attachment.date)} · {attachmentWhen(attachment)}
          </span>
          <span
            onClick={onClearAttachment}
            title="Detach"
            style={{ cursor: "pointer", marginLeft: "auto", fontSize: 13, color: C.muted, lineHeight: 1, padding: fill ? 8 : 0, margin: fill ? "-8px -8px -8px auto" : undefined }}
          >
            ✕
          </span>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, padding: fill ? "8px 10px" : "12px 16px", borderTop: `1px solid ${C.cardBorder}` }}>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              ask(input);
            } else if (e.key === "Tab" && cmdHints.length > 0) {
              e.preventDefault();
              setInput(cmdHints[0].cmd + " ");
            }
          }}
          enterKeyHint="send"
          placeholder={
            fill
              ? attachment
                ? "ask about this workout"
                : includeContext
                  ? "ask your coach, or /help"
                  : "a general question"
              : attachment
              ? "ask about the attached workout — why? too hard? make it shorter?"
              : includeContext
                ? "e.g. what should I do tomorrow? — or /help"
                : "e.g. what should I eat before a half? — general questions only"
          }
          style={{ flex: 1, minWidth: 0, background: C.bar, border: `1px solid ${C.cardBorder}`, borderRadius: 6, padding: fill ? "10px 12px" : "9px 12px", fontSize: 13.5, color: C.text, outline: "none", fontFamily: "inherit" }}
        />
        {!fill && contextSwitch}
        {loading ? (
          <div
            onClick={stop}
            title="Stop waiting for the answer"
            style={{ ...BTN, background: "transparent", border: `1px solid ${C.cardBorder}`, color: C.textChip }}
          >
            Stop
          </div>
        ) : (
          <div onClick={() => ask(input)} style={{ ...BTN, background: C.action, color: C.onAction }}>
            Send
          </div>
        )}
      </div>
    </div>
    {opened && openedState && (
      <SessionModal
        session={opened.session}
        date={opened.date}
        dayName={opened.day_name ?? ""}
        sessionIndex={indexInPlan(plan, opened)}
        status={COACH_WORKOUT_STATE_TEXT[openedState]}
        onSave={openedState === "open" ? () => saveWorkout(openWorkout!.ts, openWorkout!.i, opened) : undefined}
        onClose={() => setOpenWorkout(null)}
      />
    )}
    </>
  );
}

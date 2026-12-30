import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { api } from "../api";
import { isParticipating, localISO, type TimelineDay } from "../derive";
import { hm } from "../format";
import { useMobile } from "../mobile";
import { buildMonth, gridStart, type CalendarDay, type CalendarWeek } from "../monthCalendar";
import { alpha, C, DISCIPLINE_COLOR } from "../theme";
import type { CoachAttachment, Plan, PlanAttachment, RaceEvent, WorkoutAttachment, WorkoutRow } from "../types";
import { Card, CardHead } from "./primitives";
import { SessionModal } from "./SessionModal";
import { WorkoutModal } from "./WorkoutModal";

const DAY_MS = 86400000;
const monthOf = (d: Date, n = 0) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const monthName = (d: Date) => d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);

// One month of training, whole weeks at a time: logged workouts filled in the
// sport's colour, planned sessions outlined with dashes, and a summary closing
// each week. The dashboard already holds the last 8 weeks; an older month is
// fetched when it is opened.
export function MonthCalendar({ timeline, workouts, plan, events, weekStart, onAskCoach }: {
  timeline: TimelineDay[];
  workouts: WorkoutRow[];
  plan: Plan | null;
  events: RaceEvent[];
  weekStart: 0 | 1;
  onAskCoach: (a: CoachAttachment) => void;
}) {
  const mobile = useMobile();
  const [month, setMonth] = useState(() => monthOf(new Date()));
  const [older, setOlder] = useState<{ from: string; load: TimelineDay[]; workouts: WorkoutRow[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [detail, setDetail] = useState<WorkoutAttachment | PlanAttachment | null>(null);

  // The first stored day, for how far back the month list goes. Until it is
  // known (or when it cannot be read) the list starts at the data in hand.
  const [firstStored, setFirstStored] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .load(3650)
      .then((rows) => !cancelled && rows.length > 0 && setFirstStored(rows.map((r) => r.time.slice(0, 10)).sort()[0]))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [timeline]);

  // One day before the grid: the first week's change in fitness starts there.
  const start = gridStart(month, weekStart);
  const from = localISO(new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1));
  // A sync or an edit brings new rows: what was fetched before them is stale.
  useEffect(() => setOlder(null), [workouts, timeline]);
  const inHand = timeline.length > 0 && timeline[0].date <= from;
  const covered = inHand || (older !== null && older.from <= from);
  useEffect(() => {
    if (covered) return;
    let cancelled = false;
    setFailed(false);
    const days = Math.ceil((Date.now() - new Date(`${from}T00:00:00`).getTime()) / DAY_MS) + 2;
    if (days <= 0) return;
    Promise.all([api.load(days), api.workouts(days)])
      .then(([load, rows]) => {
        if (cancelled) return;
        const points = [...load]
          .sort((a, b) => a.time.localeCompare(b.time))
          .map((r) => ({ date: r.time.slice(0, 10), ctl: r.ctl ?? 0, atl: r.atl ?? 0, tsb: r.tsb ?? 0, hrv: null, rhr: null }));
        setOlder({ from, load: points, workouts: rows });
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [covered, from]);

  const source = !inHand && older ? older : null;
  const weeks = useMemo(
    () => buildMonth(month, weekStart, source?.load ?? timeline, source?.workouts ?? workouts, plan, events),
    [month, weekStart, source, timeline, workouts, plan, events],
  );

  const thisMonth = monthOf(new Date());
  const isThisMonth = month.getTime() === thisMonth.getTime();
  // From the first stored day's month to the last plan day's or event's.
  const today = localISO(new Date());
  const first = [firstStored ?? timeline[0]?.date ?? today, today].sort()[0];
  const lastKnown = [...(plan?.days ?? []).map((d) => d.date), ...events.map((e) => e.race_date), today].sort().pop()!;
  const months: Date[] = [];
  for (let m = monthOf(new Date(`${first}T12:00:00`)); localISO(m) <= lastKnown; m = monthOf(m, 1)) months.push(m);
  // An event edited away can leave the open month outside the list.
  if (!months.some((m) => m.getTime() === month.getTime())) months.push(month);
  months.sort((a, b) => a.getTime() - b.getTime());
  const canBack = month > months[0];
  const canForward = month < months[months.length - 1];
  const years = [...new Set(months.map((m) => m.getFullYear()))].reverse();

  const columns = mobile ? "repeat(7, minmax(0, 1fr))" : "repeat(7, minmax(0, 1fr)) minmax(136px, 1.2fr)";
  const sep = `1px solid ${C.cardBorder}`;
  const nav = (label: string, aria: string, to: Date, on: boolean) => (
    <button type="button" className="head-button" aria-label={aria} disabled={!on} onClick={() => setMonth(to)} style={{ minHeight: mobile ? 40 : 34, padding: "0 12px", fontSize: 13, opacity: on ? 1 : 0.4 }}>
      {label}
    </button>
  );
  const status = failed ? "Couldn't load this month. Is the backend running?" : !covered ? "Loading this month" : "";

  return (
    <Card>
      <CardHead
        title={
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <select
              className="cal-month"
              aria-label="Month"
              value={localISO(month)}
              onChange={(e) => setMonth(new Date(`${e.target.value}T00:00:00`))}
              style={{ minHeight: mobile ? 40 : 34, maxWidth: "100%", padding: "0 6px", fontSize: 16, fontWeight: 600, color: C.textSoft, background: C.card, border: `1px solid ${C.cardBorder}`, borderRadius: 4, cursor: "pointer" }}
            >
              {years.map((y) => (
                <optgroup key={y} label={String(y)}>
                  {months.filter((m) => m.getFullYear() === y).reverse().map((m) => (
                    <option key={localISO(m)} value={localISO(m)}>{monthName(m)}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <span aria-live="polite" style={{ color: C.muted, fontSize: 13, fontWeight: 400 }}>{status}</span>
          </span>
        }
        right={
          <span style={{ display: "flex", gap: 6 }}>
            {nav("Previous", "Previous month", monthOf(month, -1), canBack)}
            {nav("Today", "This month", thisMonth, !isThisMonth)}
            {nav("Next", "Next month", monthOf(month, 1), canForward)}
          </span>
        }
      />
      <div style={{ marginTop: 10, opacity: covered || failed ? 1 : 0.5 }}>
        <div style={{ display: "grid", gridTemplateColumns: columns }}>
          {weeks[0].days.map((d, i) => (
            <div key={d.date} style={{ padding: mobile ? "4px 0" : "4px 8px", textAlign: mobile ? "center" : "left", fontSize: 13, fontWeight: 600, color: C.textSoft, borderLeft: i && !mobile ? sep : undefined }}>
              {d.dayName.slice(0, 3)}
            </div>
          ))}
          {!mobile && <div style={{ padding: "4px 10px", fontSize: 13, fontWeight: 600, color: C.textSoft, borderLeft: sep }}>Week</div>}
        </div>
        {weeks.map((w) => (
          <div key={w.start} style={{ display: "grid", gridTemplateColumns: columns, borderTop: sep }}>
            {w.days.map((d, i) => (
              <DayCell key={d.date} day={d} first={i === 0} onOpen={setDetail} />
            ))}
            <WeekSummary week={w} />
          </div>
        ))}
      </div>
      {detail?.kind === "workout" && (
        <WorkoutModal workout={detail.workout} date={detail.date} dayName={detail.dayName} onAskCoach={() => onAskCoach(detail)} onClose={() => setDetail(null)} />
      )}
      {detail?.kind === "plan" && (
        <SessionModal session={detail.session} date={detail.date} dayName={detail.dayName} sessionIndex={detail.sessionIndex} onAskCoach={() => onAskCoach(detail)} onClose={() => setDetail(null)} />
      )}
    </Card>
  );
}

function DayCell({ day: d, first, onOpen }: { day: CalendarDay; first: boolean; onOpen: (a: WorkoutAttachment | PlanAttachment) => void }) {
  const mobile = useMobile();
  return (
    <div
      style={{
        minWidth: 0,
        minHeight: mobile ? 58 : 92,
        padding: mobile ? "4px 2px 5px" : "6px 6px 8px",
        display: "flex",
        flexDirection: "column",
        gap: mobile ? 3 : 5,
        borderLeft: first ? undefined : `1px solid ${C.cardBorder}`,
        background: d.isToday ? alpha(C.action, 12) : undefined,
      }}
    >
      <span style={{ fontSize: 12.5, textAlign: mobile ? "center" : "left", padding: mobile ? 0 : "0 2px", fontWeight: d.isToday ? 700 : 400, color: d.isToday ? C.text : d.inMonth ? C.muted2 : C.muted, opacity: d.inMonth ? 1 : 0.7 }}>
        {d.isToday && !mobile ? `Today, ${d.day}` : dayLabel(d)}
      </span>
      {d.events.map((e) => (
        <div key={e.event_id} title={`${e.name}, ${e.type}`} style={{ ...cardBox(mobile), border: `1px solid ${isParticipating(e) ? C.yellow : C.cardBorder}`, background: isParticipating(e) ? alpha(C.yellow, 16) : undefined }}>
          <span style={{ fontSize: mobile ? 11 : 13, fontWeight: 700, lineHeight: 1.25, color: C.text, overflowWrap: "anywhere" }}>{e.name || "Event"}</span>
          {!mobile && <span style={{ fontSize: 12, color: C.muted2 }}>{isParticipating(e) ? e.type : "not racing"}</span>}
        </div>
      ))}
      {d.workouts.map((w) => (
        <Entry
          key={w.activity_id + w.discipline}
          discipline={w.discipline}
          title={w.title || w.discipline}
          min={(w.duration_sec || 0) / 60}
          tss={w.tss}
          planned={false}
          onClick={() => onOpen({ kind: "workout", workout: w, date: d.date, dayName: d.dayName })}
        />
      ))}
      {d.planned.map(({ session: s, index }) => (
        <Entry
          key={`p${index}`}
          discipline={s.discipline}
          title={s.title || `${s.discipline} ${s.type ?? ""}`}
          min={s.duration_min || 0}
          tss={s.estimated_tss}
          planned
          onClick={() => onOpen({ kind: "plan", session: s, date: d.date, dayName: d.dayName, sessionIndex: index })}
        />
      ))}
    </div>
  );
}

// The month is named on the 1st.
function dayLabel(d: CalendarDay): string {
  if (d.day !== 1) return String(d.day);
  return new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

const cardBox = (mobile: boolean): CSSProperties => ({ minWidth: 0, borderRadius: 4, padding: mobile ? "3px 2px" : "5px 6px", display: "flex", flexDirection: "column", gap: 1, textAlign: mobile ? "center" : "left" });

// A workout or a planned session, a little taller the longer it is. On a phone
// there is room for the minutes only; a tap opens the rest.
function Entry({ discipline, title, min, tss, planned, onClick }: { discipline: string; title: string; min: number; tss?: number; planned: boolean; onClick: () => void }) {
  const mobile = useMobile();
  const color = DISCIPLINE_COLOR[discipline] ?? C.muted;
  const facts = `${Math.round(min)} min, ${tss != null ? Math.round(tss) : "—"} TSS`;
  return (
    <button
      type="button"
      className="cal-entry"
      onClick={onClick}
      title={mobile ? undefined : `${title}, ${facts}${planned ? ", planned" : ""}`}
      aria-label={`${title}, ${discipline}, ${facts}${planned ? ", planned" : ""}`}
      style={{
        ...cardBox(mobile),
        width: "100%",
        cursor: "pointer",
        justifyContent: mobile ? "center" : "flex-start",
        minHeight: mobile ? 30 : Math.min(96, 42 + min * 0.35),
        border: `1px ${planned ? "dashed" : "solid"} ${planned ? color : "transparent"}`,
        background: planned ? "transparent" : alpha(color, 20),
        color: C.text,
      }}
    >
      {!mobile && <span style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.25, overflowWrap: "break-word" }}>{title}</span>}
      <span style={{ fontSize: 12, fontWeight: 600, color }}>{mobile ? `${Math.round(min)}m` : facts}</span>
    </button>
  );
}

// The week's totals, the fitness it ends on and the change from the week before
// (green up, red down). The last column on a desktop, a
// row under the week on a phone.
function WeekSummary({ week: w }: { week: CalendarWeek }) {
  const mobile = useMobile();
  const empty = w.tss === 0 && w.sec === 0;
  const done = w.days.some((d) => d.workouts.length > 0);
  const note = w.hasPlanned ? (done ? "part planned" : "planned") : "";
  const facts = [`${hm(w.sec)} h`, w.meters > 0 ? `${(w.meters / 1000).toFixed(1)} km` : "", note].filter(Boolean).join(", ");
  const future = w.fitness === null && w.days[0].date > localISO(new Date());
  return (
    <div
      style={{
        minWidth: 0,
        gridColumn: mobile ? "1 / -1" : undefined,
        padding: "6px 10px 8px",
        display: "flex",
        flexDirection: mobile ? "row" : "column",
        alignItems: mobile ? "center" : "stretch",
        justifyContent: mobile ? "space-between" : "flex-start",
        gap: mobile ? 12 : 5,
        borderLeft: mobile ? undefined : `1px solid ${C.cardBorder}`,
        borderTop: mobile ? `1px solid ${C.cardBorder}` : undefined,
        background: C.inner,
      }}
    >
      {!(empty && future) && (
        <div style={{ minWidth: 0, flex: mobile ? 1 : undefined }}>
          <div style={{ lineHeight: 1.2 }}>
            <span style={{ fontSize: mobile ? 18 : 21, fontWeight: 700, color: C.text }}>{Math.round(w.tss)}</span>
            <span style={{ fontSize: 12.5, color: C.muted2 }}> TSS</span>
          </div>
          {w.bySport.length > 0 && (
            <div style={{ display: "flex", gap: 2, height: 5, margin: "4px 0" }}>
              {w.bySport.map((s) => (
                <span key={s.discipline} title={`${s.discipline} ${Math.round(s.tss)} TSS`} style={{ flex: `${s.tss} 0 3px`, borderRadius: 2, background: DISCIPLINE_COLOR[s.discipline] }} />
              ))}
            </div>
          )}
          <div style={{ fontSize: 12.5, color: C.muted2, lineHeight: 1.35 }}>{facts}</div>
        </div>
      )}
      {w.fitness && <WeekFitness fitness={w.fitness} />}
    </div>
  );
}

function WeekFitness({ fitness: f }: { fitness: NonNullable<CalendarWeek["fitness"]> }) {
  const mobile = useMobile();
  const day = new Date(`${f.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  const label = `Fitness (CTL) on ${day}${f.at === "planned" ? ", projected from the plan" : ""}`;
  const note = f.at === "planned" ? "projected" : f.at === "now" ? "today" : "";
  return (
    <div title={label} style={{ marginTop: mobile ? 0 : 4, textAlign: mobile ? "right" : "left", lineHeight: 1.2 }}>
      <div>
        <span style={{ fontSize: 12.5, color: C.muted2 }}>CTL </span>
        <span style={{ fontSize: mobile ? 24 : 30, fontWeight: 700, color: C.ctl }}>{Math.round(f.ctl)}</span>
        {note && <span style={{ fontSize: 12, color: C.muted }}> {note}</span>}
      </div>
      {f.delta !== null && (
        <div style={{ fontSize: 12.5, color: C.muted2 }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: f.delta > 0 ? C.successBright : f.delta < 0 ? C.red : C.muted }}>{signed(f.delta)}</span> vs last week
        </div>
      )}
    </div>
  );
}

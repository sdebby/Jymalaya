import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { applyTheme, C, loadTheme, type ThemeName } from "./theme";
import { useDashboardData } from "./useDashboardData";
import { isParticipating, visibleEvents } from "./derive";
import { DEFAULT_SETTINGS, loadSettings, loadWelcomeSeen, saveSettings, saveWelcomeSeen, type AppSettings } from "./settings";
import type { CoachAttachment } from "./types";
import { TopBar } from "./components/TopBar";
import { GarminErrorModal } from "./components/GarminErrorModal";
import { MfaModal } from "./components/MfaModal";
import { PlanSummaryModal } from "./components/PlanSummaryModal";
import { PlanRequestsModal } from "./components/PlanRequestsModal";
import { EventRow } from "./components/EventRow";
import { TrainingLoadAndKpis, RecoveryTrends, Disciplines, Distributions, PastWeek, PredictedWeek, LoadFocusRow, type ChatDropHint } from "./components/Sections";
import { ProgressRow } from "./components/ProgressRow";
import { FitnessAgeCard } from "./components/FitnessAgeCard";
import { MonthCalendar } from "./components/MonthCalendar";
import { TrainingDays } from "./components/TrainingDays";
import { SeasonPlan, type SeasonCreateOpts } from "./components/SeasonPlan";
import { SeasonPlanModal } from "./components/SeasonPlanModal";
import { SideMenu } from "./components/SideMenu";
import { ComingUp, TrendsPage } from "./components/TrendsPage";
import { usePage, type Page } from "./pages";
import { CoachChat } from "./components/CoachChat";
import { MobileTabBar } from "./components/MobileTabBar";
import { MobileContext, TAB_BAR_H, loadMobileTab, saveMobileTab, useIsMobile, type MobileTab } from "./mobile";

export default function App({ onLoaded }: { onLoaded: () => void }) {
  const { error, vm, workouts, events, primaryEvent, weather, status, plan, seasonPlan, syncing, mfaPending, syncPhase, syncError, garminFailure, clearGarminFailure, syncNotice, showNotice, coachSummary, clearCoachSummary, refresh, moveSession, startSync, replanning, startReplan, planRequestPrompt, answerPlanRequestPrompt } = useDashboardData();
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  // Cancel on the MFA modal hides it for this challenge only; a new challenge
  // (pending flag cleared then raised again) re-opens it.
  const [mfaDismissed, setMfaDismissed] = useState(false);
  // Planned workout attached to the coach chat via "Ask coach".
  const [coachAttachment, setCoachAttachment] = useState<CoachAttachment | null>(null);
  // A completed workout being dragged toward the chat (Past Training, today's tile).
  const [chatDropHint, setChatDropHint] = useState<ChatDropHint | null>(null);
  // A planned session is being carried to another day.
  const [dayDrag, setDayDrag] = useState(false);
  // The season plan's create modal: closed, or open on an event (or the first).
  const [seasonCreate, setSeasonCreate] = useState<SeasonCreateOpts | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [welcomeSeen, setWelcomeSeen] = useState(loadWelcomeSeen);
  useEffect(() => {
    if (!mfaPending) setMfaDismissed(false);
  }, [mfaPending]);

  // The first load is over, one way or the other: BackendGate's waiting screen
  // has been covering it and can go.
  const firstLoadDone = vm !== null || error !== null;
  useEffect(() => {
    if (firstLoadDone) onLoaded();
  }, [firstLoadDone, onLoaded]);

  // Race days are drawn only for events the athlete is racing.
  const racingEvents = useMemo(() => events.filter(isParticipating), [events]);

  // Fresh start: never synced and nothing stored. Shown once -- closing it or
  // opening Settings from it marks it seen (see loadWelcomeSeen).
  const freshStart = status !== null && !status.last_sync && workouts.length === 0;
  function dismissWelcome(openSettings: boolean) {
    saveWelcomeSeen();
    setWelcomeSeen(true);
    if (openSettings) setShowSettings(true);
  }

  function updateSettings(s: AppSettings) {
    setSettings(s);
    saveSettings(s);
  }

  // After a full data reset: localStorage is already cleared by the modal, so
  // just drop in-memory settings back to defaults and re-fetch the (now empty)
  // dashboard. A page reload also resets the coach chat to its greeting.
  function handleDataDeleted() {
    setSettings(DEFAULT_SETTINGS);
    window.location.reload();
  }

  const [theme, setTheme] = useState<ThemeName>(loadTheme);
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  }

  const page = usePage();
  // The day the timeline points at, for the page title; null is today.
  const [day, setDay] = useState<{ date: string; offset: number; to?: string } | null>(null);
  useEffect(() => setDay(null), [page]);
  const [title, subtitle] = pageTitle(page, day);

  const mobile = useIsMobile();
  const [tab, setTabState] = useState<MobileTab>(loadMobileTab);
  // Each tab keeps its own scroll position, as separate screens do.
  const tabScroll = useRef<Partial<Record<MobileTab, number>>>({});
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const pendingScroll = useRef<number | null>(null);
  const setTab = useCallback((next: MobileTab) => {
    if (next === tabRef.current) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    tabScroll.current[tabRef.current] = window.scrollY;
    pendingScroll.current = tabScroll.current[next] ?? 0;
    setTabState(next);
    saveMobileTab(next);
  }, []);
  useLayoutEffect(() => {
    if (pendingScroll.current == null) return;
    window.scrollTo(0, pendingScroll.current);
    pendingScroll.current = null;
  }, [tab]);
  // The chat is a tab of its own on a phone and sits on Next week on a desktop:
  // Ask coach goes there with the workout. From another desktop page the workout
  // is attached once the page has changed, since the chat scrolls to itself.
  const pendingAsk = useRef<CoachAttachment | null>(null);
  const askCoach = useCallback(
    (a: CoachAttachment) => {
      if (!mobile && page !== "week") {
        pendingAsk.current = a;
        window.location.hash = "week";
        return;
      }
      setCoachAttachment(a);
      if (mobile) setTab("coach");
    },
    [mobile, page, setTab],
  );
  useEffect(() => {
    if (page !== "week" || !pendingAsk.current) return;
    setCoachAttachment(pendingAsk.current);
    pendingAsk.current = null;
  }, [page]);

  if (!firstLoadDone) return null;

  const notices: ReactNode = (
    <>
      {error && (
        <div style={{ padding: "10px 16px", background: C.dangerBg, color: C.red, fontSize: 13, borderBottom: `1px solid ${C.border}` }}>
          Couldn't reach the API ({error}). Check that the backend is running and that InfluxDB is up.
        </div>
      )}
      {syncError && (
        <div style={{ padding: "10px 16px", background: C.dangerBg, color: C.red, fontSize: 13, borderBottom: `1px solid ${C.border}` }}>
          {syncError}
        </div>
      )}
      {syncNotice && (
        <div style={{ padding: "10px 16px", background: C.okBg, color: C.fit, fontSize: 13, borderBottom: `1px solid ${C.border}` }}>
          {syncNotice}
        </div>
      )}
      {freshStart && !welcomeSeen && (
        <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "8px 16px", background: C.infoBg, color: C.action, fontSize: 13, borderBottom: `1px solid ${C.border}` }}>
          <div style={{ flex: 1 }}>Welcome. To get the most accurate analytics, please update your data in Settings.</div>
          <button
            onClick={() => dismissWelcome(true)}
            style={{ cursor: "pointer", fontSize: 13, fontWeight: 600, color: C.onAction, background: C.action, border: "none", borderRadius: 4, padding: "6px 12px", whiteSpace: "nowrap" }}
          >
            Open settings
          </button>
          <button
            onClick={() => dismissWelcome(false)}
            title="Close"
            aria-label="Close"
            style={{ cursor: "pointer", fontSize: 15, lineHeight: 1, color: C.muted, background: "none", border: "none", padding: "0 4px" }}
          >
            ×
          </button>
        </div>
      )}
    </>
  );

  const modals: ReactNode = (
    <>
      {mfaPending && !mfaDismissed && <MfaModal onDismiss={() => setMfaDismissed(true)} />}
      {garminFailure && (
        <GarminErrorModal
          failure={garminFailure}
          onClose={clearGarminFailure}
          onRetry={() => {
            clearGarminFailure();
            void startSync();
          }}
        />
      )}
      {coachSummary && vm && (
        <PlanSummaryModal plan={coachSummary} workouts={workouts} seasonPlan={seasonPlan} primaryEvent={primaryEvent} tsb={vm.current.tsb} onClose={clearCoachSummary} />
      )}
      {seasonCreate && (
        <SeasonPlanModal
          events={racingEvents}
          initialEventId={seasonCreate.eventId}
          initialMode={seasonCreate.mode}
          convert={seasonCreate.convert}
          weekStart={settings.weekStart}
          onClose={() => setSeasonCreate(null)}
          onCreated={refresh}
        />
      )}
      {planRequestPrompt && (
        <PlanRequestsModal requests={planRequestPrompt.requests} onAnswer={answerPlanRequestPrompt} />
      )}
    </>
  );

  const topBar = (
    <TopBar status={status} syncing={syncing} syncPhase={syncPhase} onSync={startSync} replanning={replanning} onReplan={startReplan} settings={settings} onSettingsChange={updateSettings} onDataDeleted={handleDataDeleted} onRecalculated={refresh} onInstructionsSaved={(note) => { refresh(); if (note) showNotice(note); }} showSettings={showSettings} onShowSettings={setShowSettings} title={title} subtitle={subtitle} theme={theme} onToggleTheme={toggleTheme} />
  );
  // Only the events row hides long-finished events; the grid and the predicted
  // week still need them for race days. It also keeps the calendar-only ones,
  // which the grid and the week must not draw as races.
  const eventRow = (
    <EventRow primary={primaryEvent} weather={weather} events={visibleEvents(events)} onChanged={refresh} onPlan={(eventId) => setSeasonCreate({ eventId })} seasonPlan={seasonPlan} />
  );

  // The panels, built once and placed by either layout. Empty only when the
  // first load failed; the banner says why. A refresh (plan edit, event edit,
  // recalculation) swaps the new data into the mounted panels, so the page does
  // not jump and the chat keeps its scroll.
  const p = vm && {
    season: <SeasonPlan plan={seasonPlan} events={racingEvents} onCreate={(opts) => setSeasonCreate(opts ?? {})} onChanged={refresh} onAskCoach={askCoach} />,
    load: <TrainingLoadAndKpis vm={vm} plan={plan} />,
    recovery: <RecoveryTrends vm={vm} />,
    days: <TrainingDays workouts={workouts} events={racingEvents} weekStart={settings.weekStart} />,
    month: <MonthCalendar timeline={vm.timeline} workouts={workouts} plan={plan} events={events} weekStart={settings.weekStart} onAskCoach={askCoach} />,
    disciplines: <Disciplines workouts={workouts} />,
    distributions: <Distributions vm={vm} />,
    focus: <LoadFocusRow vm={vm} />,
    progress: (
      <>
        <ProgressRow workouts={workouts} />
        <FitnessAgeCard workouts={workouts} />
      </>
    ),
    past: <PastWeek workouts={workouts} onAskCoach={askCoach} onChatDropHint={setChatDropHint} />,
    predicted: (
      <PredictedWeek
        plan={plan}
        settings={settings}
        workouts={workouts}
        events={racingEvents}
        onAskCoach={askCoach}
        onChatDropHint={setChatDropHint}
        onDayDrag={setDayDrag}
        locked={syncing || replanning}
        onMoveSession={async (from, index, to) => {
          await moveSession(from, index, to);
          // Its (date, session_index) reference now names another session.
          setCoachAttachment((a) => (a?.kind === "plan" && (a.date === from || a.date === to) ? null : a));
        }}
      />
    ),
    chat: (
      <CoachChat
        workouts={workouts}
        plan={plan}
        tsb={vm.current.tsb}
        attachment={coachAttachment}
        dropHint={chatDropHint}
        onClearAttachment={() => setCoachAttachment(null)}
        onPlanUpdated={refresh}
        fill={mobile}
        visible={mobile ? tab === "coach" : page === "week"}
      />
    ),
  };

  if (mobile) {
    return (
      <MobileContext.Provider value>
        <MobileShell
          tab={tab}
          onTab={setTab}
          header={
            <>
              {topBar}
              {notices}
            </>
          }
          modals={modals}
          today={
            <>
              {eventRow}
              {p && (
                <div style={MOBILE_STACK}>
                  {p.predicted}
                  {p.past}
                </div>
              )}
            </>
          }
          load={p && (
            <div style={MOBILE_STACK}>
              {p.season}
              {p.load}
              {p.recovery}
              {p.month}
              {p.days}
            </div>
          )}
          trends={p && (
            <div style={MOBILE_STACK}>
              {p.disciplines}
              {p.distributions}
              {p.focus}
              {p.progress}
            </div>
          )}
          coach={p && p.chat}
        />
      </MobileContext.Provider>
    );
  }

  // Desktop: the side menu and one page of panels. The coach shows on Next week
  // only, but stays mounted, hidden, on the others, so its conversation and an
  // answer in flight survive a page change.
  // While a completed workout is carried, everything but the chat is grayed out
  // (index.css): the chat is the only place that takes it. A planned session
  // does the same for the next-7-days panel, which dims its own refused days.
  return (
    <div className={chatDropHint ? "desk desk-chat-only" : dayDrag ? "desk desk-days-only" : "desk"} style={{ minHeight: "100vh", display: "flex", alignItems: "stretch", background: C.pageBg, color: C.text, fontSize: 16, lineHeight: 1.45 }}>
      <SideMenu page={page} primary={primaryEvent} weather={weather} events={events} onSettings={() => setShowSettings(true)} />
      <main style={{ flex: 1, minWidth: 0, maxWidth: 1760, padding: "24px 32px 36px", display: "flex", flexDirection: "column", gap: 28 }}>
        {topBar}
        <div className="desk-notices" style={{ display: "contents" }}>{notices}</div>
        {modals}
        {vm && p && (
          <>
            <div key={page} className="desk-page" style={{ display: "flex", flexDirection: "column", gap: page === "trends" ? 28 : 12 }}>
              {page === "trends" && <TrendsPage vm={vm} workouts={workouts} plan={plan} events={racingEvents} onDay={setDay} />}
              {page === "trends" && <ComingUp plan={plan} onAskCoach={askCoach} />}
              {page === "week" && (
                <>
                  {p.past}
                  <div className="desk-days">{p.predicted}</div>
                </>
              )}
              {page === "progress" && (
                <>
                  {p.disciplines}
                  {p.distributions}
                  {p.progress}
                </>
              )}
              {page === "calendar" && (
                <>
                  {eventRow}
                  {p.season}
                  {p.month}
                  {p.days}
                </>
              )}
            </div>
            <div className="desk-chat" style={{ display: page === "week" ? "block" : "none" }}>{p.chat}</div>
          </>
        )}
        {!p && page === "calendar" && eventRow}
      </main>
    </div>
  );
}

// The page title: the day the timeline points at on Trends (or the days marked
// on it), else the page.
function pageTitle(page: Page, day: { date: string; offset: number; to?: string } | null): [string, string] {
  if (page === "week") return ["Next week", "What you did in the last 7 days, and what is planned for the next 7"];
  if (page === "progress") return ["Progress", "Volume, intensity and progress in each sport"];
  if (page === "calendar") return ["Calendar", "Your events, the season plan and your training month by month"];
  const d = day ? new Date(`${day.date}T12:00:00`) : new Date();
  if (day?.to) {
    const to = new Date(`${day.to}T12:00:00`);
    const label = (x: Date) => x.toLocaleDateString(undefined, { day: "numeric", month: "long" });
    return [`${label(d)} to ${label(to)}`, `Averages over ${Math.round((to.getTime() - d.getTime()) / 86400000) + 1} days`];
  }
  const off = day?.offset ?? 0;
  const rel = off === 0 ? "Today" : off === 1 ? "Tomorrow, planned" : off > 1 ? `In ${off} days, planned` : off === -1 ? "Yesterday" : `${-off} days ago`;
  return [d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }), rel];
}

const MOBILE_STACK = { padding: 10, display: "flex", flexDirection: "column", gap: 10 } as const;

// The phone layout: a sticky top bar (with the notice strips, so the chat tab
// can size itself under them), one tab's panels in a single column, and the
// tab bar fixed at the bottom. Every tab stays mounted, hidden, so the chat
// keeps its conversation and an in-flight answer while another tab is open.
function MobileShell({
  tab,
  onTab,
  header,
  modals,
  today,
  load,
  trends,
  coach,
}: {
  tab: MobileTab;
  onTab: (t: MobileTab) => void;
  header: ReactNode;
  modals: ReactNode;
  today: ReactNode;
  load: ReactNode;
  trends: ReactNode;
  coach: ReactNode;
}) {
  const headRef = useRef<HTMLDivElement | null>(null);
  const [headH, setHeadH] = useState(0);
  useLayoutEffect(() => {
    const el = headRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeadH(el.offsetHeight));
    ro.observe(el);
    setHeadH(el.offsetHeight);
    return () => ro.disconnect();
  }, []);
  // The on-screen keyboard is up while a text field has focus: the tab bar
  // steps aside so the chat input sits right on the keyboard.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const isField = (t: EventTarget | null) =>
      t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !["checkbox", "radio", "range", "button", "submit"].includes(t.type)) || (t instanceof HTMLElement && t.isContentEditable);
    const onIn = (e: FocusEvent) => setTyping(isField(e.target));
    const onOut = () => setTyping(false);
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => {
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, []);
  const bar = typing ? "0px" : `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))`;
  const pane = (key: MobileTab, children: ReactNode) => (
    <div style={{ display: tab === key ? "block" : "none" }}>{children}</div>
  );
  return (
    <div style={{ minHeight: "100dvh", background: C.pageBg, color: C.text, paddingBottom: bar }}>
      {/* Above the tab bar (40): Settings opens from inside this stacking context. */}
      <div ref={headRef} style={{ position: "sticky", top: 0, zIndex: 45 }}>
        {header}
      </div>
      {modals}
      {pane("today", today)}
      {pane("load", load)}
      {pane("trends", trends)}
      <div style={{ display: tab === "coach" ? "flex" : "none", flexDirection: "column", height: `calc(100dvh - ${headH}px - ${bar})`, padding: 8 }}>
        {coach}
      </div>
      {!typing && <MobileTabBar tab={tab} onTab={onTab} />}
    </div>
  );
}

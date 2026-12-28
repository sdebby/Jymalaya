import { useState } from "react";
import { C } from "../theme";
import type { RaceEvent, SyncStatus } from "../types";
import { useMobile } from "../mobile";
import { daysTo } from "./EventRow";
import { MenuIcon } from "./MenuIcon";

// Human wording for the backend's live sync_phase keys. Unknown/future keys
// fall back to plain "Syncing…".
const PHASE_LABELS: Record<string, string> = {
  garmin: "Getting data from Garmin…",
  parsing: "Parsing activities…",
  metrics: "Computing training load…",
  coach: "Consulting AI coach…",
};

// "19:19" for a sync today, with the date otherwise.
function lastSync(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
}

// The page's title with the sync controls beside it (under it on a phone). The
// pages and Settings are in the side menu, or in MobileBar and the tab bar.
export function TopBar({
  status,
  syncing,
  syncPhase,
  onSync,
  replanning,
  onReplan,
  title,
  subtitle,
}: {
  status: SyncStatus | null;
  syncing: boolean;
  syncPhase: string | null;
  onSync: () => void;
  replanning: boolean;
  onReplan: () => void;
  title: string;
  subtitle: string;
}) {
  const mobile = useMobile();
  const last = status?.last_sync ? lastSync(status.last_sync) : "never";
  const busy = syncing || replanning;
  // On a phone the two buttons share what the sync time leaves of the row, or
  // take the next row together.
  const btn = mobile ? { flex: "1 0 auto", padding: "0 6px", fontSize: 14 } : undefined;
  return (
    <header style={{ display: "flex", flexWrap: "wrap", gap: "12px 24px", alignItems: "center", justifyContent: "space-between" }}>
      <div style={mobile ? { flexBasis: "100%" } : undefined}>
        <h1 style={{ margin: 0, fontSize: mobile ? 24 : 28, lineHeight: 1.3, fontWeight: 700, letterSpacing: "-.01em" }}>{title}</h1>
        <div style={{ color: C.muted2, fontSize: mobile ? 15 : undefined }}>{subtitle}</div>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: mobile ? 8 : 10, alignItems: "center", flex: mobile ? "1 1 100%" : undefined }}>
        <span style={{ fontSize: mobile ? 13 : 14, color: C.muted2, whiteSpace: "nowrap" }}>Synced {last}</span>
        <div style={{ display: "flex", gap: mobile ? 8 : 10, flex: mobile ? "1 0 auto" : undefined }}>
          <button type="button" className="head-button" onClick={onReplan} disabled={busy} title="Ask the AI coach for a fresh 7-day plan from current data (no Garmin sync)" style={{ ...btn, opacity: busy && !replanning ? 0.5 : 1 }}>
            {replanning && <Spinner />}
            {replanning ? "Re-planning…" : "Re-sync plan"}
          </button>
          <button type="button" className="head-button primary" onClick={onSync} disabled={busy} style={{ ...btn, opacity: syncing ? 0.85 : replanning ? 0.5 : 1 }}>
            {syncing && <Spinner />}
            {syncing ? (syncPhase && PHASE_LABELS[syncPhase]) || "Syncing…" : "Sync Garmin"}
          </button>
        </div>
      </div>
    </header>
  );
}

// The phone's strip at the top: the head of the desktop side menu, with its
// countdown to the primary event (which opens the Calendar tab) and Settings.
export function MobileBar({ primary, onCalendar, onSettings }: { primary: RaceEvent | null; onCalendar: () => void; onSettings: () => void }) {
  const days = primary ? daysTo(primary.race_date) : null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "calc(6px + env(safe-area-inset-top)) 8px 6px 16px", background: C.bar, borderBottom: `1px solid ${C.border}` }}>
      <Logo />
      <span style={{ fontSize: 18, fontWeight: 800 }}>Jymalaya</span>
      <button
        type="button"
        onClick={onCalendar}
        style={{ flex: 1, minWidth: 0, minHeight: 44, padding: 0, border: 0, background: "none", textAlign: "right", fontSize: 14, color: C.muted2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", cursor: "pointer" }}
      >
        {primary && days != null && days >= 0 ? (
          <>
            {days > 0 && <strong style={{ fontSize: 18, color: C.text }}>{days}</strong>}
            {days > 0 ? ` day${days === 1 ? "" : "s"} to ${primary.name}` : `Race day: ${primary.name}`}
          </>
        ) : (
          <span style={{ color: C.action }}>Add your next event</span>
        )}
      </button>
      <button type="button" onClick={onSettings} className="side-link" title="Settings" aria-label="Settings" style={{ flex: "none", width: 44, padding: 0, justifyContent: "center" }}>
        <MenuIcon name="settings" />
      </button>
    </div>
  );
}

// The athlete's Garmin Connect profile picture (cached by the sync, served by
// the backend); the original gradient square remains the fallback until the
// first sync has cached an image (or when the backend is down).
export function Logo() {
  const [failed, setFailed] = useState(false);
  const size = { width: 30, height: 30, borderRadius: 7 } as const;
  if (failed) {
    return <div style={{ ...size, background: `linear-gradient(135deg, ${C.form}, ${C.fit})` }} />;
  }
  return (
    <img
      src="/api/athlete/avatar"
      alt=""
      onError={() => setFailed(true)}
      style={{ ...size, objectFit: "cover", display: "block" }}
    />
  );
}

// Self-contained spinning ring (SVG SMIL) — no global CSS keyframes needed.
// Exported so every in-flight button shows the same indicator.
export function Spinner() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" style={{ display: "block" }}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity={0.3} strokeWidth={3} />
      <path d="M12 3 a9 9 0 0 1 9 9" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round">
        <animateTransform
          attributeName="transform"
          type="rotate"
          from="0 12 12"
          to="360 12 12"
          dur="0.7s"
          repeatCount="indefinite"
        />
      </path>
    </svg>
  );
}

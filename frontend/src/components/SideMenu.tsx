import { useState } from "react";
import { C } from "../theme";
import { isParticipating, isPastEvent } from "../derive";
import { PAGES, type Page } from "../pages";
import { loadMenuCollapsed, saveMenuCollapsed } from "../settings";
import type { RaceEvent, Weather } from "../types";
import { daysTo } from "./EventRow";
import { MenuIcon } from "./MenuIcon";
import { Logo } from "./TopBar";

const longDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long" });

// The desktop page's left rail: the pages, then the countdown to the primary
// event and the other races ahead, with Settings at the foot. The events are
// edited on the Calendar page. The arrow by the logo minimizes it to a slim rail
// of icons for the pages and Settings; the events show only when it is open.
export function SideMenu({ page, primary, weather, events, onSettings }: { page: Page; primary: RaceEvent | null; weather: Weather | null; events: RaceEvent[]; onSettings: () => void }) {
  const [slim, setSlim] = useState(loadMenuCollapsed);
  const toggle = () => {
    saveMenuCollapsed(!slim);
    setSlim(!slim);
  };
  const toggleLabel = slim ? "Expand the menu" : "Minimize the menu";
  const slimLink = slim ? { padding: 0, justifyContent: "center" } : undefined;
  // The name an icon stands for, on hover and to a screen reader.
  const named = (label: string) => (slim ? { title: label, "aria-label": label } : {});
  const days = primary ? daysTo(primary.race_date) : null;
  const others = events
    .filter((e) => e.event_id !== primary?.event_id && e.race_date && !isPastEvent(e) && isParticipating(e))
    .sort((a, b) => a.race_date.localeCompare(b.race_date))
    .slice(0, 3);
  const temp = weather?.temp_c != null ? `${Math.round(weather.temp_c)}°${weather.source === "forecast" ? " forecast" : " usually"}` : null;
  return (
    <aside style={{ width: slim ? 64 : 216, flex: "none", background: C.bar, borderRight: `1px solid ${C.border}`, padding: slim ? "24px 8px" : "24px 14px", display: "flex", flexDirection: "column", gap: 22, position: "sticky", top: 0, height: "100vh", overflowY: "auto" }}>
      <div style={{ padding: slim ? 0 : "0 0 0 14px", display: "flex", flexDirection: slim ? "column" : "row", alignItems: "center", gap: 10 }}>
        <Logo />
        {!slim && <span style={{ fontSize: 20, fontWeight: 800 }}>Jymalaya</span>}
        <button type="button" onClick={toggle} className="menu-toggle" aria-expanded={!slim} aria-label={toggleLabel} title={toggleLabel} style={{ marginLeft: slim ? 0 : "auto" }}>
          {slim ? "\u00bb" : "\u00ab"}
        </button>
      </div>
      <nav aria-label="Pages" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {PAGES.map((p) => (
          <a key={p.key} href={`#${p.key}`} aria-current={p.key === page ? "page" : undefined} className="side-link" style={slimLink} {...named(p.label)}>
            {slim ? <MenuIcon name={p.key} /> : p.label}
          </a>
        ))}
      </nav>
      {!slim && (
        <div style={{ padding: "18px 14px 0", borderTop: `1px solid ${C.border}`, fontSize: 14, color: C.muted2, lineHeight: 1.45 }}>
          {primary && days != null ? (
            <a href="#calendar" title="Events on the Calendar page" style={{ color: "inherit", textDecoration: "none", display: "block" }}>
              <div style={{ fontSize: days > 0 ? 52 : 28, lineHeight: 1, fontWeight: 700, color: C.text }}>{days > 0 ? days : days === 0 ? "Race day" : "Finished"}</div>
              <div style={{ fontSize: 16, fontWeight: 600, margin: "4px 0 2px", color: C.text }}>
                {days > 0 ? `day${days === 1 ? "" : "s"} to ` : ""}
                {primary.name}
              </div>
              <div>{[primary.location_name, longDate(primary.race_date)].filter(Boolean).join(", ")}</div>
              <div>{[primary.type, temp].filter(Boolean).join(", ")}</div>
            </a>
          ) : (
            <a href="#calendar" style={{ color: C.action }}>
              Add your next event
            </a>
          )}
          {others.map((e) => {
            const d = daysTo(e.race_date) ?? 0;
            return (
              <div key={e.event_id} style={{ marginTop: 14 }}>
                <strong style={{ color: C.text }}>{e.name || "Untitled"}</strong>
                <br />
                {longDate(e.race_date)}, {d < 14 ? `${d} day${d === 1 ? "" : "s"}` : `${Math.round(d / 7)} weeks`}
              </div>
            );
          })}
        </div>
      )}
      {/* At the foot of the rail; on a short window it follows the events. */}
      <button type="button" onClick={onSettings} className="side-link" style={{ ...slimLink, marginTop: "auto", flex: "none" }} {...named("Settings")}>
        {slim ? <MenuIcon name="settings" /> : "Settings"}
      </button>
    </aside>
  );
}

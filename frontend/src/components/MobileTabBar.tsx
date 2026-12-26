import { C } from "../theme";
import { MOBILE_TABS, TAB_BAR_H, type MobileTab } from "../mobile";

// The phone layout's bottom navigation: four text tabs (no icons, per the style
// rules), the active one in the primary blue with a bar above it. Fixed to the
// bottom edge and padded by the device's safe-area inset (the home indicator).
export function MobileTabBar({ tab, onTab }: { tab: MobileTab; onTab: (t: MobileTab) => void }) {
  return (
    <nav
      aria-label="Dashboard sections"
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 40,
        display: "grid",
        gridTemplateColumns: `repeat(${MOBILE_TABS.length}, 1fr)`,
        height: `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))`,
        paddingBottom: "env(safe-area-inset-bottom)",
        background: C.bar,
        borderTop: `1px solid ${C.border}`,
      }}
    >
      {MOBILE_TABS.map((t) => {
        const on = t.key === tab;
        return (
          <button
            key={t.key}
            type="button"
            onClick={() => onTab(t.key)}
            aria-current={on ? "page" : undefined}
            className="m-tab"
            style={{
              position: "relative",
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: 13,
              fontWeight: on ? 700 : 500,
              letterSpacing: ".02em",
              color: on ? C.action : C.muted2,
            }}
          >
            {on && <span style={{ position: "absolute", top: 0, left: "28%", right: "28%", height: 3, borderRadius: "0 0 3px 3px", background: C.action }} />}
            {t.label}
          </button>
        );
      })}
    </nav>
  );
}

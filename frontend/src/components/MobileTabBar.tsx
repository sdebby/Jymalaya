import { C } from "../theme";
import { MOBILE_TABS, TAB_BAR_H, type MobileTab } from "../mobile";

// The phone layout's bottom navigation: the desktop side menu laid flat. Text
// tabs (no icons, per the style rules), the open one filled and bold as in the
// side menu (.m-tab in index.css). Fixed to the bottom edge and padded by the
// device's safe-area inset (the home indicator).
export function MobileTabBar({ tab, onTab }: { tab: MobileTab; onTab: (t: MobileTab) => void }) {
  return (
    <nav
      aria-label="Pages"
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 40,
        display: "flex",
        gap: 2,
        height: `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))`,
        padding: "6px 6px calc(6px + env(safe-area-inset-bottom))",
        background: C.bar,
        borderTop: `1px solid ${C.border}`,
      }}
    >
      {MOBILE_TABS.map((t) => (
        <button key={t.key} type="button" onClick={() => onTab(t.key)} aria-current={t.key === tab ? "page" : undefined} className="m-tab">
          {t.label}
        </button>
      ))}
    </nav>
  );
}

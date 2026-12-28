// The phone layout (2026-12-21): below MOBILE_MAX_WIDTH the dashboard becomes a
// tabbed single-column app (MobileShell in App.tsx). Components read the flag
// from MobileContext rather than each running their own media query, so the
// whole page flips at once. The same width is the breakpoint of the `m-*`
// classes in index.css: keep the two in step.

import { createContext, useContext, useEffect, useState } from "react";
import { PAGES, type Page } from "./pages";

// Phones in either orientation and tablets in portrait. The desktop grid needs
// well over this (the load block alone is 760px of KPI tiles plus the charts),
// so a narrower desktop window gets the phone layout too.
export const MOBILE_MAX_WIDTH = 1000;
const QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;

// The live answer to the media query, for App to put in the context.
export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => window.matchMedia?.(QUERY).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(QUERY);
    if (!mq) return;
    const on = () => setMobile(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return mobile;
}

export const MobileContext = createContext(false);

export function useMobile(): boolean {
  return useContext(MobileContext);
}

// The bottom tab bar's tabs: the desktop's pages, then the coach, which a phone
// has no room for under Next week. Labels only: the style rules forbid icons.
export const MOBILE_TABS: readonly { key: MobileTab; label: string }[] = [...PAGES, { key: "coach", label: "Coach" }];
export type MobileTab = Page | "coach";

const TAB_KEY = "tricoach.mobileTab";

export function loadMobileTab(): MobileTab {
  const v = localStorage.getItem(TAB_KEY);
  return MOBILE_TABS.some((t) => t.key === v) ? (v as MobileTab) : "trends";
}

export function saveMobileTab(tab: MobileTab) {
  localStorage.setItem(TAB_KEY, tab);
}

// Tab bar height, less the device's safe-area inset (added in CSS).
export const TAB_BAR_H = 56;

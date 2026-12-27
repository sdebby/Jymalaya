import type { Page } from "../pages";

// The minimized side menu's marks (2026-12-26, the athlete's ask), drawn like
// ChatIcon: stroke only, in currentColor. The link around one carries its name.
const PATHS: Record<Page | "settings", string[]> = {
  // A line climbing over its axes.
  trends: ["M4 4v16h16", "M8 15l4-5 3 3 5-7"],
  // Day columns.
  week: ["M3 5h18v14H3z", "M9 5v14", "M15 5v14"],
  // A stopwatch.
  progress: ["M12 7a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M12 11v3.5l2 1.5", "M10 3h4", "M12 3v4", "M18.5 6.5l-1.4 1.4"],
  // A wall calendar with its rings and a marked day.
  calendar: ["M4 5h16v16H4z", "M4 10h16", "M8 3v4", "M16 3v4", "M14 15h2v2h-2z"],
  // Sliders.
  settings: ["M4 7h8", "M16 7h4", "M14 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z", "M4 17h4", "M12 17h8", "M10 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"],
};

export function MenuIcon({ name }: { name: Page | "settings" }) {
  return (
    <svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ display: "block" }}>
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

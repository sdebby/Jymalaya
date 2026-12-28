// The desktop dashboard's pages (the side menu), kept in the URL hash so the
// back button and a reload stay on the page. The phone layout has the same
// pages as tabs at the bottom (mobile.ts).
import { useEffect, useState } from "react";

export const PAGES = [
  { key: "trends", label: "Trends" },
  { key: "week", label: "Next week" },
  { key: "progress", label: "Progress" },
  { key: "calendar", label: "Calendar" },
] as const;
export type Page = (typeof PAGES)[number]["key"];

const read = (): Page => PAGES.find((p) => `#${p.key}` === window.location.hash)?.key ?? "trends";

export function usePage(): Page {
  const [page, setPage] = useState<Page>(read);
  useEffect(() => {
    const on = () => {
      setPage(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return page;
}

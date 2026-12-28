// Colour tokens. Every C.x is a CSS variable, so one switch on <html> repaints
// the whole dashboard, SVG attributes included. A token is therefore never a
// hex string: for a see-through version use alpha(), never `${C.x}55`.
//
// Two palettes, from the Timeline design (canvas "Jymalaya dashboard
// directions", 2026-12-25). Dark is the default.

const DARK = {
  pageBg: "#12212c",
  panel: "#162733",
  bar: "#0d1922", // the side menu and the phone's bars
  border: "#2b4150",
  card: "#182a37",
  cardBorder: "#2b4150",
  inner: "#1d3240",
  inner2: "#254050",

  // Primary buttons, switches, selected outlines. Never a sport colour.
  action: "#4fd6c2",
  onAction: "#0b2520", // text on any filled accent
  toggleOff: "#476070",
  dangerBg: "#3a1f28",
  okBg: "#17352c",
  infoBg: "#15303a",
  warnBg: "#3a2f1a",

  // Neutral lines and empty tracks. restCell is deliberately lighter than
  // C.card, or it vanishes into the card background.
  restCell: "#2a4252",
  restCellBorder: "#38535f",

  // Past-training panel: blue, to set the completed week apart from the plan.
  pastCard: "#142a47",
  pastBorder: "#2f4f7c",
  pastInner: "#183154",
  pastInner2: "#234269",

  text: "#edf4f6",
  textSoft: "#e2ebef",
  textChip: "#cbd9e0",
  muted: "#93aab6",
  muted2: "#a3b8c3",
  muted3: "#b4c6cf",
  white: "#ffffff", // the strongest ink

  modalPanel: "#142530",
  modalBorder: "#2f4656",
  modalDivider: "#2b4150",
  modalInner: "#1f3544",
  modalControlBorder: "#3a5565",
  modalLabel: "#cbd9e0",
  mutedBright: "#a3b8c3",
  mutedBright2: "#bccdd5",
  successBright: "#8fdc98",
  dangerText: "#e6b7bc",

  // Sports: fit = run, fat = bike, form = swim (named for the load series they
  // first drew). form is also the Fresh zone.
  fit: "#7dd487",
  fat: "#ffa34d",
  form: "#6faeff",
  yellow: "#fade4b",

  // Fitness / Fatigue / Form (CTL / ATL / TSB): their own hues, so a load line
  // never reads as a sport.
  ctl: "#4fd6c2",
  atl: "#ff8db5",
  tsb: "#d5dbfa",
  red: "#ff7c82",
  purple: "#c597e8", // Sessions tile, Analyze button
  strength: "#b2f5ea", // a whitish teal

  hrv: "#c6e25a",
  restingHr: "#ff7c82", // = red
  sleep: "#b47cff",
  fitnessAge: "#929cfa",

  // Season plan phases: one cool slate hue stepping in lightness, outlined in
  // phaseEdge; brackets in the hue gaps between the colours that mean something.
  phaseBase: "#4a6273",
  phaseBuild: "#6d889b",
  phasePeak: "#a5bccb",
  phaseTaper: "#38505f",
  phaseEdge: "#8ba2b1",
  phaseAccentBase: "#38bdf8",
  phaseAccentBuild: "#929cfa",
  phaseAccentPeak: "#f58ac0",
  phaseAccentTaper: "#a3e635",

  // Workout-modal stream graphs.
  power: "#f58ac0",
  cadence: "#929cfa",
  elevation: "#b4c6cf",
  efficiency: "#4fd6c2",

  gridline: "rgba(255,255,255,0.07)",
  crosshair: "rgba(255,255,255,0.28)",
  future: "rgba(255,255,255,0.045)", // the planned days on the timeline
};

export type Token = keyof typeof DARK;

const LIGHT: Record<Token, string> = {
  pageBg: "#f6f9fa",
  panel: "#ffffff",
  bar: "#e7eef1",
  border: "#cbd8de",
  card: "#ffffff",
  cardBorder: "#cbd8de",
  inner: "#f0f5f7",
  inner2: "#e2eaee",

  action: "#0b756a",
  onAction: "#ffffff",
  toggleOff: "#93a6b0",
  dangerBg: "#fbe6e8",
  okBg: "#e0f2e6",
  infoBg: "#dff0ee",
  warnBg: "#fdf0d8",

  restCell: "#d9e2e7",
  restCellBorder: "#c3d0d7",

  pastCard: "#e3ecf8",
  pastBorder: "#aec3e0",
  pastInner: "#f3f7fd",
  pastInner2: "#d5e2f4",

  text: "#10242f",
  textSoft: "#1b323f",
  textChip: "#2d4553",
  muted: "#566d79",
  muted2: "#48606d",
  muted3: "#3f5663",
  white: "#071821",

  modalPanel: "#ffffff",
  modalBorder: "#cbd8de",
  modalDivider: "#d9e3e8",
  modalInner: "#eef3f5",
  modalControlBorder: "#b4c4cc",
  modalLabel: "#2d4553",
  mutedBright: "#48606d",
  mutedBright2: "#3f5663",
  successBright: "#24702f",
  dangerText: "#8f2a33",

  fit: "#2b7f3a",
  fat: "#b95300",
  form: "#1f68c2",
  yellow: "#8a6a00",

  ctl: "#0b756a",
  atl: "#b72c66",
  tsb: "#4a51a0",
  red: "#bf2f38",
  purple: "#7b3fa6",
  strength: "#527a80",

  hrv: "#5c7300",
  restingHr: "#bf2f38",
  sleep: "#8136d6",
  fitnessAge: "#4f55c9",

  phaseBase: "#a9bac5",
  phaseBuild: "#7f96a5",
  phasePeak: "#56707f",
  phaseTaper: "#d0dbe1",
  phaseEdge: "#6b8290",
  phaseAccentBase: "#0874a8",
  phaseAccentBuild: "#4f55c9",
  phaseAccentPeak: "#b72c78",
  phaseAccentTaper: "#547300",

  power: "#b72c78",
  cadence: "#4f55c9",
  elevation: "#566d79",
  efficiency: "#0b756a",

  gridline: "rgba(16,36,47,0.10)",
  crosshair: "rgba(16,36,47,0.35)",
  future: "rgba(16,36,47,0.05)",
};

export const C = Object.fromEntries(Object.keys(DARK).map((k) => [k, `var(--c-${k})`])) as Record<Token, string>;

// A token (or any CSS colour) at `pct` percent opacity.
export const alpha = (color: string, pct: number) => `color-mix(in srgb, ${color} ${pct}%, transparent)`;

export type ThemeName = "dark" | "light";
const THEME_KEY = "tricoach.theme";

export function loadTheme(): ThemeName {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

// Paints the page and remembers the choice for this browser.
export function applyTheme(name: ThemeName) {
  const root = document.documentElement;
  const palette = name === "light" ? LIGHT : DARK;
  for (const [k, v] of Object.entries(palette)) root.style.setProperty(`--c-${k}`, v);
  root.style.colorScheme = name;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", palette.bar);
  try {
    localStorage.setItem(THEME_KEY, name);
  } catch {
    /* private mode: the choice lasts until the reload */
  }
}

// Blue → red intensity ramp for HR zones Z1..Z5. Shared so the Heart-Rate
// Zones donut and the workout modal's zone chips read as the same scale.
export const HR_ZONE_COLOR: Record<string, string> = {
  Z1: C.form,
  Z2: C.fit,
  Z3: C.yellow,
  Z4: C.fat,
  Z5: C.red,
};

// Zone labels written by the AI plan are freer than the donut's keys ("z3",
// "Zone 4", a "Z2-Z3" range): take the first zone named, so a planned segment
// lands on the same scale as the HR-zone panels. Anchored to a Z/Zone prefix
// or a bare digit — a label like "65-75% FTP" must not read as zone 5.
function zoneDigit(label: string | null | undefined): string | undefined {
  return label?.match(/z(?:one)?\s*-?\s*([1-5])/i)?.[1] ?? label?.match(/^\s*([1-5])\s*$/)?.[1];
}
export function zoneColor(label: string | null | undefined, fallback: string): string {
  const digit = zoneDigit(label);
  return (digit && HR_ZONE_COLOR[`Z${digit}`]) || fallback;
}
export const zoneNumber = (label: string | null | undefined, fallback = 2) => Number(zoneDigit(label) ?? fallback);

export const DISCIPLINE_COLOR: Record<string, string> = {
  swim: C.form,
  bike: C.fat,
  run: C.fit,
  strength: C.strength,
  other: C.muted,
};

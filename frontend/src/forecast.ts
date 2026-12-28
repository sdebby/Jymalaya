// One day of CTL/ATL, for projecting the planned days (buildTimeline).
// Mirrors the backend recurrence in app/metrics/calculator.py (_step), the
// linear EWMA of assets/Jymalaya_AI-rest_day_TSS.md:
//   L_next = L_prev + (TSS_day - L_prev) / tau
// with CTL tau=42, ATL tau=7. TSB for a day is yesterday's CTL - ATL.
// Keep this in step with the backend: they must not drift apart.

const CTL_TAU = 42;
const ATL_TAU = 7;

export function step(ctl: number, atl: number, tss: number): [number, number] {
  return [ctl + (tss - ctl) / CTL_TAU, atl + (tss - atl) / ATL_TAU];
}

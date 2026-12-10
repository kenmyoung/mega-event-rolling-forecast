// Venue plan rules shared by the API and the web app. Pure: no I/O.
//
// A venue plan moves through draft → submitted (to the client) → signed off.
// Each step lifts the venue's quantity rows to a firmer quantity tier. Which
// tiers those are is program data; when a program has not set them, the
// second and third tiers of its quantity band list are used.

export const PLAN_STATUSES = ['draft', 'submitted', 'signed_off'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export interface PlanTiers {
  submitted: string;
  signedOff: string;
}

export function resolvePlanTiers(quantityTiers: readonly string[], configured: Partial<PlanTiers> = {}): PlanTiers | null {
  const submitted = configured.submitted ?? quantityTiers[1];
  const signedOff = configured.signedOff ?? quantityTiers[2];
  if (!submitted || !signedOff) return null;
  if (!quantityTiers.includes(submitted) || !quantityTiers.includes(signedOff)) return null;
  if (quantityTiers.indexOf(submitted) > quantityTiers.indexOf(signedOff)) return null;
  return { submitted, signedOff };
}

/** The tier a row moves to: the target if the row is less firm, otherwise unchanged. */
export function promoteTier(current: string, target: string, order: readonly string[]): string {
  const from = order.indexOf(current);
  const to = order.indexOf(target);
  if (to < 0 || from >= to) return current;
  return target;
}

// ---- Phase timeline ----

export interface PhaseWindow {
  key: string;
  label: string;
  /** First day, ISO date. */
  start: string;
  /** Last day, inclusive, ISO date. */
  end: string;
  days: number;
}

/** Phase start keys in date order; each phase runs to the day before the next starts. */
const PHASE_KEYS = ['exclusiveUseStart', 'installStart', 'competitionStart', 'transitionStart', 'derigStart'] as const;
const END_KEY = 'derigEnd';

const DAY = 86_400_000;
const toTime = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const addDays = (iso: string, n: number) => new Date(toTime(iso) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((toTime(b) - toTime(a)) / DAY);
export const isSunday = (iso: string) => new Date(toTime(iso)).getUTCDay() === 0;

function labelOf(key: string): string {
  const words = key.replace(/Start$/, '').replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function phaseWindows(phaseDates: Partial<Record<string, string>>): PhaseWindow[] {
  const starts = PHASE_KEYS.filter((k) => phaseDates[k]).map((k) => ({ key: k, start: phaseDates[k]! }));
  starts.sort((a, b) => a.start.localeCompare(b.start));
  const out: PhaseWindow[] = [];
  starts.forEach((s, i) => {
    const next = starts[i + 1];
    const end = next ? addDays(next.start, -1) : phaseDates[END_KEY];
    if (!end || end < s.start) return;
    out.push({ key: s.key, label: labelOf(s.key), start: s.start, end, days: daysBetween(s.start, end) + 1 });
  });
  return out;
}

export interface CrewInput {
  id: string;
  phase: string;
  crew: number;
  days: number;
}

export interface ScheduledRow {
  id: string;
  window: PhaseWindow | null;
  /** Days placed on the timeline, from the window's first day. */
  placedDays: number;
  /** Days that did not fit inside the phase. */
  overflowDays: number;
}

/** Matches a labor row's phase to a window by name, ignoring case and spacing. */
export function windowFor(phase: string, windows: readonly PhaseWindow[]): PhaseWindow | null {
  const p = phase.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!p) return null;
  return windows.find((w) => w.label.toLowerCase() === p || w.label.toLowerCase().startsWith(`${p} `) || p.startsWith(w.label.toLowerCase())) ?? null;
}

/** Places each labor row at the start of its phase for its number of days. */
export function scheduleLabor(rows: readonly CrewInput[], windows: readonly PhaseWindow[]): ScheduledRow[] {
  return rows.map((r) => {
    const window = windowFor(r.phase, windows);
    const wanted = Math.max(0, Math.ceil(r.days));
    if (!window) return { id: r.id, window: null, placedDays: 0, overflowDays: wanted };
    const placedDays = Math.min(wanted, window.days);
    return { id: r.id, window, placedDays, overflowDays: wanted - placedDays };
  });
}

/** Crew on site per day (ISO date → people), from scheduled labor rows. */
export function crewByDay(rows: readonly CrewInput[], schedule: readonly ScheduledRow[]): Map<string, number> {
  const crew = new Map(rows.map((r) => [r.id, r.crew]));
  const out = new Map<string, number>();
  for (const s of schedule) {
    if (!s.window) continue;
    for (let d = 0; d < s.placedDays; d++) {
      const day = addDays(s.window.start, d);
      out.set(day, (out.get(day) ?? 0) + (crew.get(s.id) ?? 0));
    }
  }
  return out;
}

export function peakCrew(byDay: Map<string, number>): { crew: number; day: string | null } {
  let best = { crew: 0, day: null as string | null };
  for (const [day, crew] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) if (crew > best.crew) best = { crew, day };
  return best;
}

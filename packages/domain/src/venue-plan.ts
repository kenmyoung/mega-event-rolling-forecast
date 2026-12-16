// Venue plan rules shared by the API and the web app. Pure: no I/O.
//
// A venue plan moves through draft → submitted (to the client) → signed off.
// Each step lifts the venue's quantity rows to a firmer quantity tier. The
// tiers are fixed (PLAN_TIERS in tiers.ts): Submitted, then Approved.

export const PLAN_STATUSES = ['draft', 'submitted', 'signed_off'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** The tier a row moves to: the target if the row is less firm, otherwise unchanged. */
export function promoteTier(current: string, target: string, order: readonly string[]): string {
  const from = order.indexOf(current);
  const to = order.indexOf(target);
  if (to < 0 || from >= to) return current;
  return target;
}

// ---- Venue windows ----
//
// A venue's windows are named date ranges the team sets, in their own order.
// They may overlap or leave gaps. A window either has a phase, picked from the
// program's Phases list, or is information only. A venue can have several
// windows of the same phase. A labor row is placed on one window that has a
// phase: it starts on that window's first day and takes its phase from it.

export interface VenueWindow {
  id: string;
  /** The window's own name, unique within its venue. */
  label: string;
  /** The phase the window belongs to, or null for a window that is information only. */
  phaseId: string | null;
  /** That phase's name, '' when the window has none. */
  phase: string;
  /** First day, ISO date. */
  start: string;
  /** Last day, inclusive, ISO date. */
  end: string;
}

export interface PhaseWindow {
  key: string;
  label: string;
  phaseId: string | null;
  phase: string;
  /** First day, ISO date. */
  start: string;
  /** Last day, inclusive, ISO date. */
  end: string;
  days: number;
}

const DAY = 86_400_000;
const toTime = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const addDays = (iso: string, n: number) => new Date(toTime(iso) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((toTime(b) - toTime(a)) / DAY);
export const isSunday = (iso: string) => new Date(toTime(iso)).getUTCDay() === 0;

/** A venue's windows, in the team's order, with their length in days (inclusive). Windows that end before they start are left out. */
export function timelineWindows(windows: readonly VenueWindow[]): PhaseWindow[] {
  return windows
    .filter((w) => w.start && w.end && w.end >= w.start)
    .map((w) => ({ key: w.id, label: w.label, phaseId: w.phaseId ?? null, phase: w.phase ?? '', start: w.start, end: w.end, days: daysBetween(w.start, w.end) + 1 }));
}

/** First and last day covered by any window, or null when there are none. */
export function windowsSpan(windows: readonly { start: string; end: string }[]): { start: string; end: string } | null {
  if (!windows.length) return null;
  let start = windows[0]!.start;
  let end = windows[0]!.end;
  for (const w of windows) {
    if (w.start < start) start = w.start;
    if (w.end > end) end = w.end;
  }
  return { start, end };
}

/** For each window, the labels of the other windows it shares at least one day with. */
export function windowOverlaps(windows: readonly { id: string; label: string; start: string; end: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const w of windows) {
    if (!w.start || !w.end || w.end < w.start) continue;
    const others = windows.filter((o) => o !== w && o.start && o.end && o.end >= o.start && o.start <= w.end && w.start <= o.end).map((o) => o.label);
    if (others.length) out.set(w.id, others);
  }
  return out;
}

/** Windows sorted by start date, then end date; ties keep their order. */
export function sortWindowsByStart<T extends { start: string; end: string }>(windows: readonly T[]): T[] {
  return [...windows].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

export interface CrewInput {
  id: string;
  /** The window the row is placed on, or null when its days are not set. */
  windowId: string | null;
  crew: number;
  days: number;
}

export interface ScheduledRow {
  id: string;
  window: PhaseWindow | null;
  /** Days placed on the timeline, from the window's first day. */
  placedDays: number;
  /** Days that did not fit inside the window. */
  overflowDays: number;
}

/** The window a labor row is placed on, by the row's link to it. */
export function windowFor(windowId: string | null | undefined, windows: readonly PhaseWindow[]): PhaseWindow | null {
  if (!windowId) return null;
  return windows.find((w) => w.key === windowId) ?? null;
}

/** The windows a labor row can be placed on: those that have a phase. */
export const rowWindows = <T extends { phaseId: string | null }>(windows: readonly T[]): T[] => windows.filter((w) => !!w.phaseId);

/** Where equipment with no days entered starts: the earliest window that has a phase. */
export function firstPhaseWindow(windows: readonly PhaseWindow[]): PhaseWindow | null {
  return rowWindows(windows).reduce<PhaseWindow | null>((a, b) => (!a || b.start < a.start ? b : a), null);
}

/** Places each labor row at the start of its window for its number of days. */
export function scheduleLabor(rows: readonly CrewInput[], windows: readonly PhaseWindow[]): ScheduledRow[] {
  return rows.map((r) => {
    const window = windowFor(r.windowId, windows);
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

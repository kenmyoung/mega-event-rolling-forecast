// Pure helpers for the venue plan screen: totals and the day-by-day timeline.

import { addDays, crewByDay, daysBetween, isSunday, peakCrew, scheduleLabor, windowsSpan, type PhaseWindow } from '@rolling-forecast/domain';
import type { PlanRow, PlanStatus } from './api';

export interface TimelineDay {
  date: string;
  /** Index of the first window that covers this day, or -1 in a gap between windows. */
  window: number;
  sunday: boolean;
  /** A window starts on this day. */
  first: boolean;
}

/** One lane per window, in the team's order, placed on the shared calendar. */
export interface TimelineLane {
  window: PhaseWindow;
  start: number;
  length: number;
}

export interface TimelineBar {
  row: PlanRow;
  /** Index into days, or -1 when the row's phase has no dates. */
  start: number;
  length: number;
  overflow: number;
}

export interface Timeline {
  days: TimelineDay[];
  lanes: TimelineLane[];
  bars: TimelineBar[];
  crew: number[];
  peak: { crew: number; day: string | null };
  unscheduled: PlanRow[];
}

const laborInput = (rows: PlanRow[]) => rows.filter((r) => r.discipline === 'labor').map((r) => ({ id: r.id, phase: r.phase ?? '', crew: r.crew ?? 0, days: r.days ?? 0 }));

/** Lays the venue's windows out on one calendar, from the first window's start to the last window's end, and places labor rows on it. */
export function buildTimeline(rows: PlanRow[], windows: PhaseWindow[]): Timeline {
  const span = windowsSpan(windows);
  const total = span ? daysBetween(span.start, span.end) + 1 : 0;
  const days: TimelineDay[] = Array.from({ length: total }, (_, i) => {
    const date = addDays(span!.start, i);
    return { date, window: windows.findIndex((w) => w.start <= date && date <= w.end), sunday: isSunday(date), first: windows.some((w) => w.start === date) };
  });
  const index = new Map(days.map((d, i) => [d.date, i]));
  const lanes = windows.map((w) => ({ window: w, start: index.get(w.start) ?? 0, length: w.days }));
  const input = laborInput(rows);
  const schedule = scheduleLabor(input, windows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const bars = schedule.map((s) => ({ row: byId.get(s.id)!, start: s.window ? (index.get(s.window.start) ?? -1) : -1, length: s.placedDays, overflow: s.overflowDays }));
  const byDay = crewByDay(input, schedule);
  return {
    days,
    lanes,
    bars: bars.filter((b) => b.start >= 0),
    crew: days.map((d) => byDay.get(d.date) ?? 0),
    peak: peakCrew(byDay),
    unscheduled: bars.filter((b) => b.start < 0).map((b) => b.row),
  };
}

export function planTotals(rows: PlanRow[]) {
  return {
    value: rows.reduce((s, r) => s + r.revenue, 0),
    manDays: rows.filter((r) => r.discipline === 'labor').reduce((s, r) => s + (r.crew ?? 0) * (r.days ?? 0), 0),
    rows: rows.length,
  };
}

export const STATUS_STEPS: { status: PlanStatus; label: string }[] = [
  { status: 'draft', label: 'Draft' },
  { status: 'submitted', label: 'Submitted to client' },
  { status: 'signed_off', label: 'Client signed off' },
];

export const statusLabel = (s: PlanStatus) => STATUS_STEPS.find((x) => x.status === s)?.label ?? s;

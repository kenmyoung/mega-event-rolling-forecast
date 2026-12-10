// Pure helpers for the venue plan screen: totals and the day-by-day timeline.

import { addDays, crewByDay, isSunday, peakCrew, scheduleLabor, type PhaseWindow } from '@rolling-forecast/domain';
import type { PlanRow, PlanStatus } from './api';

export interface TimelineDay {
  date: string;
  window: number;
  sunday: boolean;
  /** First day of its phase, for the band label. */
  first: boolean;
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
  bars: TimelineBar[];
  crew: number[];
  peak: { crew: number; day: string | null };
  unscheduled: PlanRow[];
}

const laborInput = (rows: PlanRow[]) => rows.filter((r) => r.discipline === 'labor').map((r) => ({ id: r.id, phase: r.phase ?? '', crew: r.crew ?? 0, days: r.days ?? 0 }));

export function buildTimeline(rows: PlanRow[], windows: PhaseWindow[]): Timeline {
  const days: TimelineDay[] = windows.flatMap((w, wi) => Array.from({ length: w.days }, (_, d) => ({ date: addDays(w.start, d), window: wi, sunday: isSunday(addDays(w.start, d)), first: d === 0 })));
  const index = new Map(days.map((d, i) => [d.date, i]));
  const input = laborInput(rows);
  const schedule = scheduleLabor(input, windows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const bars = schedule.map((s) => ({ row: byId.get(s.id)!, start: s.window ? (index.get(s.window.start) ?? -1) : -1, length: s.placedDays, overflow: s.overflowDays }));
  const byDay = crewByDay(input, schedule);
  return {
    days,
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

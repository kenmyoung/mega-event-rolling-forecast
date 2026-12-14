// Quantities by day. A labor or equipment row on a venue plan can hold its
// quantity for each day (people or units on site that day). The days add up
// to the row's total, which is what gets priced. Pure: no I/O.
//
// The calculation engine still takes a count and a number of days, so a row
// with days stores the count and days derived from them here. That keeps the
// engine, and its reference tests, unchanged.

import { addDays, type PhaseWindow, windowFor } from './venue-plan.js';

/** ISO date → quantity on that day. Days not listed are zero. */
export type Daily = Record<string, number>;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Drops zero and invalid entries, rounds to 2 decimals and sorts by date. */
export function cleanDaily(d: Record<string, unknown>): Daily {
  const out: Daily = {};
  for (const k of Object.keys(d).sort()) {
    const v = Math.round(Number(d[k]) * 100) / 100;
    if (ISO.test(k) && Number.isFinite(v) && v > 0) out[k] = v;
  }
  return out;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function dailyTotal(d: Daily): number {
  return round(Object.values(d).reduce((s, v) => s + v, 0));
}

export function dailyPeak(d: Daily): { qty: number; day: string | null } {
  let qty = 0;
  let day: string | null = null;
  for (const [k, v] of Object.entries(d)) if (v > qty) (qty = v), (day = k);
  return { qty, day };
}

/** First and last day with a quantity. */
export function dailySpan(d: Daily): { first: string; last: string } | null {
  const days = Object.keys(d).filter((k) => d[k]! > 0).sort();
  return days.length ? { first: days[0]!, last: days.at(-1)! } : null;
}

export const activeDays = (d: Daily) => Object.values(d).filter((v) => v > 0).length;

/**
 * The count and days the engine prices a row on, from its days.
 * Labor and machine-day equipment are priced on crew-days / unit-days, so the
 * count is the average over the days on site and count × days is the total.
 * Equipment priced per unit is priced on the most units on site on any day.
 */
export function engineCounts(discipline: 'labor' | 'equipment', d: Daily, perUnit = false): { count: number; days: number } {
  const n = activeDays(d);
  if (!n) return { count: 0, days: 0 };
  if (discipline === 'equipment' && perUnit) return { count: dailyPeak(d).qty, days: n };
  return { count: dailyTotal(d) / n, days: n };
}

/** The quantity a row is charged on, as the engine works it out. */
export function chargedQuantity(discipline: 'labor' | 'equipment', count: number, days: number, item: { unit?: string; minHireDays?: number; pricing?: string } = {}): number {
  if (discipline === 'labor') return round(count * days);
  return round(hiredByDay(item) ? count * Math.max(days, item.minHireDays ?? 0) : count);
}

/** Rental items are charged by the unit-day; others once per unit. Items with no pricing model fall back to the legacy 'machine-day' unit. */
export function hiredByDay(item: { unit?: string; pricing?: string } | undefined): boolean {
  if (!item) return false;
  return item.pricing ? item.pricing === 'Rental' : item.unit === 'machine-day';
}

/**
 * Days for a row that has none entered yet, by the rule used before days could
 * be entered: its count on every day from the first day of its window (the one
 * its phase names; equipment uses the venue's first window) for its number of days.
 * Null when there is no window to start from.
 */
export function assumedDaily(row: { discipline: string; count: number; days: number; phase?: string }, windows: readonly PhaseWindow[]): Daily | null {
  const w = row.discipline === 'labor' ? windowFor(row.phase ?? '', windows) : windows.reduce<PhaseWindow | null>((a, b) => (!a || b.start < a.start ? b : a), null);
  if (!w || !(row.count > 0) || !(row.days > 0)) return null;
  const out: Daily = {};
  const whole = Math.floor(row.days);
  for (let i = 0; i < whole; i++) out[addDays(w.start, i)] = row.count;
  const part = round(row.days - whole);
  if (part > 0) out[addDays(w.start, whole)] = round(row.count * part);
  return out;
}

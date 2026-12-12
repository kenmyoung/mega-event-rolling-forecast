// Pure helpers for planning labor and equipment by day on the venue plan:
// the calendar, the fill tools and the week view. Kept apart from the page so
// they can be tested.

import { addDays, daysBetween, type Daily } from '@rolling-forecast/domain';

export type Pattern = 'all' | 'weekdays' | 'weekdays-sat';

/** 0 = Sunday … 6 = Saturday. */
export const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
export const isWeekend = (iso: string) => weekday(iso) === 0 || weekday(iso) === 6;

/** Every day from the first window (or planned day) to the last, with a few spare days either side to plan into. */
export function calendar(windows: readonly { start: string; end: string }[], dailies: readonly (Daily | null | undefined)[], pad = 3): string[] {
  const dates = [...windows.flatMap((w) => [w.start, w.end]), ...dailies.flatMap((d) => Object.keys(d ?? {}))].sort();
  if (!dates.length) return [];
  const first = addDays(dates[0]!, -pad);
  const n = daysBetween(first, addDays(dates.at(-1)!, pad)) + 1;
  return Array.from({ length: n }, (_, i) => addDays(first, i));
}

const put = (d: Daily, day: string, v: number) => {
  const out = { ...d };
  if (v > 0) out[day] = Math.round(v * 100) / 100;
  else delete out[day];
  return out;
};

/** Sets every given day to the same quantity (0 clears). */
export function setDays(d: Daily, days: readonly string[], v: number): Daily {
  return days.reduce((acc, day) => put(acc, day, v), d);
}

const fits = (day: string, p: Pattern) => p === 'all' || (p === 'weekdays' ? !isWeekend(day) : weekday(day) !== 0);

/** Sets a quantity on the days of a window that match the pattern; other days in the window are cleared. */
export function fillWindow(d: Daily, w: { start: string; end: string }, v: number, p: Pattern): Daily {
  const n = daysBetween(w.start, w.end) + 1;
  let out = d;
  for (let i = 0; i < n; i++) {
    const day = addDays(w.start, i);
    out = put(out, day, fits(day, p) ? v : 0);
  }
  return out;
}

/** A straight build-up or pull-down across the given days, rounded to whole numbers. */
export function ramp(d: Daily, days: readonly string[], from: number, to: number): Daily {
  if (!days.length) return d;
  const step = days.length > 1 ? (to - from) / (days.length - 1) : 0;
  return days.reduce((acc, day, i) => put(acc, day, Math.round(from + step * i)), d);
}

/** Another row's days, scaled (0.5 = half as many), replacing this row's. */
export function copyScaled(source: Daily, scale: number): Daily {
  return Object.entries(source).reduce<Daily>((acc, [day, v]) => put(acc, day, v * scale), {});
}

/** Moves every day earlier (negative) or later (positive) by n days. */
export function shiftDays(d: Daily, n: number): Daily {
  return Object.entries(d).reduce<Daily>((acc, [day, v]) => put(acc, addDays(day, n), v), {});
}

/** Numbers pasted from a spreadsheet (tabs, commas, spaces or new lines), placed from a start day onward. Blanks clear a day. */
export function pasteFrom(d: Daily, start: string, text: string): { daily: Daily; count: number } {
  const cells = text.replace(/[\r\n]+$/, '').split(/\t|\r?\n|,/).map((c) => c.trim());
  let out = d;
  cells.forEach((c, i) => {
    const v = c === '' ? 0 : Number(c);
    if (Number.isFinite(v)) out = put(out, addDays(start, i), Math.max(0, v));
  });
  return { daily: out, count: cells.length };
}

/** The Monday that starts a day's week. */
export const weekOf = (day: string) => addDays(day, -((weekday(day) + 6) % 7));

/** Weekly totals (Monday → total) for the week view. */
export function byWeek(d: Daily): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [day, v] of Object.entries(d)) out[weekOf(day)] = Math.round(((out[weekOf(day)] ?? 0) + v) * 100) / 100;
  return out;
}

/** Sum across rows for each day: crew on site, equipment on site. */
export function onSite(dailies: readonly (Daily | null | undefined)[], days: readonly string[]): number[] {
  return days.map((day) => dailies.reduce((s, d) => s + (d?.[day] ?? 0), 0));
}

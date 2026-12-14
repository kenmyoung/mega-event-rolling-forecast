// Day types, holidays and day prices on screen. Pure: no React.

import type { DayRates, DayTypeSetting } from './api';

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const OVERNIGHT = 'overnight';

/** A short code from a name: "Public holiday" → "public-holiday". */
export function codeFrom(name: string, taken: readonly string[] = []): string {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16) || 'day';
  if (base === OVERNIGHT) base = 'overnight-day';
  let code = base;
  for (let i = 2; taken.includes(code); i++) code = `${base}-${i}`;
  return code;
}

/** What a day type covers, in words: "Sat, Sun and holidays". */
export function coverage(t: Pick<DayTypeSetting, 'weekdays' | 'holidays'>): string {
  const parts: string[] = [...t.weekdays].sort((a, b) => a - b).map((d) => WEEKDAYS[d]!);
  if (t.holidays) parts.push('holidays');
  if (!parts.length) return 'no days';
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * Reads holidays pasted from a spreadsheet or typed one per line: a date
 * (YYYY-MM-DD, or D/M/YYYY and M/D/YYYY are refused as ambiguous) then a name.
 */
export function parseHolidays(text: string): { holidays: { date: string; name: string }[]; errors: string[] } {
  const holidays: { date: string; name: string }[] = [];
  const errors: string[] = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})\s*[\t,;]?\s*(.*)$/.exec(line);
    if (!m) {
      errors.push(`Line ${i + 1}: start with a date as YYYY-MM-DD`);
      continue;
    }
    const date = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
    const t = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== date) {
      errors.push(`Line ${i + 1}: ${date} is not a date`);
      continue;
    }
    holidays.push({ date, name: m[4]!.trim().slice(0, 100) });
  }
  return { holidays, errors };
}

/** Adds holidays to a list: a date already listed takes the new name. Sorted by date. */
export function mergeHolidays(current: readonly { date: string; name: string }[], added: readonly { date: string; name: string }[]) {
  const by = new Map(current.map((h) => [h.date, h]));
  for (const h of added) by.set(h.date, { date: h.date, name: h.name || by.get(h.date)?.name || '' });
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** The first problem with a set of day types, or null. */
export function dayRatesError(s: DayRates): string | null {
  const codes = new Set<string>();
  for (const t of s.dayTypes) {
    if (!t.name.trim()) return 'Every day type needs a name';
    if (!t.weekdays.length && !t.holidays) return `${t.name} covers no days`;
    if (codes.has(t.code)) return `Two day types share the code ${t.code}`;
    codes.add(t.code);
  }
  if (new Set(s.holidays.map((h) => h.date)).size !== s.holidays.length) return 'A holiday date is listed twice';
  return null;
}

/** Day types that can never apply because an earlier one already covers all of their days. */
export function shadowed(s: DayRates): string[] {
  const out: string[] = [];
  const days = new Set<number>();
  let holidays = false;
  for (const t of s.dayTypes) {
    if (t.weekdays.every((d) => days.has(d)) && (!t.holidays || holidays) && (t.weekdays.length || t.holidays)) out.push(t.name);
    for (const d of t.weekdays) days.add(d);
    holidays ||= t.holidays;
  }
  return out;
}

/** Price columns for a program: each day type, then overnight. */
export function priceColumns(s: DayRates | undefined): { key: string; label: string }[] {
  return [...(s?.dayTypes ?? []).map((t) => ({ key: t.code, label: t.name })), { key: OVERNIGHT, label: 'Overnight' }];
}

/** The day type's name for a code ('' = the base day). */
export function dayTypeName(s: DayRates | undefined, code: string): string {
  if (!code) return 'Other days';
  return s?.dayTypes.find((t) => t.code === code)?.name ?? code;
}

/**
 * Reads typed day prices: blank leaves the price to the program uplift or the
 * base. Returns the prices or the first error.
 */
export function readDayPrices(typed: Record<string, string>): { prices: Record<string, number> } | { error: string } {
  const prices: Record<string, number> = {};
  for (const [k, v] of Object.entries(typed)) {
    const t = v.replace(/[\s,$]/g, '');
    if (!t) continue;
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0) return { error: `${v} is not a price` };
    prices[k] = n;
  }
  return { prices };
}

/** The day type of an ISO date ('' = base day): the first type that covers it, as the engine works it out. */
export function dayTypeResolver(s: DayRates | undefined): (iso: string) => string {
  if (!s?.dayTypes.length) return () => '';
  const holidays = new Set(s.holidays.map((h) => h.date));
  return (iso) => {
    const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
    return s.dayTypes.find((t) => (t.holidays && holidays.has(iso)) || t.weekdays.includes(wd))?.code ?? '';
  };
}

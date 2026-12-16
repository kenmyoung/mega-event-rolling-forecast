// Day types, holidays and day prices on screen. Pure: no React.

import { holidaysFirst } from '@rolling-forecast/domain';
import type { DayRates, DayTypeSetting } from './api';

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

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

/** A name no other entry of the list has: "Day type 3", or the next number that is free. */
export function nextName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  for (let n = taken.length + 1; ; n++) if (!used.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

/** The live day type, other than this one, that already covers a day of the week or the holiday list. */
export function coveredBy(s: DayRates, index: number, day: number | 'holidays'): string | undefined {
  return s.dayTypes.find((t, i) => i !== index && !t.retired && (day === 'holidays' ? t.holidays : t.weekdays.includes(day)))?.name;
}

/** The shifts a labor row can be put on: the live ones, and the row's own if it is retired. */
export function shiftChoices(s: DayRates | undefined, current?: string | null): { id: string; name: string }[] {
  return (s?.shifts ?? []).filter((x) => x.id && (!x.retired || x.id === current)).map((x) => ({ id: x.id!, name: x.retired ? `${x.name} (retired)` : x.name }));
}

/** The standard shift, which rows are on unless another is picked. */
export const standardShift = (s: DayRates | undefined) => s?.shifts.find((x) => x.standard);

/** The name of a row's shift when it is not the standard one, else ''. */
export function shiftNote(s: DayRates | undefined, shiftId: string | null | undefined): string {
  const shift = s?.shifts.find((x) => x.id === shiftId);
  return shift && !shift.standard ? shift.name : '';
}

/** Price columns for a program: each live day type, then each live shift apart from the standard one. Keyed by id. */
export function priceColumns(s: DayRates | undefined): { key: string; label: string }[] {
  return [
    ...(s?.dayTypes ?? []).filter((t) => t.id && !t.retired).map((t) => ({ key: t.id!, label: t.name })),
    ...(s?.shifts ?? []).filter((x) => x.id && !x.standard && !x.retired).map((x) => ({ key: x.id!, label: `${x.name} shift` })),
  ];
}

/** The name of a day type or shift from its id ('' = the base day). Old snapshots name day types by code, shown as it is. */
export function dayTypeName(s: DayRates | undefined, key: string): string {
  if (!key) return 'Other days';
  return s?.dayTypes.find((t) => t.id === key)?.name ?? s?.shifts.find((x) => x.id === key)?.name ?? key;
}

/** Every price key the rates of an item hold, so prices for a retired day type or shift are carried through an edit. */
export function heldPriceKeys(prices: readonly (Record<string, number> | undefined)[]): string[] {
  return [...new Set(prices.flatMap((p) => Object.keys(p ?? {})))];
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

/** The day type of an ISO date ('' = base day), as the calculation works it out: a holiday wins over its weekday, and retired day types cover nothing. */
export function dayTypeResolver(s: DayRates | undefined): (iso: string) => string {
  const live = holidaysFirst((s?.dayTypes ?? []).filter((t) => !t.retired));
  if (!live.length) return () => '';
  const holidays = new Set(s!.holidays.map((h) => h.date));
  return (iso) => {
    const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
    return live.find((t) => (t.holidays && holidays.has(iso)) || t.weekdays.includes(wd))?.id ?? '';
  };
}

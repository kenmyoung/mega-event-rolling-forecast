// Pure helpers for the Team plan screen: week grids, monthly headcount and
// turning a staffing sheet into positions.

const DAY = 86_400_000;
const parse = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Week start dates from `from`, every 7 days, up to and including `to`. */
export function weekStarts(from: string, to: string, max = 520): string[] {
  const out: string[] = [];
  const end = parse(to);
  for (let t = parse(from); t <= end && out.length < max; t += 7 * DAY) out.push(iso(t));
  return out;
}

/** Sets the headcount for every week from `from` to `to` (stepping 7 days from `from`). Zero clears. */
export function fillWeeks(weeks: Record<string, number>, from: string, to: string, headcount: number): Record<string, number> {
  const next = { ...weeks };
  for (const w of weekStarts(from, to)) {
    if (headcount > 0) next[w] = headcount;
    else delete next[w];
  }
  return next;
}

/** Shifts every week of a profile by a number of days (e.g. to start a week on another weekday). */
export function shiftWeeks(weeks: Record<string, number>, days: number): Record<string, number> {
  return Object.fromEntries(Object.entries(weeks).map(([w, n]) => [iso(parse(w) + days * DAY), n]));
}

/** The weeks to show when editing: the profile's own span, or a default run from `start`. */
export function editingWeeks(weeks: Record<string, number>, start: string, count = 26): string[] {
  const keys = Object.keys(weeks).sort();
  if (!keys.length) return weekStarts(start, iso(parse(start) + (count - 1) * 7 * DAY));
  return weekStarts(keys[0]!, keys[keys.length - 1]!);
}

/** Groups week start dates by their month, in order. */
export function weeksByMonth(weeks: string[]): [string, string[]][] {
  const m = new Map<string, string[]>();
  for (const w of weeks) {
    const k = w.slice(0, 7);
    m.set(k, [...(m.get(k) ?? []), w]);
  }
  return [...m.entries()];
}

/** Every month from the first to the last month any position works. */
export function monthSpan(months: string[]): string[] {
  const sorted = [...new Set(months)].sort();
  if (!sorted.length) return [];
  const out: string[] = [];
  let [y, m] = sorted[0]!.split('-').map(Number) as [number, number];
  const last = sorted[sorted.length - 1]!;
  for (let guard = 0; guard < 600; guard++) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    out.push(k);
    if (k >= last) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** Average headcount in a month: days worked ÷ working days in the month. */
export function averageHeadcount(days: number, month: string, daysPerWeek: number): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const inMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const working = (inMonth / 7) * daysPerWeek;
  return working > 0 ? days / working : 0;
}

/** The next free codes like T-001, T-002, after the highest existing one with the prefix. */
export function nextCodes(existing: string[], count: number, prefix = 'T-'): string[] {
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`);
  let n = existing.reduce((mx, c) => Math.max(mx, Number(re.exec(c)?.[1] ?? 0)), 0);
  return Array.from({ length: count }, () => `${prefix}${String(++n).padStart(3, '0')}`);
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** A catalog item whose description or code matches a position title, ignoring case and punctuation. */
export function matchRole(title: string, catalog: { code: string; description: string }[]): string {
  const t = norm(title);
  if (!t) return '';
  return catalog.find((c) => norm(c.description) === t || norm(c.code) === t)?.code ?? '';
}

/** "PROJECT DIRECTOR" → "Project Director". Mixed-case text is left alone. */
export function tidyCase(s: string): string {
  if (s !== s.toUpperCase() || !/[A-Z]/.test(s)) return s;
  return s.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase());
}

/** A short description of a position's charge rule. */
export function chargeRule(p: { chargedShare: number; unchargedWindows: { from: string; to: string }[] }): string {
  const share = p.chargedShare >= 1 ? 'Charged' : p.chargedShare <= 0 ? 'Not charged' : `${Math.round(p.chargedShare * 100)}% charged`;
  const w = p.unchargedWindows.length;
  return p.chargedShare > 0 && w ? `${share}, ${w} uncharged ${w === 1 ? 'window' : 'windows'}` : share;
}

const fmtCount = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/**
 * A position's seats in a few words, e.g. "2 hired · 1 offer · 1 open".
 * `kind` drives the chip colour: good when every seat is filled, warn when a
 * seat is a gap or late, open when seats are open but expected on time.
 */
export function seatSummary(
  seats: { day: string | null; planned: number; filled: number; offers: number; open: number; gap: number } | null,
  late = false,
): { text: string; kind: 'none' | 'good' | 'open' | 'warn' } {
  if (!seats || !seats.day) return { text: 'Plan ended', kind: 'none' };
  if (!seats.planned && !seats.filled) return { text: 'No seats', kind: 'none' };
  const parts: string[] = [];
  const hired = seats.filled - seats.offers;
  if (hired > 0) parts.push(`${fmtCount(hired)} hired`);
  if (seats.offers > 0) parts.push(`${fmtCount(seats.offers)} offer${seats.offers === 1 ? '' : 's'}`);
  if (seats.open > 0) parts.push(seats.gap > 0 ? `${fmtCount(seats.open)} open, gap` : `${fmtCount(seats.open)} open`);
  if (seats.filled > seats.planned) parts.push(`${fmtCount(seats.filled - seats.planned)} over plan`);
  const kind = seats.gap > 0 || late || seats.filled > seats.planned ? 'warn' : seats.open > 0 ? 'open' : 'good';
  return { text: parts.join(' · ') || 'No seats', kind };
}

/** Where a person stands on a day: before they start, working, or gone. */
export function personState(p: { startDate: string; lastDay: string | null; endReason: string }, day: string): 'upcoming' | 'working' | 'left' {
  if (day < p.startDate) return 'upcoming';
  if (p.lastDay && day > p.lastDay) return 'left';
  return 'working';
}

/** The day after a date, 'YYYY-MM-DD'. */
export function nextDay(d: string) {
  return iso(parse(d) + DAY);
}

/** One-time costs by month, for one workstream or all: month → rule → amount, with totals. */
export function oneTimeByMonth(byArea: Record<string, Record<string, Record<string, number>>>, area = '') {
  const out = new Map<string, Record<string, number>>();
  for (const [a, months] of Object.entries(byArea)) {
    if (area && a !== area) continue;
    for (const [m, rules] of Object.entries(months)) {
      const row = out.get(m) ?? {};
      for (const [r, v] of Object.entries(rules)) row[r] = (row[r] ?? 0) + v;
      out.set(m, row);
    }
  }
  return [...out.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, byRule]) => ({ month, byRule, total: Object.values(byRule).reduce((s, v) => s + v, 0) }));
}

/** When a one-time cost falls, in words. */
export function ruleTiming(offsetMonths: number, spreadMonths: number) {
  const n = Math.abs(offsetMonths);
  const when = offsetMonths === 0 ? 'Start month' : `${n} month${n === 1 ? '' : 's'} ${offsetMonths < 0 ? 'before' : 'after'} the start`;
  return spreadMonths > 1 ? `${when}, spread over ${spreadMonths} months` : when;
}

/**
 * The catalog items a position can take as its charge-out role: items priced
 * as Labor that the client is charged for. A retired item is offered only to
 * the position that already has it.
 */
export function chargeRoles<T extends { id: string; pricing: string; side: string; retired: boolean }>(items: readonly T[] | undefined, currentId?: string | null): T[] {
  return (items ?? []).filter((c) => c.pricing === 'Labor' && c.side !== 'Cost' && (!c.retired || c.id === currentId));
}

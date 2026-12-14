// Rate-card columns in plain words. People say what each column of a card
// holds (code, price, a hire period, a drop-off charge…) and these helpers turn
// that into the import mapping, suggest it from the headings, and recognise the
// app's own upload templates, which need no mapping at all. Pure, shared by the
// API and the web app.

/** A day type as Program setup has it. */
export interface DayTypeRef {
  code: string;
  name: string;
}

/** The day-type code for the overnight shift. */
export const OVERNIGHT_CODE = 'overnight';

/** What one column of a card holds. */
export type ColumnRole =
  | { role: 'ignore' }
  | { role: 'code' }
  | { role: 'description' }
  | { role: 'unit' }
  | { role: 'discipline' }
  | { role: 'tier' }
  | { role: 'price' }
  | { role: 'dayPrice'; dayTypes: string[] }
  | { role: 'period'; name: string; days: number }
  | { role: 'dropOff' }
  | { role: 'pickUp' }
  | { role: 'dropOffPickUp' }
  | { role: 'variant'; name: string; suffix: string };

export type RoleKind = ColumnRole['role'];

/** Labels for the role picker, in the order it lists them. */
export const COLUMN_ROLE_LABELS: Record<RoleKind, string> = {
  ignore: 'Not used',
  code: 'Item code',
  description: 'Description',
  unit: 'Unit',
  discipline: 'Discipline',
  price: 'Price',
  dayPrice: 'Price on certain days',
  period: 'Hire period price',
  dropOff: 'Drop-off charge',
  pickUp: 'Pick-up charge',
  dropOffPickUp: 'Drop-off and pick-up charge (each)',
  variant: 'Price of a variant item',
  tier: 'Volume band (noted in the log)',
};

/** Price columns that load onto an item's own rate, beside its main price. */
const ON_MAIN: RoleKind[] = ['dayPrice', 'period', 'dropOff', 'pickUp', 'dropOffPickUp'];

/** Extra settings a stored mapping may carry on a price column; kept as they are. */
export interface PriceColumnKeep {
  orColumn?: string;
  onlyIfDifferent?: boolean;
  unit?: string;
  fallbackMarginKey?: string;
}

/** One column of a sheet and what it holds. */
export interface ColumnPick {
  letter: string;
  role: ColumnRole;
  keep?: PriceColumnKeep;
}

/** Everything the column picker needs for one sheet. */
export interface SheetPicks {
  sheet: string;
  file?: string;
  label?: string;
  headerRow: number;
  include: boolean;
  kind: 'client' | 'supplier';
  supplier: string;
  supplierStatus: 'Quoted' | 'Signed';
  columns: ColumnPick[];
  /** Settings of a stored mapping that the picker does not show (code pattern, rules, defaults…), kept as they are. */
  keep?: Record<string, unknown>;
}

const norm = (s: string) => s.toLowerCase().replace(/[‐-―]/g, '-').replace(/[^a-z0-9()&/+-]+/g, ' ').replace(/\s+/g, ' ').trim();
const words = (s: string) => norm(s).split(/[^a-z0-9]+/).filter(Boolean);

/** Words in day-type names that say nothing about which day is meant. */
const GENERIC = new Set(['day', 'days', 'rate', 'rates', 'price', 'prices', 'public', 'and', 'or', 'the', 'of', 'per', 'shift', 'work', 'working', 'premium']);

/** Day types a heading names: by code, by a word of the name, or by its first three letters or more ("Sun", "Hol"). */
function dayTypesIn(heading: string, dayTypes: DayTypeRef[]): string[] {
  const hw = words(heading).filter((w) => !GENERIC.has(w));
  const out: string[] = [];
  for (const d of dayTypes) {
    const nameWords = words(d.name).filter((w) => !GENERIC.has(w));
    const hit = hw.some((w) => w === d.code || nameWords.some((n) => w === n || (w.length >= 3 && n.startsWith(w))));
    if (hit) out.push(d.code);
  }
  return out;
}

/** A hire period a heading names, if any: "Weekly", "Per month", "4 weeks", "Week (7 days)". */
export function periodIn(heading: string): { name: string; days: number } | null {
  const h = norm(heading);
  const explicit = /^(.+?) ?\((\d{1,3}) days?\)$/.exec(h);
  if (explicit) return { name: heading.replace(/\s*\(\s*\d+\s*days?\s*\)\s*$/i, '').trim(), days: Number(explicit[2]) };
  const nDays = /\b(\d{1,3}) ?days?\b/.exec(h);
  if (nDays) return { name: `${nDays[1]} ${nDays[1] === '1' ? 'day' : 'days'}`, days: Number(nDays[1]) };
  const nWeeks = /\b(\d{1,2}|two|four) ?weeks?\b/.exec(h);
  if (nWeeks) {
    const n = nWeeks[1] === 'two' ? 2 : nWeeks[1] === 'four' ? 4 : Number(nWeeks[1]);
    return { name: n === 1 ? 'Week' : `${n} weeks`, days: 7 * n };
  }
  if (/\b(fortnight|fortnightly|bi-?weekly)\b/.test(h)) return { name: '2 weeks', days: 14 };
  if (/\b(monthly|month|per month|4-weekly)\b/.test(h)) return { name: 'Month', days: 28 };
  if (/\b(weekly|week|per week)\b/.test(h)) return { name: 'Week', days: 7 };
  if (/\b(daily|per day|one day)\b/.test(h) || h === 'day') return { name: 'Day', days: 1 };
  return null;
}

/** A first guess at one column from its heading alone. */
export function suggestRole(heading: string, dayTypes: DayTypeRef[] = []): ColumnRole {
  const h = norm(heading);
  if (!h) return { role: 'ignore' };
  const has = (re: RegExp) => re.test(h);
  if (has(/descr|^name$|item name|^product|^title$|^service$|^role$|^position$/)) return { role: 'description' };
  if (has(/\bcode\b|^sku\b|^ref(erence)?\b|^item ?(no|number|#)|^part ?(no|number)|^id$/)) return { role: 'code' };
  if (has(/^(unit|units|uom|unit of measure|unit of issue)$/)) return { role: 'unit' };
  if (has(/^(discipline|category|trade|workstream)$/)) return { role: 'discipline' };
  if (has(/^(band|tier|volume|quantity band|qty band|volume band|quantity)$/)) return { role: 'tier' };
  const drop = has(/drop ?-?off|deliver/);
  const pick = has(/pick ?-?up|collect|return/);
  if (drop && pick) return { role: 'dropOffPickUp' };
  if (drop) return { role: 'dropOff' };
  if (pick) return { role: 'pickUp' };
  if (has(/\bover ?night\b|\bnight\b/)) return { role: 'dayPrice', dayTypes: [OVERNIGHT_CODE] };
  const days = dayTypesIn(heading, dayTypes);
  if (days.length) return { role: 'dayPrice', dayTypes: days };
  const period = periodIn(heading);
  if (period) return { role: 'period', ...period };
  if (has(/price|rate|cost|amount|fee|charge|\$|usd|eur|gbp|value|total/)) return { role: 'price' };
  return { role: 'ignore' };
}

/**
 * Guesses for a whole sheet: one code, unit, discipline and main price column
 * each; a lone one-day period is just the price (a labor "Day rate"); a second
 * period of the same length is left unused.
 */
export function suggestColumns(columns: { letter: string; heading: string }[], dayTypes: DayTypeRef[] = []): ColumnPick[] {
  const picks: ColumnPick[] = columns.map((c) => ({ letter: c.letter, role: suggestRole(c.heading, dayTypes) }));
  const once: RoleKind[] = ['code', 'unit', 'discipline', 'tier', 'price'];
  for (const k of once) {
    let seen = false;
    for (const p of picks) {
      if (p.role.role !== k) continue;
      if (seen) p.role = { role: 'ignore' };
      seen = true;
    }
  }
  // No description heading: the column right after the code usually names the item.
  const at = picks.findIndex((p) => p.role.role === 'code');
  if (at >= 0 && !picks.some((p) => p.role.role === 'description') && picks[at + 1]?.role.role === 'ignore' && columns[at + 1]?.heading.trim()) picks[at + 1]!.role = { role: 'description' };
  const periods = picks.filter((p) => p.role.role === 'period');
  const rental = periods.length > 1 || picks.some((p) => ['dropOff', 'pickUp', 'dropOffPickUp'].includes(p.role.role));
  if (!rental) for (const p of periods) if (p.role.role === 'period' && p.role.days === 1 && !picks.some((x) => x.role.role === 'price')) p.role = { role: 'price' };
  const lengths = new Set<number>();
  for (const p of picks) {
    if (p.role.role !== 'period') continue;
    if (lengths.has(p.role.days)) p.role = { role: 'ignore' };
    else lengths.add(p.role.days);
  }
  return picks;
}

// ---------------------------------------------------------------- templates

export const PRICING_TEMPLATES = ['labor', 'rental', 'unit'] as const;
export type PricingTemplate = (typeof PRICING_TEMPLATES)[number];

/** Default hire periods on a new rental template; people rename or add their own. */
export const TEMPLATE_PERIODS = [
  { name: 'Day', days: 1 },
  { name: 'Week', days: 7 },
  { name: '4 weeks', days: 28 },
];

export const TEMPLATE_LABELS = {
  supplier: 'Supplier',
  supplierStatus: 'Supplier status',
  dropOff: 'Drop-off charge',
  pickUp: 'Pick-up charge',
};

/** How the template writes a period heading, e.g. "Week (7 days)". */
export const periodHeading = (p: { name: string; days: number }) => `${p.name} (${p.days} ${p.days === 1 ? 'day' : 'days'})`;

/** A template's column headings, in order. Day types come from the program. */
export function templateHeadings(model: PricingTemplate, dayTypes: DayTypeRef[] = []): string[] {
  const head = ['Code', 'Description', 'Unit', 'Discipline'];
  if (model === 'labor') return [...head, 'Price', ...dayTypes.map((d) => d.name), 'Overnight'];
  if (model === 'rental') return [...head, ...TEMPLATE_PERIODS.map(periodHeading), TEMPLATE_LABELS.dropOff, TEMPLATE_LABELS.pickUp];
  return [...head, 'Price'];
}

type Cell = string | number | boolean | null | undefined;
const cellText = (v: Cell) => (v === null || v === undefined ? '' : String(v).trim());
const letterOf = (index: number) => {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

/** The role of a heading exactly as a template writes it, or null when it is not a template heading. */
function templateRole(heading: string, dayTypes: DayTypeRef[]): ColumnRole | null {
  const fixed: Record<string, ColumnRole> = {
    code: { role: 'code' },
    description: { role: 'description' },
    unit: { role: 'unit' },
    discipline: { role: 'discipline' },
    price: { role: 'price' },
    overnight: { role: 'dayPrice', dayTypes: [OVERNIGHT_CODE] },
    [TEMPLATE_LABELS.dropOff.toLowerCase()]: { role: 'dropOff' },
    [TEMPLATE_LABELS.pickUp.toLowerCase()]: { role: 'pickUp' },
  };
  const h = heading.trim().toLowerCase();
  if (fixed[h]) return fixed[h]!;
  const day = dayTypes.find((d) => d.name.trim().toLowerCase() === h);
  if (day) return { role: 'dayPrice', dayTypes: [day.code] };
  const period = /^(.+?)\s*\(\s*(\d{1,3})\s*days?\s*\)$/i.exec(heading.trim());
  if (period && Number(period[2]) >= 1) return { role: 'period', name: period[1]!.trim(), days: Number(period[2]) };
  return null;
}

/**
 * Recognises a sheet laid out as an upload template: a heading row starting
 * "Code" within the first ten rows, every heading one the template uses, and
 * optional Supplier and Supplier status cells above it. Returns its picks, or
 * null when the sheet is not a template.
 */
export function readTemplateSheet(sheet: { name: string; file?: string; rows: Cell[][] }, dayTypes: DayTypeRef[] = []): SheetPicks | null {
  const top = sheet.rows.slice(0, 10);
  const at = top.findIndex((r) => cellText(r?.[0]).toLowerCase() === 'code');
  if (at < 0) return null;
  const columns: ColumnPick[] = [];
  const headings = sheet.rows[at] ?? [];
  for (let i = 0; i < headings.length; i++) {
    const h = cellText(headings[i]);
    if (!h) continue;
    const role = templateRole(h, dayTypes);
    if (!role) return null;
    columns.push({ letter: letterOf(i), role });
  }
  if (!columns.some((c) => c.role.role === 'description') || !columns.some((c) => c.role.role !== 'code' && isPriceRole(c.role.role))) return null;
  const lengths = columns.flatMap((c) => (c.role.role === 'period' ? [c.role.days] : []));
  if (new Set(lengths).size !== lengths.length) return null;
  const labelled = (label: string) => cellText(top.slice(0, at).find((r) => cellText(r?.[0]).toLowerCase() === label.toLowerCase())?.[1]);
  const supplier = labelled(TEMPLATE_LABELS.supplier);
  const status = labelled(TEMPLATE_LABELS.supplierStatus).toLowerCase() === 'signed' ? 'Signed' : 'Quoted';
  return {
    sheet: sheet.name,
    ...(sheet.file !== undefined ? { file: sheet.file } : {}),
    headerRow: at + 1,
    include: true,
    kind: supplier ? 'supplier' : 'client',
    supplier,
    supplierStatus: status,
    columns,
  };
}

// ------------------------------------------------------ picks to a mapping

export const isPriceRole = (k: RoleKind) => k === 'price' || k === 'variant' || ON_MAIN.includes(k);

/** What still needs choosing before a sheet can be previewed, in plain words. */
export function picksProblems(s: SheetPicks): string[] {
  if (!s.include) return [];
  const out: string[] = [];
  const count = (k: RoleKind) => s.columns.filter((c) => c.role.role === k).length;
  if (count('code') !== 1) out.push(count('code') ? 'Pick only one item code column' : 'Pick the item code column');
  if (!s.columns.some((c) => isPriceRole(c.role.role))) out.push('Pick at least one price column');
  for (const k of ['unit', 'discipline', 'tier', 'price'] as const) if (count(k) > 1) out.push(`Pick only one ${COLUMN_ROLE_LABELS[k].toLowerCase()} column`);
  const lengths = s.columns.flatMap((c) => (c.role.role === 'period' ? [c.role.days] : []));
  if (new Set(lengths).size !== lengths.length) out.push('Two hire periods have the same length');
  for (const c of s.columns) {
    if (c.role.role === 'period' && (!c.role.name.trim() || !(c.role.days >= 1))) out.push(`Column ${c.letter}: give the hire period a name and a length in days`);
    if (c.role.role === 'dayPrice' && !c.role.dayTypes.length) out.push(`Column ${c.letter}: choose which days this price is for`);
    if (c.role.role === 'variant' && !c.role.suffix.trim()) out.push(`Column ${c.letter}: give the variant item a code suffix`);
  }
  const suffixes = s.columns.flatMap((c) => (c.role.role === 'variant' ? [c.role.suffix.trim().toUpperCase()] : []));
  if (new Set(suffixes).size !== suffixes.length) out.push('Two variant columns have the same code suffix');
  if (s.kind === 'supplier' && !s.supplier.trim()) out.push('Give the supplier name');
  return out;
}

/**
 * The import mapping for one sheet, as rateCardSheetMappingSchema reads it.
 * The main price comes first; with no plain price column, a one-day hire
 * period is the main price, as the importer expects.
 */
export function sheetMappingFromPicks(s: SheetPicks): Record<string, unknown> {
  const of = (k: RoleKind) => s.columns.filter((c) => c.role.role === k);
  const one = (k: RoleKind) => of(k)[0]?.letter;
  let main = of('price')[0];
  const oneDay = !main ? s.columns.find((c) => c.role.role === 'period' && c.role.days === 1) : undefined;
  if (oneDay) main = oneDay;
  const rates: Record<string, unknown>[] = [];
  const keep = (c: ColumnPick) => Object.fromEntries(Object.entries(c.keep ?? {}).filter(([, v]) => v !== undefined));
  if (main) rates.push({ column: main.letter, ...keep(main) });
  for (const c of s.columns) {
    if (c === main) continue;
    const r = c.role;
    if (r.role === 'variant') rates.push({ column: c.letter, suffix: r.suffix.trim().toUpperCase(), variant: r.name.trim(), ...keep(c) });
    else if (r.role === 'dayPrice') rates.push({ column: c.letter, dayTypes: r.dayTypes, ...keep(c) });
    else if (r.role === 'period') rates.push({ column: c.letter, period: { name: r.name.trim(), days: r.days }, ...keep(c) });
    else if (r.role === 'dropOff' || r.role === 'pickUp') rates.push({ column: c.letter, charge: r.role, ...keep(c) });
    else if (r.role === 'dropOffPickUp') rates.push({ column: c.letter, charge: 'dropOff' }, { column: c.letter, charge: 'pickUp' });
  }
  const unit = one('unit');
  const discipline = one('discipline');
  const tier = one('tier');
  return {
    ...(s.keep ?? {}),
    ...(s.file !== undefined ? { file: s.file } : {}),
    sheet: s.sheet,
    ...(s.label ? { label: s.label } : {}),
    headerRow: s.headerRow,
    kind: s.kind,
    ...(s.kind === 'supplier' ? { supplier: s.supplier.trim(), supplierStatus: s.supplierStatus } : {}),
    columns: { code: one('code'), description: of('description').map((c) => c.letter), ...(unit ? { unit } : {}), ...(discipline ? { discipline } : {}), ...(tier ? { tier } : {}) },
    rates,
  };
}

interface StoredRate {
  column: string;
  suffix?: string;
  variant?: string;
  dayTypes?: string[];
  period?: { name: string; days: number };
  charge?: 'dropOff' | 'pickUp';
  orColumn?: string;
  onlyIfDifferent?: boolean;
  unit?: string;
  fallbackMarginKey?: string;
}
interface StoredSheet {
  sheet: string;
  file?: string;
  label?: string;
  headerRow: number;
  kind?: 'client' | 'supplier';
  supplier?: string;
  supplierStatus?: 'Quoted' | 'Signed';
  columns: { code: string; description?: string | string[]; unit?: string; discipline?: string; share?: string; tier?: string };
  rates: StoredRate[];
  [k: string]: unknown;
}

/**
 * Picks for a stored mapping's sheet, so a card mapped before opens in the
 * column picker. Settings the picker does not show are kept. Null when the
 * sheet uses a column for two things the picker cannot show together.
 */
export function picksFromSheetMapping(m: StoredSheet, letters: string[]): SheetPicks | null {
  const roles = new Map<string, ColumnPick>();
  const put = (letter: string | undefined, role: ColumnRole, keep?: PriceColumnKeep) => {
    if (!letter) return true;
    const L = letter.toUpperCase();
    const had = roles.get(L);
    if (had) {
      const pair = new Set([had.role.role, role.role]);
      if (pair.has('dropOff') && pair.has('pickUp') && pair.size === 2) {
        roles.set(L, { letter: L, role: { role: 'dropOffPickUp' } });
        return true;
      }
      return false;
    }
    roles.set(L, { letter: L, role, ...(keep && Object.values(keep).some((v) => v !== undefined) ? { keep } : {}) });
    return true;
  };
  const c = m.columns;
  if (c.share) return null;
  const descriptions = c.description === undefined ? [] : Array.isArray(c.description) ? c.description : [c.description];
  let ok = put(c.code, { role: 'code' }) && descriptions.every((d) => put(d, { role: 'description' })) && put(c.unit, { role: 'unit' }) && put(c.discipline, { role: 'discipline' }) && put(c.tier, { role: 'tier' });
  let mainSeen = false;
  for (const r of m.rates) {
    const keep: PriceColumnKeep = { orColumn: r.orColumn, onlyIfDifferent: r.onlyIfDifferent || undefined, unit: r.unit, fallbackMarginKey: r.fallbackMarginKey };
    let role: ColumnRole;
    if (r.dayTypes?.length) role = { role: 'dayPrice', dayTypes: r.dayTypes };
    else if (r.period) role = { role: 'period', name: r.period.name, days: r.period.days };
    else if (r.charge) role = { role: r.charge };
    else if (r.suffix) role = { role: 'variant', name: r.variant ?? '', suffix: r.suffix };
    else if (!mainSeen) {
      role = { role: 'price' };
      mainSeen = true;
    } else return null;
    ok = ok && put(r.column, role, keep);
  }
  if (!ok) return null;
  const { sheet, file, label, headerRow, kind, supplier, supplierStatus, columns: _c, rates: _r, ...rest } = m;
  const all = [...new Set([...letters.map((l) => l.toUpperCase()), ...roles.keys()])];
  return {
    sheet,
    ...(file !== undefined ? { file } : {}),
    ...(label ? { label } : {}),
    headerRow,
    include: true,
    kind: kind ?? 'client',
    supplier: supplier ?? '',
    supplierStatus: supplierStatus ?? 'Quoted',
    columns: all.map((l) => roles.get(l) ?? { letter: l, role: { role: 'ignore' } }),
    ...(Object.keys(rest).length ? { keep: rest } : {}),
  };
}

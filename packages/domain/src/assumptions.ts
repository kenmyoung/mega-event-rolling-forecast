// Assumptions: the named figures other records point at. Each has a purpose
// from a fixed list, which says where it may be used and how its value reads.
// Nothing here is specific to one program.

import { z } from 'zod';

/** Where a version stands. One Active and one Proposed at most per assumption. */
export const ASSUMPTION_STATUSES = ['Active', 'Proposed', 'Superseded', 'Retired'] as const;
export type AssumptionStatus = (typeof ASSUMPTION_STATUSES)[number];

/** How a value is typed and read. A Percentage is stored as a fraction (0.25 for 25%); Money is in the program's currency. */
export const VALUE_TYPES = ['Percentage', 'Money', 'Number'] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** What an assumption is for. A field that picks an assumption offers only those with its purpose. */
export const ASSUMPTION_PURPOSES = ['Revenue estimate', 'Margin', 'Labor uplift', 'Team cost rate', 'Unit cost', 'Other'] as const;
export type AssumptionPurpose = (typeof ASSUMPTION_PURPOSES)[number];

/** The value type each purpose fixes. Other leaves it to the person. */
export const PURPOSE_VALUE_TYPE: Record<AssumptionPurpose, ValueType | null> = {
  'Revenue estimate': 'Money',
  Margin: 'Percentage',
  'Labor uplift': 'Percentage',
  'Team cost rate': 'Percentage',
  'Unit cost': 'Money',
  Other: null,
};

export const PURPOSE_HINTS: Record<AssumptionPurpose, string> = {
  'Revenue estimate': "A forecast line's revenue while it has no quantities",
  Margin: 'The margin on a forecast line or a catalog item with no supplier cost',
  'Labor uplift': 'The uplift for a day type or a shift where a rate has no price for it',
  'Team cost rate': 'Benefits, bonus, or a one-time team cost based on salary',
  'Unit cost': 'The cost of one unit on an expense row, or a one-time team cost per person',
  Other: 'A figure kept on record that no calculation reads',
};

/** The fields that pick an assumption, and the purpose each one takes. */
export const ASSUMPTION_USES = {
  lineRevenue: { purpose: 'Revenue estimate', as: 'a revenue estimate' },
  lineMargin: { purpose: 'Margin', as: 'a margin' },
  fallbackMargin: { purpose: 'Margin', as: 'an estimated cost margin' },
  uplift: { purpose: 'Labor uplift', as: 'a labor uplift' },
  teamRate: { purpose: 'Team cost rate', as: 'a benefits or bonus rate' },
  oneTimeSalary: { purpose: 'Team cost rate', as: 'a one-time cost based on salary' },
  oneTimePerPerson: { purpose: 'Unit cost', as: 'a one-time cost per person' },
  expenseUnitCost: { purpose: 'Unit cost', as: 'a unit cost' },
} as const satisfies Record<string, { purpose: AssumptionPurpose; as: string }>;
export type AssumptionUse = keyof typeof ASSUMPTION_USES;

/** How many records use an assumption through each field. */
export type AssumptionUseCounts = Record<AssumptionUse, number>;
export const NO_ASSUMPTION_USES: AssumptionUseCounts = { lineRevenue: 0, lineMargin: 0, fallbackMargin: 0, uplift: 0, teamRate: 0, oneTimeSalary: 0, oneTimePerPerson: 0, expenseUnitCost: 0 };

const USE_NOUNS: Record<AssumptionUse, [string, string]> = {
  lineRevenue: ['line as a revenue estimate', 'lines as a revenue estimate'],
  lineMargin: ['line as a margin', 'lines as a margin'],
  fallbackMargin: ['catalog item as its estimated cost margin', 'catalog items as their estimated cost margin'],
  uplift: ['day type or shift uplift', 'day type or shift uplifts'],
  teamRate: ['team position', 'team positions'],
  oneTimeSalary: ['one-time team cost based on salary', 'one-time team costs based on salary'],
  oneTimePerPerson: ['one-time team cost per person', 'one-time team costs per person'],
  expenseUnitCost: ['expense cost row', 'expense cost rows'],
};

/** "2 lines as a revenue estimate, 1 team position", or '' when nothing uses it. Pass uses to describe only those. */
export function describeAssumptionUse(u: AssumptionUseCounts | undefined, uses: readonly AssumptionUse[] = Object.keys(USE_NOUNS) as AssumptionUse[]): string {
  if (!u) return '';
  return uses
    .filter((k) => u[k] > 0)
    .map((k) => `${u[k]} ${USE_NOUNS[k][u[k] === 1 ? 0 : 1]}`)
    .join(', ');
}

/** How many records use it in all. */
export const assumptionUseTotal = (u: AssumptionUseCounts | undefined) => (u ? Object.values(u).reduce((a, b) => a + b, 0) : 0);

/** The fields that use an assumption for something other than its purpose. Only data from before purposes can have any. */
export function assumptionMisuses(purpose: AssumptionPurpose, u: AssumptionUseCounts | undefined): AssumptionUse[] {
  if (!u) return [];
  return (Object.keys(ASSUMPTION_USES) as AssumptionUse[]).filter((k) => u[k] > 0 && ASSUMPTION_USES[k].purpose !== purpose);
}

/** The value type an assumption has: its purpose's, or the chosen one for Other. */
export function valueTypeFor(purpose: AssumptionPurpose, chosen?: ValueType | null): ValueType | null {
  return PURPOSE_VALUE_TYPE[purpose] ?? chosen ?? null;
}

/** Why a value can't be taken for this purpose, or null when it can. Values are as stored (a percentage as a fraction). */
export function valueProblem(purpose: AssumptionPurpose, value: number): string | null {
  if (!Number.isFinite(value)) return 'Give a number';
  if (purpose === 'Margin') return value < 1 ? null : 'A margin must be below 100%';
  if (purpose === 'Other') return null;
  return value >= 0 ? null : `A ${purpose.toLowerCase()} can't be below zero`;
}

/** The key the app gives the nth assumption of a program: A-001, A-002, … */
export const assumptionKey = (n: number) => `A-${String(n).padStart(3, '0')}`;
/** The number in a generated key, or 0 for a key from before keys were generated. */
export const assumptionKeyNumber = (key: string) => {
  const m = /^A-(\d+)$/i.exec(key.trim());
  return m ? Number(m[1]) : 0;
};

/** What an old free-text unit says about the value: "%" a percentage, a currency code money, anything else a number. */
export function valueTypeOfUnit(unit: string): ValueType {
  const u = unit.trim();
  if (u === '%') return 'Percentage';
  return /^[A-Z]{3}$/.test(u) ? 'Money' : 'Number';
}

/** The purpose an old free-text driver type most likely meant. Used only for data loaded with one. */
export function purposeOfDriverType(driverType: string): AssumptionPurpose {
  const d = driverType.trim().toLowerCase();
  const exact = ASSUMPTION_PURPOSES.find((p) => p.toLowerCase() === d);
  if (exact) return exact;
  if (/margin/.test(d)) return 'Margin';
  if (/revenue/.test(d)) return 'Revenue estimate';
  if (/uplift/.test(d)) return 'Labor uplift';
  if (/benefit|bonus/.test(d)) return 'Team cost rate';
  if (/cost/.test(d)) return 'Unit cost';
  return 'Other';
}

// ---- Requests ----

const note = z.string().trim().max(1000).default('');
const key = z.string().trim().min(1).max(64);
const description = z.string().trim().min(1, 'Give a description').max(500);
export const ASSUMPTION_PASTE_MAX = 200;

const newAssumption = {
  description,
  purpose: z.enum(ASSUMPTION_PURPOSES),
  /** Only read when the purpose is Other. */
  valueType: z.enum(VALUE_TYPES).optional(),
  /** A value of the Units list: what a money or number value is per. */
  perUnitId: z.string().uuid().nullable().optional(),
  value: z.number().finite(),
};
const checked = <T extends { purpose: AssumptionPurpose; valueType?: ValueType; value: number; perUnitId?: string | null }>(a: T, ctx: z.RefinementCtx) => {
  const type = valueTypeFor(a.purpose, a.valueType);
  if (!type) ctx.addIssue({ code: 'custom', path: ['valueType'], message: 'Choose how the value is read: Percentage, Money or Number' });
  const problem = valueProblem(a.purpose, a.value);
  if (problem) ctx.addIssue({ code: 'custom', path: ['value'], message: problem });
  if (a.perUnitId && type === 'Percentage') ctx.addIssue({ code: 'custom', path: ['perUnitId'], message: 'A percentage is not per unit' });
};

/** A new assumption. The app gives it its key. Its first version is Active when its creator may adopt, otherwise Proposed. */
export const assumptionCreateSchema = z.object({ ...newAssumption, ownerId: z.string().uuid().optional(), note }).superRefine(checked);

/** Several new assumptions at once, owned by the person adding them. */
export const assumptionBulkSchema = z.object({
  items: z.array(z.object(newAssumption).superRefine(checked)).min(1).max(ASSUMPTION_PASTE_MAX),
  note,
});

/** Propose new values. An open proposal for the same assumption is replaced. */
export const assumptionProposalSchema = z.object({
  note,
  items: z
    .array(z.object({ key, value: z.number().finite() }))
    .min(1)
    .max(2000)
    .refine((l) => new Set(l.map((i) => i.key)).size === l.length, 'Each assumption can appear only once'),
});

/**
 * Change what does not go through a proposal. Description and owner can
 * always change. Purpose, value type and per-unit only while nothing uses
 * the assumption, because they change what a record that points at it means.
 */
export const assumptionDetailsSchema = z
  .object({
    description: description.optional(),
    ownerId: z.string().uuid().optional(),
    purpose: z.enum(ASSUMPTION_PURPOSES).optional(),
    valueType: z.enum(VALUE_TYPES).optional(),
    perUnitId: z.string().uuid().nullable().optional(),
    note,
  })
  .refine((d) => Object.entries(d).some(([k, v]) => k !== 'note' && v !== undefined), 'Nothing to change');

/** Retire an assumption, or bring a retired one back. A reason is required. */
export const assumptionRetireSchema = z.object({ note: z.string().trim().min(1, 'Give a reason').max(1000) });

/** Adopt or discard open proposals. Omit keys for every open proposal. */
export const assumptionSelectionSchema = z.object({ note, keys: z.array(key).min(1).max(2000).optional() });

// ---- Pasting several ----

export interface PastedAssumption {
  line: number;
  description: string;
  purpose: AssumptionPurpose | null;
  valueType: ValueType | null;
  /** As stored: a percentage as a fraction. Null when it could not be read. */
  value: number | null;
  problem: string | null;
}

/** Splits a comma row, keeping a quoted cell ("250,000") and a value typed with thousands separators (250,000) whole. */
function commaCells(raw: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  while (cells.length > 3 && /^(\d{3})+(\.\d+)?%?$/.test(cells.at(-1)!) && /^[$€£]?\s*-?\d{1,3}$/.test(cells.at(-2)!)) {
    const last = cells.pop()!;
    cells[cells.length - 1] += last;
  }
  return cells;
}

/**
 * Reads pasted rows, one assumption per line: description, purpose, value.
 * Columns are tabs (as copied from a spreadsheet) or commas; with commas the
 * last two are the purpose and the value, so a description may hold commas,
 * and so may a value (250,000).
 * A percentage is typed as 25 or 25%. For Other, a value with % is a
 * percentage and anything else a number.
 */
export function parsePastedAssumptions(text: string): PastedAssumption[] {
  const out: PastedAssumption[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = raw.includes('\t') ? raw.split('\t') : commaCells(raw);
    const fail = (problem: string, description = raw.trim()): PastedAssumption => ({ line: i + 1, description, purpose: null, valueType: null, value: null, problem });
    if (cells.length < 3) return void out.push(fail('Give a description, a purpose and a value'));
    const valueText = cells.at(-1)!.trim();
    const purposeText = cells.at(-2)!.trim();
    const desc = cells.slice(0, -2).join(raw.includes('\t') ? ' ' : ', ').trim();
    if (!desc) return void out.push(fail('Give a description', ''));
    const purpose = ASSUMPTION_PURPOSES.find((p) => p.toLowerCase() === purposeText.toLowerCase()) ?? null;
    if (!purpose) return void out.push(fail(`"${purposeText}" is not a purpose. Use one of: ${ASSUMPTION_PURPOSES.join(', ')}`, desc));
    const valueType = PURPOSE_VALUE_TYPE[purpose] ?? (valueText.includes('%') ? 'Percentage' : 'Number');
    const n = Number(valueText.replace(/[\s,%$€£]/g, ''));
    if (valueText.replace(/[\s%$€£]/g, '') === '' || !Number.isFinite(n)) return void out.push({ ...fail(`"${valueText}" is not a number`, desc), purpose, valueType });
    const value = valueType === 'Percentage' ? n / 100 : n;
    out.push({ line: i + 1, description: desc, purpose, valueType, value, problem: valueProblem(purpose, value) });
  });
  return out;
}

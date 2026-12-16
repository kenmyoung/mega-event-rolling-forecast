// Forecast line and quantity row rules shared by the API and the web app. Pure: no I/O.

import { LINE_DESCRIPTION_MAX } from './line-limits.js';
import { COMMERCIAL_MODELS } from './schemas.js';

/**
 * The shape of a quantity row. A row has no type of its own: the pricing
 * model of its catalog item gives it. A Labor item makes a row of crew and
 * days, a Rental item one of units and days, and an item priced per unit, or
 * a mix, a plain quantity.
 */
export const ROW_SHAPES = ['labor', 'rental', 'quantity'] as const;
export type RowShape = (typeof ROW_SHAPES)[number];

export function rowShape(pricing: string | null | undefined): RowShape {
  return pricing === 'Labor' ? 'labor' : pricing === 'Rental' ? 'rental' : 'quantity';
}

/** What a group of rows is called: the pricing model its items share. */
export const ROW_SHAPE_LABELS: Record<RowShape, string> = { labor: 'Labor', rental: 'Rental', quantity: 'Per unit' };

/** The code the app gives the nth line of a program: L-001, L-002, … */
export const lineCode = (n: number) => `L-${String(n).padStart(3, '0')}`;
/** The number in a generated code, or 0 for a code that came from somewhere else. */
export const lineCodeNumber = (code: string) => {
  const m = /^L-(\d+)$/i.exec(code.trim());
  return m ? Number(m[1]) : 0;
};

/** A line's code with its description, as a heading shows it. */
export const lineTitle = (l: { code: string; description?: string | null }) => (l.description ? `${l.code} · ${l.description}` : l.code);

export { LINE_DESCRIPTION_MAX, LINE_PASTE_MAX } from './line-limits.js';

export type CommercialModel = (typeof COMMERCIAL_MODELS)[number];

export interface PastedLine {
  line: number;
  description: string;
  /** The venue's code as the program spells it, or '' for the program-wide venue (Expense lines only). */
  venue: string;
  workstream: string;
  model: CommercialModel;
  revenueCategory: string;
  expenseCategory: string;
  startMonth: string;
  endMonth: string;
  problem: string | null;
}

export const LINE_PASTE_COLUMNS = ['Description', 'Venue code', 'Workstream', 'Commercial model', 'Revenue category', 'Expense category', 'Start month', 'End month'] as const;

const key = (v: string) => v.trim().toLowerCase();
const MONTH = /^\d{4}-\d{2}$/;

/**
 * Reads pasted rows, one line per row, in the order of LINE_PASTE_COLUMNS.
 * Columns are tabs (as copied from a spreadsheet) or, when a row has no tab,
 * commas. The months and any empty cells at the end can be left off. A blank
 * commercial model means Rate card. Each row is checked against what the
 * program has: the venue by its code, and the workstream and categories by
 * their names in the lists, ignoring capitals. Retired values are not offered.
 */
export function parsePastedLines(
  text: string,
  have: { venues: readonly string[]; workstreams: readonly string[]; revenueCategories: readonly string[]; expenseCategories: readonly string[] },
): PastedLine[] {
  const venues = new Map(have.venues.map((v) => [key(v), v]));
  const workstreams = new Map(have.workstreams.map((v) => [key(v), v]));
  const revenue = new Map(have.revenueCategories.map((v) => [key(v), v]));
  const expense = new Map(have.expenseCategories.map((v) => [key(v), v]));
  const models = new Map(COMMERCIAL_MODELS.map((m) => [key(m), m]));
  const out: PastedLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = (raw.includes('\t') ? raw.split('\t') : raw.split(',')).map((c) => c.trim());
    const [description = '', venue = '', workstream = '', modelText = '', revenueCategory = '', expenseCategory = '', startMonth = '', endMonth = ''] = cells;
    const model = models.get(key(modelText || 'Rate card'));
    const row = (problem: string | null): PastedLine => ({
      line: i + 1,
      description,
      venue: venues.get(key(venue)) ?? venue,
      workstream: workstreams.get(key(workstream)) ?? workstream,
      model: model ?? 'Rate card',
      revenueCategory: revenue.get(key(revenueCategory)) ?? revenueCategory,
      expenseCategory: expense.get(key(expenseCategory)) ?? expenseCategory,
      startMonth,
      endMonth,
      problem,
    });
    const fail = (problem: string) => void out.push(row(problem));
    if (cells.length > LINE_PASTE_COLUMNS.length) return fail(`There are ${cells.length} columns; a row has at most ${LINE_PASTE_COLUMNS.length}`);
    if (description.length > LINE_DESCRIPTION_MAX) return fail(`The description is longer than ${LINE_DESCRIPTION_MAX} characters`);
    if (!model) return fail(`"${modelText}" is not a commercial model: use ${COMMERCIAL_MODELS.join(', ')}`);
    if (!venue && model !== 'Expense') return fail('Give a venue code');
    if (venue && !venues.has(key(venue))) return fail(`No venue has the code ${venue}`);
    if (!workstream) return fail('Give a workstream');
    if (!workstreams.has(key(workstream))) return fail(`"${workstream}" is not in the Workstreams list`);
    if (model === 'Expense') {
      if (revenueCategory) return fail('An Expense line has no revenue category');
      if (!expenseCategory) return fail('An Expense line needs an expense category');
    } else if (!revenueCategory) return fail(`A ${model} line needs a revenue category`);
    if (revenueCategory && !revenue.has(key(revenueCategory))) return fail(`"${revenueCategory}" is not in the Revenue categories list`);
    if (expenseCategory && !expense.has(key(expenseCategory))) return fail(`"${expenseCategory}" is not in the Expense categories list`);
    for (const m of [startMonth, endMonth]) if (m && !MONTH.test(m)) return fail(`"${m}" is not a month: use YYYY-MM`);
    if (startMonth && endMonth && startMonth > endMonth) return fail('The end month is before the start month');
    out.push(row(null));
  });
  return out;
}

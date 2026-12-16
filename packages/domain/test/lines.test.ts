import { describe, expect, it } from 'vitest';
import { lineCode, lineCodeNumber, lineCreateSchema, lineTitle, parsePastedLines, quantityRowSchema, quantityRowUpdateSchema, rowShape } from '../src/index.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('forecast lines', () => {
  it('gives a row its shape from the pricing model of its item', () => {
    expect(rowShape('Labor')).toBe('labor');
    expect(rowShape('Rental')).toBe('rental');
    expect(rowShape('Unit')).toBe('quantity');
    // A mix, or a row whose old code matched nothing, is a plain quantity.
    expect(rowShape(null)).toBe('quantity');
  });

  it('numbers line codes and reads the number back', () => {
    expect(lineCode(1)).toBe('L-001');
    expect(lineCode(1234)).toBe('L-1234');
    expect(lineCodeNumber('L-041')).toBe(41);
    expect(lineCodeNumber(' l-7 ')).toBe(7);
    expect(lineCodeNumber('SIGNAGE-1')).toBe(0);
    expect(lineTitle({ code: 'L-001', description: 'Wayfinding' })).toBe('L-001 · Wayfinding');
    expect(lineTitle({ code: 'L-001', description: '' })).toBe('L-001');
  });

  it('asks each commercial model for the category it needs', () => {
    const base = { workstreamId: ID(1), venueId: ID(2) };
    const problem = (extra: object) => {
      const r = lineCreateSchema.safeParse({ ...base, ...extra });
      return r.success ? null : r.error.issues[0]!.message;
    };
    expect(problem({ revenueCategoryId: ID(3) })).toBeNull();
    expect(problem({})).toBe('Pick a revenue category');
    expect(problem({ model: 'Fixed', revenueCategoryId: ID(3), expenseCategoryId: ID(4) })).toBeNull();
    expect(problem({ model: 'Expense', expenseCategoryId: ID(4), venueId: null })).toBeNull();
    expect(problem({ model: 'Expense' })).toBe('Pick an expense category');
    expect(problem({ model: 'Expense', expenseCategoryId: ID(4), revenueCategoryId: ID(3) })).toBe('An Expense line has no revenue category');
    expect(problem({ model: 'Expense', expenseCategoryId: ID(4), revenueAssumptionKey: 'A-001' })).toMatch(/takes no revenue assumption/);
    expect(problem({ revenueCategoryId: ID(3), venueId: null })).toBe('Pick a venue');
    // A line's code is given by the app, so one that is sent is not read.
    expect(lineCreateSchema.parse({ ...base, revenueCategoryId: ID(3), code: 'MINE' })).not.toHaveProperty('code');
  });

  it('takes a row for an item or a mix, never both, and starts it as an allowance', () => {
    expect(quantityRowSchema.parse({ itemId: ID(1), quantity: 5 })).toMatchObject({ tier: 'Allowance', billable: true, windowId: null, phaseId: null });
    expect(quantityRowSchema.safeParse({ quantity: 5 }).success).toBe(false);
    expect(quantityRowSchema.safeParse({ itemId: ID(1), mixId: ID(2), quantity: 5 }).success).toBe(false);
    // The old per-row uplift is no longer entered; an old row's can only be cleared.
    expect(quantityRowSchema.parse({ itemId: ID(1), crew: 2, days: 3, uplift: 0.25 })).not.toHaveProperty('uplift');
    expect(quantityRowUpdateSchema.safeParse({ version: 1, uplift: 0.25 }).success).toBe(false);
    expect(quantityRowUpdateSchema.safeParse({ version: 1, uplift: 0 }).success).toBe(true);
  });
});

describe('pasting several lines', () => {
  const have = { venues: ['V1', 'V2'], workstreams: ['Signage', 'Operations'], revenueCategories: ['Print'], expenseCategories: ['Travel'] };
  const parse = (text: string) => parsePastedLines(text, have);

  it('reads tab and comma rows and spells names as the lists do', () => {
    const rows = parse('Concourse banners\tv1\tsignage\tFixed\tprint\t\t2030-01\t2030-06\n\nCrew flights,,operations,expense,,travel');
    expect(rows).toEqual([
      { line: 1, description: 'Concourse banners', venue: 'V1', workstream: 'Signage', model: 'Fixed', revenueCategory: 'Print', expenseCategory: '', startMonth: '2030-01', endMonth: '2030-06', problem: null },
      { line: 3, description: 'Crew flights', venue: '', workstream: 'Operations', model: 'Expense', revenueCategory: '', expenseCategory: 'Travel', startMonth: '', endMonth: '', problem: null },
    ]);
    // A blank commercial model is Rate card, and a description can be left empty.
    expect(parse('\tV2\tSignage\t\tPrint')[0]).toMatchObject({ description: '', model: 'Rate card', problem: null });
  });

  it('says what is wrong with a row', () => {
    const problem = (text: string) => parse(text)[0]!.problem;
    expect(problem('A\t\tSignage\t\tPrint')).toBe('Give a venue code');
    expect(problem('A\tV9\tSignage\t\tPrint')).toBe('No venue has the code V9');
    expect(problem('A\tV1\t\t\tPrint')).toBe('Give a workstream');
    expect(problem('A\tV1\tCatering\t\tPrint')).toBe('"Catering" is not in the Workstreams list');
    expect(problem('A\tV1\tSignage\tLump sum\tPrint')).toMatch(/is not a commercial model/);
    expect(problem('A\tV1\tSignage')).toBe('A Rate card line needs a revenue category');
    expect(problem('A\tV1\tSignage\t\tBanners')).toBe('"Banners" is not in the Revenue categories list');
    expect(problem('A\tV1\tSignage\tExpense\tPrint\tTravel')).toBe('An Expense line has no revenue category');
    expect(problem('A\tV1\tSignage\tExpense')).toBe('An Expense line needs an expense category');
    expect(problem('A\tV1\tSignage\t\tPrint\tHotels')).toBe('"Hotels" is not in the Expense categories list');
    expect(problem('A\tV1\tSignage\t\tPrint\t\tJune')).toBe('"June" is not a month: use YYYY-MM');
    expect(problem('A\tV1\tSignage\t\tPrint\t\t2030-06\t2030-01')).toBe('The end month is before the start month');
    expect(problem(`${'x'.repeat(121)}\tV1\tSignage\t\tPrint`)).toBe('The description is longer than 120 characters');
    expect(problem('A\tV1\tSignage\t\tPrint\t\t\t\textra')).toMatch(/at most 8/);
  });
});

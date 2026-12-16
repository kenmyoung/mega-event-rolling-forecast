import { describe, expect, it } from 'vitest';
import {
  ASSUMPTION_PURPOSES, ASSUMPTION_USES, assumptionBulkSchema, assumptionCreateSchema, assumptionDetailsSchema, assumptionKey, assumptionKeyNumber, assumptionMisuses, assumptionUseTotal,
  describeAssumptionUse, NO_ASSUMPTION_USES, parsePastedAssumptions, PURPOSE_VALUE_TYPE, purposeOfDriverType, valueProblem, valueTypeFor, valueTypeOfUnit,
} from '../src/index.js';

describe('assumption purposes', () => {
  it('fix the value type for every purpose but Other', () => {
    expect(ASSUMPTION_PURPOSES.filter((p) => PURPOSE_VALUE_TYPE[p] === null)).toEqual(['Other']);
    expect(valueTypeFor('Margin', 'Money')).toBe('Percentage');
    expect(valueTypeFor('Other', 'Money')).toBe('Money');
    expect(valueTypeFor('Other')).toBeNull();
  });

  it('give every field that picks an assumption one purpose', () => {
    expect(Object.fromEntries(Object.entries(ASSUMPTION_USES).map(([k, v]) => [k, v.purpose]))).toEqual({
      lineRevenue: 'Revenue estimate', lineMargin: 'Margin', fallbackMargin: 'Margin', uplift: 'Labor uplift', teamRate: 'Team cost rate',
      oneTimeSalary: 'Team cost rate', oneTimePerPerson: 'Unit cost', expenseUnitCost: 'Unit cost',
    });
  });

  it('limit values: a margin below 100%, the rest zero or more, Other anything', () => {
    expect(valueProblem('Margin', 0.99)).toBeNull();
    expect(valueProblem('Margin', -0.1)).toBeNull();
    expect(valueProblem('Margin', 1)).toMatch(/below 100%/);
    for (const p of ['Revenue estimate', 'Labor uplift', 'Team cost rate', 'Unit cost'] as const) {
      expect(valueProblem(p, 0)).toBeNull();
      expect(valueProblem(p, -0.01)).toMatch(/below zero/);
    }
    expect(valueProblem('Other', -5)).toBeNull();
    expect(valueProblem('Other', Number.NaN)).toBeTruthy();
  });
});

describe('assumption keys', () => {
  it('are numbered by the app, and older keys count as zero', () => {
    expect(assumptionKey(1)).toBe('A-001');
    expect(assumptionKey(1234)).toBe('A-1234');
    expect(assumptionKeyNumber('A-017')).toBe(17);
    expect(assumptionKeyNumber('M-PRINT')).toBe(0);
    expect(assumptionKeyNumber('A-01B')).toBe(0);
  });
});

describe('what uses an assumption', () => {
  const uses = { ...NO_ASSUMPTION_USES, lineRevenue: 2, teamRate: 1, uplift: 1 };
  it('reads in words', () => {
    expect(describeAssumptionUse(NO_ASSUMPTION_USES)).toBe('');
    expect(describeAssumptionUse(uses)).toBe('2 lines as a revenue estimate, 1 day type or overnight uplift, 1 team position');
    expect(assumptionUseTotal(uses)).toBe(4);
  });
  it('names the uses a purpose does not cover', () => {
    expect(assumptionMisuses('Revenue estimate', uses)).toEqual(['uplift', 'teamRate']);
    expect(assumptionMisuses('Margin', NO_ASSUMPTION_USES)).toEqual([]);
    expect(describeAssumptionUse(uses, assumptionMisuses('Labor uplift', uses))).toBe('2 lines as a revenue estimate, 1 team position');
  });
});

describe('assumptions from before purposes', () => {
  it('read a value type from the old unit and a purpose from the old driver type', () => {
    expect([valueTypeOfUnit('%'), valueTypeOfUnit('USD'), valueTypeOfUnit('days'), valueTypeOfUnit('')]).toEqual(['Percentage', 'Money', 'Number', 'Number']);
    expect(['Margin %', 'Revenue $', 'labor uplift', 'Benefits', 'Unit cost', 'Policy', ''].map(purposeOfDriverType)).toEqual(['Margin', 'Revenue estimate', 'Labor uplift', 'Team cost rate', 'Unit cost', 'Other', 'Other']);
  });
});

describe('assumption requests', () => {
  it('need a description, a listed purpose, a value the purpose takes, and a value type for Other', () => {
    const ok = { description: 'Print margin', purpose: 'Margin', value: 0.35 };
    expect(assumptionCreateSchema.safeParse(ok).success).toBe(true);
    expect(assumptionCreateSchema.safeParse({ ...ok, description: ' ' }).success).toBe(false);
    expect(assumptionCreateSchema.safeParse({ ...ok, purpose: 'Margin %' }).success).toBe(false);
    expect(assumptionCreateSchema.safeParse({ ...ok, value: 1 }).success).toBe(false);
    expect(assumptionCreateSchema.safeParse({ ...ok, perUnitId: '2f1c7c1e-58a0-4c8a-9a39-2a8f0a5b9b11' }).success).toBe(false);
    expect(assumptionCreateSchema.safeParse({ description: 'Cap', purpose: 'Other', value: 4 }).success).toBe(false);
    expect(assumptionCreateSchema.safeParse({ description: 'Cap', purpose: 'Other', valueType: 'Number', value: 4 }).success).toBe(true);
    // A key or a confidence someone sends is dropped: the app gives the key, and confidence is not kept.
    expect(assumptionCreateSchema.parse({ ...ok, key: 'MINE', confidence: '50%' })).not.toHaveProperty('key');
    expect(assumptionBulkSchema.safeParse({ items: [] }).success).toBe(false);
    expect(assumptionDetailsSchema.safeParse({ note: 'x' }).success).toBe(false);
    expect(assumptionDetailsSchema.safeParse({ perUnitId: null }).success).toBe(true);
  });
});

describe('pasting several assumptions', () => {
  it('reads tab or comma rows: description, purpose, value', () => {
    const rows = parsePastedAssumptions('Print margin\tMargin\t35%\n\nVenue dressing, north and south, revenue estimate, "250,000"\nStage build, Revenue estimate, 1,250,000\nLaptop,Unit cost,$1 400\nHeadcount cap,Other,12\nShare,Other,40%');
    expect(rows.map((r) => [r.line, r.description, r.purpose, r.valueType, r.value, r.problem])).toEqual([
      [1, 'Print margin', 'Margin', 'Percentage', 0.35, null],
      [3, 'Venue dressing, north and south', 'Revenue estimate', 'Money', 250000, null],
      [4, 'Stage build', 'Revenue estimate', 'Money', 1250000, null],
      [5, 'Laptop', 'Unit cost', 'Money', 1400, null],
      [6, 'Headcount cap', 'Other', 'Number', 12, null],
      [7, 'Share', 'Other', 'Percentage', 0.4, null],
    ]);
  });

  it('says what is wrong with a line', () => {
    const problems = parsePastedAssumptions('Just a description\nToo high, Margin, 120\nNo such, Markup, 10\n, Margin, 10\nNegative, Unit cost, -4').map((r) => r.problem);
    expect(problems[0]).toMatch(/description, a purpose and a value/);
    expect(problems[1]).toMatch(/below 100%/);
    expect(problems[2]).toMatch(/"Markup" is not a purpose/);
    expect(problems[3]).toMatch(/description/);
    expect(problems[4]).toMatch(/below zero/);
  });
});

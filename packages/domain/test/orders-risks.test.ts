import { describe, expect, it } from 'vitest';
import {
  commitmentCreateSchema,
  drawdownNumber,
  drawdownNumberOf,
  numberKey,
  parsePastedRisks,
  purchaseOrderCreateSchema,
  purchaseOrderUpdateSchema,
  riskCode,
  riskCodeNumber,
  riskCreateSchema,
  suggestedRevenueCovered,
} from '../src/index.js';

const id = '00000000-0000-4000-8000-000000000001';

describe('suggested revenue covered', () => {
  it('is the amount divided by one minus the margin', () => {
    expect(suggestedRevenueCovered(6000, 0.4, 50000)).toBe(10000);
    expect(suggestedRevenueCovered(1000, 0.3, 50000)).toBe(1428.57);
  });
  it('is never more than the line revenue', () => {
    expect(suggestedRevenueCovered(6000, 0.4, 7500)).toBe(7500);
    expect(suggestedRevenueCovered(6000, 0.4, 0)).toBe(0);
    expect(suggestedRevenueCovered(6000, 0.4, -5)).toBe(0);
  });
  it('covers all the revenue when the margin leaves no cost, and nothing for a credit', () => {
    expect(suggestedRevenueCovered(6000, 1, 9000)).toBe(9000);
    expect(suggestedRevenueCovered(0, 0.4, 9000)).toBe(0);
    expect(suggestedRevenueCovered(-50, 0.4, 9000)).toBe(0);
  });
});

describe('generated keys', () => {
  it('numbers risks R-001 and up and reads the number back', () => {
    expect(riskCode(1)).toBe('R-001');
    expect(riskCode(1234)).toBe('R-1234');
    expect(riskCodeNumber('r-012')).toBe(12);
    expect(riskCodeNumber('WEATHER')).toBe(0);
  });
  it('numbers drawdowns D-001 and up', () => {
    expect(drawdownNumber(7)).toBe('D-007');
    expect(drawdownNumberOf(' D-007 ')).toBe(7);
    expect(drawdownNumberOf('R-007')).toBe(0);
  });
  it('compares typed numbers ignoring capitals and end spaces', () => {
    expect(numberKey('  Po-10A ')).toBe(numberKey('PO-10a'));
  });
});

describe('record schemas', () => {
  it('needs a supplier on a new purchase order and lets its number be corrected', () => {
    expect(purchaseOrderCreateSchema.safeParse({ poNumber: 'PO-1', lineId: id, amount: 10 }).success).toBe(false);
    expect(purchaseOrderCreateSchema.parse({ poNumber: 'PO-1', supplierId: id, lineId: id, amount: 10 })).toMatchObject({ status: 'Open', sellValueCovered: 0, description: '' });
    expect(purchaseOrderCreateSchema.safeParse({ poNumber: 'PO-1', supplierId: id, lineId: id, amount: 10, description: 'x'.repeat(121) }).success).toBe(false);
    expect(purchaseOrderUpdateSchema.parse({ poNumber: ' PO-2 ', version: 1 }).poNumber).toBe('PO-2');
    expect(purchaseOrderUpdateSchema.safeParse({ supplierId: null, version: 1 }).success).toBe(false);
  });
  it('has no type on a client invoice and no typed code on a risk', () => {
    expect(commitmentCreateSchema.parse({ reference: 'INV-1', lineId: id, amount: 5 })).not.toHaveProperty('type');
    expect(commitmentCreateSchema.safeParse({ reference: 'INV-1', lineId: id, amount: 5, type: 'Invoice' }).success).toBe(true);
    expect(commitmentCreateSchema.safeParse({ reference: 'INV-1', lineId: id, amount: 5, type: 'Fixed Contract' }).success).toBe(false);
    const risk = riskCreateSchema.parse({ code: 'MINE', title: 'Late access', probability: 0.2, min: 1, mostLikely: 2, max: 3 });
    expect(risk).not.toHaveProperty('code');
    expect(risk.ownerId).toBeUndefined();
    expect(riskCreateSchema.parse({ title: 'Late access', probability: 0.2, min: 1, mostLikely: 2, max: 3, ownerId: null }).ownerId).toBeNull();
  });
});

describe('pasted risks', () => {
  const have = { lines: ['L-001', 'L-002'], people: ['Ada Park', 'Sam Lee', 'Sam Lee'] };
  it('reads tabs or commas, with the line and owner optional', () => {
    const rows = parsePastedRisks('Late access\t25%\t1,000\t2,500.50\t9000\tl-002\tada park\nSupplier slips, 10, 0, 500, 2000', have);
    expect(rows).toEqual([
      { line: 1, title: 'Late access', probability: 0.25, min: 1000, mostLikely: 2500.5, max: 9000, lineCode: 'L-002', owner: 'Ada Park', problem: null },
      { line: 2, title: 'Supplier slips', probability: 0.1, min: 0, mostLikely: 500, max: 2000, lineCode: '', owner: '', problem: null },
    ]);
  });
  it('says what is wrong with a row', () => {
    const problems = parsePastedRisks(
      ['\t10\t1\t2\t3', 'A\tmaybe\t1\t2\t3', 'A\t150\t1\t2\t3', 'A\t10\t1\t\t3', 'A\t10\t5\t2\t3', 'A\t10\t1\t2\t3\tL-009', 'A\t10\t1\t2\t3\t\tNo One', 'A\t10\t1\t2\t3\t\tSam Lee', 'A\t10\t1\t2\t3\t\t\textra'].join('\n'),
      have,
    ).map((r) => r.problem);
    expect(problems).toEqual([
      'Give a title',
      '"maybe" is not a probability: use a percentage from 0 to 100',
      '"150" is not a probability: use a percentage from 0 to 100',
      'Give the most likely impact',
      'Impacts must run minimum ≤ most likely ≤ maximum',
      'No forecast line has the code L-009',
      "No One is not on the program's team",
      'More than one person on the team is called Sam Lee. Leave the owner empty and pick it on the risk.',
      'There are 8 columns; a row has at most 7',
    ]);
  });
});

// Rules from the requirements that must hold for any input (Section 5.5).

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculateProgram, monthSpan, pert, poCommittedCost, type ProgramInput } from '../src/index.js';

const ROOT = join(__dirname, '../../../test-data/reference');
const cases = existsSync(ROOT) ? readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, 'input.json'))) : [];

describe('confidence splits', () => {
  for (const name of cases) {
    it(`sum to revenue and cost EAC on every line (${name})`, () => {
      const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8')) as ProgramInput;
      for (const l of calculateProgram(input).lines) {
        const rev = l.revInvoiced + l.revFixedContract + l.revRateCardAgreed + l.revRateCardNotAgreed + l.revBudgetApproved + l.revAssumption;
        const cost = l.costActual + l.costOpenPO + l.costSigned + l.costQuoted + l.costFallback;
        expect(Math.abs(rev - l.revenueEac), l.id).toBeLessThan(0.005);
        expect(Math.abs(cost - l.costEac), l.id).toBeLessThan(0.005);
      }
    });
  }
});

describe('helpers', () => {
  it('counts months inclusively', () => {
    expect(monthSpan('2028-02', '2028-05')).toBe(4);
    expect(monthSpan('2027-11', '2028-02')).toBe(4);
    expect(monthSpan(null, '2028-02')).toBe(0);
  });
  it('computes PERT', () => {
    expect(pert({ id: 'r', status: 'Open', probability: 1, min: 40, mostLikely: 90, max: 180 })).toBeCloseTo(96.667, 3);
  });
  it('commits PO cost by status', () => {
    const po = { poNumber: 'P', lineId: 'L', amount: 100, sellValueCovered: 0, supplierInvoiced: 120 };
    expect(poCommittedCost({ ...po, status: 'Open' })).toBe(120);
    expect(poCommittedCost({ ...po, status: 'Closed' })).toBe(120);
    expect(poCommittedCost({ ...po, status: 'Cancelled' })).toBe(0);
    expect(poCommittedCost({ ...po, status: 'Open', supplierInvoiced: 30 })).toBe(100);
  });
});

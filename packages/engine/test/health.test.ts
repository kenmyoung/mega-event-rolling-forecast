// Needs-attention health checks. All values are fictional.

import { describe, expect, it } from 'vitest';
import { calculateProgram, type ProgramInput } from '../src/index.js';

const band = { low: 0, high: 0 };

/** A team-only program: two roles on the rate card with client rates and no supplier rates. */
function teamOnly(weeks: Record<string, number>): ProgramInput {
  return {
    settings: { name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0, phasingStart: '2030-01', phasingMonths: 3 },
    bands: { quantity: { Approved: band }, clientRate: { Agreed: band }, supplierRate: { Signed: band }, lumpSum: {} },
    assumptions: [{ id: 'M', version: 1, status: 'Active', value: 0.3 }],
    catalog: [
      { code: 'ROLE-A', discipline: 'Labor', unit: 'day', side: 'Both', minHireDays: 0, fallbackMarginId: 'M' },
      { code: 'ROLE-B', discipline: 'Labor', unit: 'day', side: 'Both', minHireDays: 0, fallbackMarginId: 'M' },
    ],
    clientRates: [
      { itemCode: 'ROLE-A', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 1000 },
      { itemCode: 'ROLE-B', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 800 },
    ],
    supplierRates: [], recipes: [], mixes: [], mixComponents: [], printRows: [], laborRows: [], equipmentRows: [], lines: [],
    commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
    team: {
      daysPerWeek: 5,
      workingDaysPerYear: 250,
      positions: [
        {
          id: 'P1', area: 'Central', title: 'Lead', employment: 'Employee', roleCode: 'ROLE-A', tier: 'Approved',
          annualSalary: 100_000, dayCost: 0, benefitsAssumptionId: '', bonusAssumptionId: '', bonusMonth: null,
          chargedShare: 1, unchargedWindows: [], weeks,
        },
      ],
    },
  };
}

describe('items on a fallback margin', () => {
  it('leaves out rate-card roles that team positions cost from pay', () => {
    const r = calculateProgram(teamOnly({ '2030-01-07': 1 }));
    // The whole-card count (kept for v3 parity) still sees both roles without supplier rates.
    expect(r.health.itemsOnFallback).toBe(2);
    expect(r.health.fallbackItemsInUse).toEqual([]);
  });

  it('lists items that quantity rows use, and the fallback components of mixes', () => {
    const base = teamOnly({});
    const r = calculateProgram({
      ...base,
      catalog: [
        ...base.catalog,
        { code: 'PRN-1', discipline: 'Print', unit: 'm2', side: 'Sell', minHireDays: 0, fallbackMarginId: 'M' },
        { code: 'PRN-2', discipline: 'Print', unit: 'm2', side: 'Sell', minHireDays: 0, fallbackMarginId: 'M' },
        { code: 'PRN-3', discipline: 'Print', unit: 'm2', side: 'Sell', minHireDays: 0, fallbackMarginId: 'M' },
        { code: 'PRN-SIGNED', discipline: 'Print', unit: 'm2', side: 'Sell', minHireDays: 0, fallbackMarginId: 'M' },
      ],
      clientRates: [
        ...base.clientRates,
        ...['PRN-1', 'PRN-2', 'PRN-3', 'PRN-SIGNED'].map((itemCode) => ({ itemCode, version: 1, lifecycle: 'Active' as const, agreement: 'Agreed' as const, rate: 10 })),
      ],
      supplierRates: [{ itemCode: 'PRN-SIGNED', supplier: 'S', status: 'Signed', rate: 6, share: 1 }],
      mixes: [{ code: 'MIX', unit: 'm2' }],
      mixComponents: [
        { mixCode: 'MIX', itemCode: 'PRN-2', share: 0.5 },
        { mixCode: 'MIX', itemCode: 'PRN-SIGNED', share: 0.5 },
      ],
      lines: [{ id: 'L1', venue: 'V', workstream: 'W', category: 'C', subcategory: 'S', startMonth: '2030-01', endMonth: '2030-02', model: 'Rate card', revenueAssumptionId: '', marginAssumptionId: '' }],
      printRows: [
        { lineId: 'L1', code: 'PRN-1', quantity: 10, tier: 'Approved' },
        { lineId: 'L1', code: 'PRN-SIGNED', quantity: 10, tier: 'Approved' },
        { lineId: 'L1', code: 'MIX', quantity: 10, tier: 'Approved' },
      ],
    } as ProgramInput);
    // PRN-3 sits on the card unused; ROLE-A/B are team roles.
    expect(r.health.fallbackItemsInUse).toEqual(['PRN-1', 'PRN-2']);
    expect(r.health.itemsOnFallback).toBe(5);
  });
});

describe('phasing period', () => {
  it('reports the configured window so EAC outside it can be explained', () => {
    const r = calculateProgram(teamOnly({ '2030-01-07': 1, '2030-06-03': 1 }));
    expect(r.health.phasingPeriod).toEqual({ start: '2030-01', end: '2030-03' });
    expect(r.health.unphasedEac).toBeGreaterThan(0);
    expect(r.phasing.timeline.unphasedRevenue).toBeCloseTo(0, 6);
  });
});

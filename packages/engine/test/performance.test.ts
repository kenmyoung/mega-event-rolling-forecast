// NFR-05: a program with 150 lines, 1,500 catalog items and 20,000 quantity
// rows recalculates in under 5 seconds.

import { describe, expect, it } from 'vitest';
import { calculateProgram, type ProgramInput } from '../src/index.js';

function syntheticProgram(): ProgramInput {
  const tiers = ['Allowance', 'Estimate', 'Approved', 'Actual'];
  const lines = Array.from({ length: 150 }, (_, i) => ({
    id: `L-${i}`, venue: `Venue ${i % 12}`, workstream: `WS ${i % 5}`, category: 'Cat', subcategory: `Sub ${i}`,
    startMonth: '2027-01', endMonth: '2027-12', model: 'Rate card' as const, revenueAssumptionId: '', marginAssumptionId: 'M', tier: ['Estimate', 'Submitted', 'Approved'][i % 3]!,
  }));
  const catalog = Array.from({ length: 1500 }, (_, i) => ({
    code: `I-${i}`, discipline: i % 3 ? 'Print' : 'Labor', unit: i % 3 ? 'm²' : 'man-day', side: 'Sell' as const, minHireDays: 0, fallbackMarginId: 'M',
  }));
  return {
    settings: { name: 'Synthetic', currency: 'USD', asOfDate: '2027-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0.03, phasingStart: '2027-01', phasingMonths: 24 },
    bands: {
      quantity: Object.fromEntries(tiers.map((t) => [t, { low: -0.1, high: 0.1 }])),
      clientRate: { Draft: { low: -0.1, high: 0 }, Submitted: { low: -0.05, high: 0 }, Agreed: { low: 0, high: 0 } },
      supplierRate: { Estimated: { low: -0.1, high: 0.25 }, Quoted: { low: -0.05, high: 0.1 }, Signed: { low: 0, high: 0.02 } },
      lumpSum: {},
    },
    assumptions: [{ id: 'M', version: 1, status: 'Active', value: 0.4 }],
    catalog,
    clientRates: catalog.map((c, i) => ({ itemCode: c.code, version: 1, lifecycle: 'Active' as const, agreement: 'Submitted' as const, rate: 50 + (i % 40) })),
    supplierRates: catalog.filter((_, i) => i % 4 === 0).map((c) => ({ supplier: 'S', itemCode: c.code, status: 'Quoted' as const, rate: 30, share: 1 })),
    recipes: [], mixes: [], mixComponents: [],
    printRows: Array.from({ length: 14000 }, (_, i) => ({ lineId: `L-${i % 150}`, code: `I-${(i * 7) % 1500}`, quantity: 10 + (i % 90) })),
    laborRows: Array.from({ length: 6000 }, (_, i) => ({ lineId: `L-${i % 150}`, roleCode: `I-${(i * 3) % 1500}`, crew: 2, days: 5, billable: true, uplift: 0 })),
    equipmentRows: [],
    lines, commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
  };
}

describe('performance', () => {
  it('recalculates a full-size program in under 5 seconds', () => {
    const input = syntheticProgram();
    const t0 = performance.now();
    const result = calculateProgram(input);
    const ms = performance.now() - t0;
    expect(result.rows.length).toBe(20000);
    expect(ms).toBeLessThan(5000);
    console.log(`full recalculation: ${ms.toFixed(0)} ms`);
  });
});

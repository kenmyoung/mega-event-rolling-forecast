// Line maturity: one path per line, along Allowance, Estimate, Submitted,
// Approved. The figures here are worked by hand from the inputs, so they check
// the rules independently of the reference cases.

import { describe, expect, it } from 'vitest';
import { calculateProgram, type ForecastLine, type ProgramInput } from '../src/index.js';

const line = (extra: Partial<ForecastLine> = {}): ForecastLine => ({
  id: 'L1', venue: 'Venue A', workstream: 'Works', category: 'Cat', subcategory: '', startMonth: '2030-01', endMonth: '2030-04',
  model: 'Rate card', revenueAssumptionId: 'REV', marginAssumptionId: 'MAR', ...extra,
});

function input(lines: ForecastLine[], extra: Partial<ProgramInput> = {}): ProgramInput {
  return {
    settings: { name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0, phasingStart: '2030-01', phasingMonths: 12 },
    bands: {
      quantity: { Allowance: { low: -0.3, high: 0.25 }, Estimate: { low: -0.15, high: 0.15 }, Submitted: { low: -0.1, high: 0.1 }, Approved: { low: -0.05, high: 0.05 }, Actual: { low: 0, high: 0 } },
      clientRate: { Draft: { low: -0.1, high: 0 }, Submitted: { low: -0.05, high: 0 }, Agreed: { low: 0, high: 0 } },
      supplierRate: { Estimated: { low: -0.1, high: 0.25 }, Quoted: { low: -0.05, high: 0.1 }, Signed: { low: 0, high: 0.02 } },
      lumpSum: { 'Margin assumption': { low: -0.15, high: 0.3 }, 'PO issued': { low: -0.02, high: 0.05 }, Invoiced: { low: 0, high: 0 } },
    },
    assumptions: [
      { id: 'REV', version: 1, status: 'Active', value: 100_000 },
      { id: 'MAR', version: 1, status: 'Active', value: 0.4 },
    ],
    catalog: [{ code: 'PANEL', discipline: 'Print', unit: 'm2', side: 'Both', minHireDays: 0, fallbackMarginId: 'MAR' }],
    clientRates: [{ itemCode: 'PANEL', version: 1, lifecycle: 'Active', agreement: 'Submitted', rate: 100 }],
    supplierRates: [{ supplier: 'S', itemCode: 'PANEL', status: 'Signed', rate: 55, share: 1 }],
    recipes: [], mixes: [], mixComponents: [],
    // 800 m2 at 100 = 80,000 revenue; at 55 = 44,000 cost.
    printRows: [{ lineId: 'L1', code: 'PANEL', quantity: 800 }],
    laborRows: [], equipmentRows: [],
    lines, commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
    ...extra,
  };
}

describe('a rate-card line', () => {
  it('uses its revenue assumption while at Allowance, and does not count the rows entered so far', () => {
    const r = calculateProgram(input([line()]));
    const l = r.lines[0]!;
    expect(l.tier).toBe('Allowance');
    expect(l.revenueBasis).toBe('Assumption');
    expect(l.revenueEac).toBe(100_000);
    expect(l.rcRevenue).toBe(0);
    // The rows are priced so they can be shown, and kept out of the forecast.
    expect(l.uncountedRevenue).toBe(80_000);
    expect(l.uncountedCost).toBe(44_000);
    expect(r.rows[0]!.counted).toBe(false);
    // Cost from the margin assumption: 100,000 × (1 − 0.4).
    expect(l.marginSource).toBe('Margin assumption');
    expect(l.costEac).toBeCloseTo(60_000, 6);
    // The assumption is ranged by the Allowance tier.
    expect(l.downsideRevenue).toBeCloseTo(70_000, 6);
    expect(l.upsideRevenue).toBeCloseTo(125_000, 6);
    expect(l.revAllowance).toBe(100_000);
    expect(r.revenueGrid.Allowance).toEqual({ Agreed: 0, Submitted: 0, Draft: 0 });
    expect(r.health.estimatesNotReady).toBe(1);
  });

  it('takes its revenue from its rows once the estimate is ready, at the line\'s tier', () => {
    const r = calculateProgram(input([line({ tier: 'Estimate' })]));
    const l = r.lines[0]!;
    expect(l.revenueBasis).toBe('Rate card');
    expect(l.revenueEac).toBe(80_000);
    expect(l.uncountedRevenue).toBe(0);
    expect(l.marginSource).toBe('Rate cards');
    expect(l.costEac).toBeCloseTo(44_000, 6);
    expect(r.rows[0]!.tier).toBe('Estimate');
    // Quantity band of the line's tier × the client-rate band: 80,000 × 0.85 × 0.95, and × 1.15 × 1.
    expect(l.downsideRevenue).toBeCloseTo(64_600, 6);
    expect(l.upsideRevenue).toBeCloseTo(92_000, 6);
    expect(l.revEstimate).toBe(80_000);
    expect(l.revRateCard).toBe(80_000);
    expect(r.revenueGrid.Estimate!.Submitted).toBe(80_000);
    expect(r.health.estimatesNotReady).toBe(0);
  });

  it('moves every row with the line as it is submitted and approved', () => {
    for (const [tier, low, high] of [['Submitted', 0.9, 1.1], ['Approved', 0.95, 1.05]] as const) {
      const r = calculateProgram(input([line({ tier })]));
      const l = r.lines[0]!;
      expect(l.revenueEac).toBe(80_000);
      expect(l.downsideRevenue).toBeCloseTo(80_000 * low * 0.95, 6);
      expect(l.upsideRevenue).toBeCloseTo(80_000 * high, 6);
      expect(l[`rev${tier}`]).toBe(80_000);
      expect(r.revenueLadder[tier === 'Submitted' ? 'submitted' : 'approved']).toBe(80_000);
    }
  });

  it('keeps the approved rows in the forecast while a revision is pending', () => {
    const r = calculateProgram(input([line({ tier: 'Approved' })], { printRows: [{ lineId: 'L1', code: 'PANEL', quantity: 800 }, { lineId: 'L1', code: 'PANEL', quantity: 1000, pending: true }] }));
    const l = r.lines[0]!;
    expect(l.revenueEac).toBe(80_000);
    expect(l.uncountedRevenue).toBe(100_000);
    expect(r.rows.map((x) => x.counted)).toEqual([true, false]);
    expect(r.revenueGrid.Approved!.Submitted).toBe(80_000);
  });

  it('flags a ready estimate with nothing priced', () => {
    const l = calculateProgram(input([line({ tier: 'Estimate' })], { printRows: [] })).lines[0]!;
    expect(l.revenueEac).toBe(0);
    expect(l.check).toBe('Estimate has no priced quantities');
  });
});

describe('a Fixed line', () => {
  const fixed = (extra: Partial<ForecastLine> = {}) => line({ model: 'Fixed', amount: 90_000, ...extra });

  it('uses its revenue assumption while at Allowance', () => {
    const l = calculateProgram(input([fixed()])).lines[0]!;
    expect(l.revenueBasis).toBe('Assumption');
    expect(l.revenueEac).toBe(100_000);
    expect(l.amount).toBe(90_000);
  });

  it('uses its amount from Estimate on, ranged by the tier, and costs it at the margin assumption', () => {
    const cases = [['Estimate', 0.85, 1.15], ['Submitted', 0.9, 1.1], ['Approved', 0.95, 1.05]] as const;
    for (const [tier, low, high] of cases) {
      const l = calculateProgram(input([fixed({ tier })])).lines[0]!;
      expect(l.revenueBasis).toBe('Amount');
      expect(l.revenueEac).toBe(90_000);
      expect(l.costEac).toBeCloseTo(54_000, 6);
      expect(l.downsideRevenue).toBeCloseTo(90_000 * low, 6);
      expect(l.upsideRevenue).toBeCloseTo(90_000 * high, 6);
      expect(l[`rev${tier}`]).toBe(90_000);
    }
  });

  it('never takes revenue or margin from quantity rows', () => {
    const r = calculateProgram(input([fixed({ tier: 'Approved' })]));
    const l = r.lines[0]!;
    expect(r.rows[0]!.counted).toBe(false);
    expect(l.revenueEac).toBe(90_000);
    expect(l.rcRevenue).toBe(0);
    expect(l.uncountedRevenue).toBe(80_000);
    expect(l.marginSource).toBe('Margin assumption');
  });

  it('flags a ready line with no amount', () => {
    expect(calculateProgram(input([fixed({ tier: 'Submitted', amount: 0 })])).lines[0]!.check).toBe('No amount');
  });
});

describe('client invoices', () => {
  it('show the invoiced part as Actual and leave the rest at the line\'s tier', () => {
    const r = calculateProgram(input([line({ model: 'Fixed', amount: 90_000, tier: 'Approved' })], { commitments: [{ id: 'INV-1', lineId: 'L1', type: 'Invoice', amount: 30_000 }] }));
    const l = r.lines[0]!;
    expect(l.revActual).toBe(30_000);
    expect(l.revApproved).toBe(60_000);
    expect(l.revenueEac).toBe(90_000);
    // Invoiced revenue does not move; the rest takes the Approved band.
    expect(l.downsideRevenue).toBeCloseTo(30_000 + 60_000 * 0.95, 6);
    expect(l.upsideRevenue).toBeCloseTo(30_000 + 60_000 * 1.05, 6);
    expect(r.revenueLadder).toEqual({ actual: 30_000, approved: 60_000, submitted: 0, estimate: 0, allowance: 0 });
  });

  it('never count for more than the line\'s revenue', () => {
    const l = calculateProgram(input([line()], { commitments: [{ id: 'INV-1', lineId: 'L1', type: 'Invoice', amount: 150_000 }] })).lines[0]!;
    expect(l.revActual).toBe(100_000);
    expect(l.revAllowance).toBe(0);
    expect(l.revenueEac).toBe(100_000);
  });
});

describe('line checks', () => {
  it('flags a line at Allowance with no revenue assumption', () => {
    expect(calculateProgram(input([line({ revenueAssumptionId: '' })])).lines[0]!.check).toBe('No revenue assumption');
  });
  it('flags a line that needs the margin assumption and has none', () => {
    expect(calculateProgram(input([line({ marginAssumptionId: '' })])).lines[0]!.check).toBe('Missing margin assumption');
  });
});

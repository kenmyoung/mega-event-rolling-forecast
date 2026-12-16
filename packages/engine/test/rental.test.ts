// Rental pricing: hire periods, drop-off and pick-up. All values are fictional.

import { describe, expect, it } from 'vitest';
import { bestMix, calculateProgram, hiresOf, priceHires, rentalSide, type EquipmentRow, type ProgramInput } from '../src/index.js';

const band = { low: 0, high: 0 };

function input(rows: EquipmentRow[], extra: Partial<ProgramInput> = {}): ProgramInput {
  return {
    settings: { name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0, phasingStart: '2030-01', phasingMonths: 12 },
    bands: { quantity: { Approved: band }, clientRate: { Agreed: band }, supplierRate: { Signed: band, Quoted: band, Estimated: band }, lumpSum: {} },
    assumptions: [{ id: 'FM', version: 1, status: 'Active', value: 0.25 }],
    catalog: [
      { code: 'VAN', discipline: 'vehicle', unit: 'vehicle', side: 'Both', minHireDays: 0, fallbackMarginId: 'FM', pricing: 'Rental' },
      { code: 'CONE', discipline: 'equipment', unit: 'each', side: 'Both', minHireDays: 0, fallbackMarginId: 'FM', pricing: 'Unit' },
    ],
    clientRates: [
      { itemCode: 'VAN', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 120, rental: { periods: [{ name: 'Week', days: 7, price: 600 }, { name: '4 weeks', days: 28, price: 1800 }], dropOff: 75, pickUp: 75 } },
      { itemCode: 'CONE', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 4 },
    ],
    supplierRates: [{ supplier: 'Fleet Co', itemCode: 'VAN', status: 'Signed', rate: 90, share: 1, rental: { periods: [{ name: 'Week', days: 7, price: 420 }], dropOff: 50, pickUp: 50 } }],
    recipes: [], mixes: [], mixComponents: [], printRows: [], laborRows: [],
    equipmentRows: rows,
    lines: [{ id: 'L1', venue: 'Venue A', workstream: 'Transport', category: 'Vehicles', subcategory: '', startMonth: '2030-06', endMonth: '2030-06', model: 'Rate card', revenueAssumptionId: '', marginAssumptionId: '' }],
    commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
    ...extra,
  };
}

const days = (from: number, n: number, qty: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`2030-06-${String(from + i).padStart(2, '0')}`, qty]));

describe('cheapest mix of periods', () => {
  const periods = rentalSide(120, { periods: [{ name: 'Week', days: 7, price: 600 }, { name: '4 weeks', days: 28, price: 1800 }] }, 0).periods;

  it('mixes weeks and days', () => {
    const m = bestMix(periods, 17);
    expect(m.total).toBe(1560);
    expect(m.parts.map((p) => [p.name, p.count])).toEqual([['Week', 2], ['Day', 3]]);
  });

  it('covers a short hire with a longer period when that is cheaper', () => {
    expect(bestMix(periods, 6).total).toBe(600); // a week beats 6 days at 720
    expect(bestMix(periods, 25).total).toBe(1800); // 4 weeks beats 3 weeks + 4 days at 2,280
  });

  it('prices a part day pro rata at the day price', () => {
    expect(bestMix(periods, 2.5).total).toBe(300);
  });

  it('rounds a part day up where there is no day price', () => {
    const weekOnly = rentalSide(0, { periods: [{ name: 'Week', days: 7, price: 420 }] }, 0).periods;
    expect(bestMix(weekOnly, 8).total).toBe(840);
    expect(bestMix(weekOnly, 0.5).total).toBe(420);
  });
});

describe('hires from days on site', () => {
  it('makes one hire per unit layer', () => {
    // Two vans for ten days, a third for the middle three.
    const daily = { ...days(1, 10, 2), ...days(4, 3, 3) };
    expect(hiresOf({ units: 0, days: 0, daily })).toEqual([{ units: 1, days: 10 }, { units: 1, days: 10 }, { units: 1, days: 3 }]);
  });

  it('uses units and days when there are no days by date', () => {
    expect(hiresOf({ units: 3, days: 17 })).toEqual([{ units: 3, days: 17 }]);
  });
});

describe('rental rows in the forecast', () => {
  it('prices client and supplier separately, with charges per unit', () => {
    const r = calculateProgram(input([{ lineId: 'L1', code: 'VAN', units: 3, days: 17, tier: 'Approved' }]));
    const row = r.rows.find((x) => x.code === 'VAN')!;
    // Client: 2 weeks + 3 days = 1,560 per van, plus 150 charges per van.
    expect(row.revenue).toBeCloseTo(3 * (1560 + 150));
    // Supplier: 2 weeks + 3 days = 1,110 beats 3 weeks at 1,260; plus 100 charges per van.
    expect(row.cost).toBeCloseTo(3 * (1110 + 100));
    expect(row.quantity).toBe(51);
    expect(row.rental?.client.charges).toBeCloseTo(450);
    expect(row.rental?.cost?.mix.map((p) => [p.name, p.count])).toEqual([['Week', 6], ['Day', 9]]);
  });

  it('applies the minimum hire per side', () => {
    const r = calculateProgram(input([{ lineId: 'L1', code: 'VAN', units: 1, days: 2, tier: 'Approved' }], {
      catalog: [{ code: 'VAN', discipline: 'vehicle', unit: 'vehicle', side: 'Both', minHireDays: 3, fallbackMarginId: 'FM', pricing: 'Rental' }],
      clientRates: [{ itemCode: 'VAN', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 120 }],
      supplierRates: [{ supplier: 'Fleet Co', itemCode: 'VAN', status: 'Signed', rate: 90, share: 1, rental: { minHireDays: 5 } }],
    }));
    const row = r.rows.find((x) => x.code === 'VAN')!;
    expect(row.revenue).toBe(360);
    expect(row.cost).toBe(450);
  });

  it('falls back to the client hire price less the margin when there is no quote', () => {
    const r = calculateProgram(input([{ lineId: 'L1', code: 'VAN', units: 1, days: 7, tier: 'Approved' }], { supplierRates: [] }));
    const row = r.rows.find((x) => x.code === 'VAN')!;
    expect(row.revenue).toBe(750);
    expect(row.cost).toBeCloseTo(750 * 0.75);
  });

  it('keeps unit-priced equipment at one charge per unit', () => {
    const r = calculateProgram(input([{ lineId: 'L1', code: 'CONE', units: 40, days: 12, tier: 'Approved' }]));
    expect(r.rows.find((x) => x.code === 'CONE')!.revenue).toBe(160);
  });

  it('prices a machine-day item with no periods as before: units × days at the day rate', () => {
    const r = calculateProgram(input([{ lineId: 'L1', code: 'LIFT', units: 2, days: 3, tier: 'Approved' }], {
      catalog: [{ code: 'LIFT', discipline: 'equipment', unit: 'machine-day', side: 'Both', minHireDays: 5, fallbackMarginId: 'FM' }],
      clientRates: [{ itemCode: 'LIFT', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 200 }],
      supplierRates: [],
    }));
    const row = r.rows.find((x) => x.code === 'LIFT')!;
    expect(row.quantity).toBe(10);
    expect(row.revenue).toBe(2000);
  });

  it('prices hires from days on site', () => {
    const daily = { ...days(1, 10, 2), ...days(4, 3, 3) };
    const r = calculateProgram(input([{ lineId: 'L1', code: 'VAN', units: 2.3, days: 10, tier: 'Approved', daily }]));
    const row = r.rows.find((x) => x.code === 'VAN')!;
    // Two vans for 10 days (week + 3 days = 960 each), one for 3 days (360), charges 150 × 3.
    expect(row.revenue).toBeCloseTo(960 * 2 + 360 + 450);
    expect(priceHires(rentalSide(120, undefined, 0), hiresOf({ units: 0, days: 0, daily })).unitDays).toBe(23);
  });
});

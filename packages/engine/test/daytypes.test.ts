// Day-type labor rates: weekends, holidays and overnight. All values are fictional.

import { describe, expect, it } from 'vitest';
import { calculateProgram, dayTypeResolver, priceFor, splitByDayType, type DayRateSettings, type LaborRow, type ProgramInput } from '../src/index.js';

const band = { low: 0, high: 0 };

// 2030-06-01 is a Saturday, 06-02 a Sunday, 06-03 a Monday (made a holiday below), 06-04 a Tuesday.
const calendar: DayRateSettings = {
  dayTypes: [
    { code: 'hol', name: 'Holiday', weekdays: [], holidays: true, clientUpliftId: 'UP-HOL' },
    { code: 'sun', name: 'Sunday', weekdays: [0], holidays: false, supplierUpliftId: 'SUP-SUN' },
    { code: 'sat', name: 'Saturday', weekdays: [6], holidays: false, clientUpliftId: 'UP-SAT' },
  ],
  holidays: [{ date: '2030-06-03', name: 'Founders Day' }],
  overnight: { supplierUpliftId: 'SUP-NIGHT' },
};

function input(rows: LaborRow[], extra: Partial<ProgramInput> = {}): ProgramInput {
  return {
    settings: { name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0, phasingStart: '2030-01', phasingMonths: 12 },
    bands: { quantity: { Approved: band }, clientRate: { Agreed: band }, supplierRate: { Signed: band }, lumpSum: {} },
    assumptions: [
      { id: 'UP-HOL', version: 1, status: 'Active', value: 1 },
      { id: 'UP-SAT', version: 1, status: 'Active', value: 0.25 },
      { id: 'SUP-SUN', version: 1, status: 'Active', value: 0.5 },
      { id: 'SUP-NIGHT', version: 1, status: 'Active', value: 0.4 },
    ],
    catalog: [{ code: 'CREW', discipline: 'labor', unit: 'day', side: 'Both', minHireDays: 0, fallbackMarginId: '' }],
    clientRates: [{ itemCode: 'CREW', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 1000, dayPrices: { sun: 1600, overnight: 1600 } }],
    supplierRates: [{ supplier: 'Crew Co', itemCode: 'CREW', status: 'Signed', rate: 600, share: 1, dayPrices: { hol: 900 } }],
    recipes: [], mixes: [], mixComponents: [], printRows: [], equipmentRows: [],
    laborRows: rows,
    lines: [{ id: 'L1', venue: 'Venue A', workstream: 'Install', category: 'Labor', subcategory: '', startMonth: '2030-06', endMonth: '2030-06', model: 'Rate card', revenueAssumptionId: '', marginAssumptionId: '', tier: 'Approved' }],
    commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
    dayRates: calendar,
    ...extra,
  };
}

const row = (extra: Partial<LaborRow> = {}): LaborRow => ({
  lineId: 'L1', roleCode: 'CREW', crew: 2, days: 4, billable: true, uplift: 0,
  daily: { '2030-06-01': 2, '2030-06-02': 2, '2030-06-03': 2, '2030-06-04': 2 },
  ...extra,
});

describe('day types', () => {
  it('sorts dates by precedence: a holiday wins over its weekday', () => {
    const typeOf = dayTypeResolver(calendar);
    expect(['2030-06-01', '2030-06-02', '2030-06-03', '2030-06-04'].map(typeOf)).toEqual(['sat', 'sun', 'hol', '']);
    expect(dayTypeResolver({ ...calendar, holidays: [{ date: '2030-06-02', name: 'x' }] })('2030-06-02')).toBe('hol');
  });

  it('splits crew-days in proportion to the days, or all to the base without day types', () => {
    expect([...splitByDayType(8, { '2030-06-01': 3, '2030-06-04': 1 }, calendar)]).toEqual([['sat', 6], ['', 2]]);
    expect([...splitByDayType(8, { '2030-06-01': 3 }, undefined)]).toEqual([['', 8]]);
    expect([...splitByDayType(8, undefined, calendar)]).toEqual([['', 8]]);
  });

  it('takes the higher of the day and overnight price on a night shift', () => {
    expect(priceFor(100, { sun: 160, overnight: 140 }, 'sun', 'Overnight')).toBe(160);
    expect(priceFor(100, { overnight: 140 }, '', 'Overnight')).toBe(140);
    expect(priceFor(100, { overnight: 140 }, 'sat', 'Day')).toBe(100);
  });
});

describe('labor priced by day type', () => {
  it('uses the card price, then the program uplift, then the base, per side', () => {
    const r = calculateProgram(input([row()])).rows[0]!;
    // Client: Sat 1000 × 1.25, Sun card 1600, Holiday 1000 × 2, Tue base 1000; two crew each day.
    expect(r.revenue).toBeCloseTo(2 * (1250 + 1600 + 2000 + 1000));
    // Supplier: Sat base 600, Sun 600 × 1.5, Holiday quote 900, Tue 600.
    expect(r.cost).toBeCloseTo(2 * (600 + 900 + 900 + 600));
    expect(r.quantity).toBe(8);
    expect(r.clientRate).toBeCloseTo(r.revenue / 8);
    expect(r.dayMix?.map((m) => m.dayType)).toEqual(['sat', 'sun', 'hol', '']);
  });

  it('prices an overnight row at the higher of the day and overnight prices', () => {
    const r = calculateProgram(input([row({ shift: 'Overnight' })])).rows[0]!;
    // Client overnight 1600 beats Sat 1250 and Tue 1000, ties Sun 1600, loses to Holiday 2000.
    expect(r.revenue).toBeCloseTo(2 * (1600 + 1600 + 2000 + 1600));
    // Supplier overnight 600 × 1.4 = 840: beats Sat and Tue 600, loses to Sun and Holiday 900.
    expect(r.cost).toBeCloseTo(2 * (840 + 900 + 900 + 840));
  });

  it('retires the per-row uplift once day types exist, and keeps it otherwise', () => {
    const plain = { ...row({ uplift: 0.1 }), daily: undefined };
    expect(calculateProgram(input([plain])).rows[0]!.revenue).toBeCloseTo(8 * 1000);
    expect(calculateProgram(input([plain], { dayRates: undefined })).rows[0]!.revenue).toBeCloseTo(8 * 1000 * 1.1);
  });

  it('prices every day at the base rate when the program has no day types', () => {
    const r = calculateProgram(input([row()], { dayRates: undefined })).rows[0]!;
    expect(r.revenue).toBe(8000);
    expect(r.cost).toBe(4800);
    expect(r.dayMix).toBeUndefined();
  });

  it('uses the client day price less the fallback margin where there is no supplier rate', () => {
    const r = calculateProgram(
      input([row()], {
        supplierRates: [],
        catalog: [{ code: 'CREW', discipline: 'labor', unit: 'day', side: 'Both', minHireDays: 0, fallbackMarginId: 'FM' }],
        assumptions: [...input([]).assumptions, { id: 'FM', version: 1, status: 'Active', value: 0.3 }],
      }),
    ).rows[0]!;
    expect(r.cost).toBeCloseTo(r.revenue * 0.7);
  });
});

describe('shifts listed by the program', () => {
  const shifts: DayRateSettings = {
    ...calendar,
    overnight: undefined,
    shifts: [
      { code: 'night', supplierUpliftId: 'SUP-NIGHT' },
      { code: 'evening', clientUpliftId: 'UP-SAT' },
    ],
  };
  const priced = (shift: string | undefined, rates: Partial<ProgramInput> = {}) => {
    const out = calculateProgram(input([row({ daily: { '2030-06-04': 2 }, days: 1, ...(shift ? { shift } : {}) })], { dayRates: shifts, ...rates }));
    return out.rows[0]!;
  };

  it('prices a row on its shift: the card price, then the shift uplift, then the base', () => {
    const cards: Partial<ProgramInput> = { clientRates: [{ itemCode: 'CREW', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 1000, dayPrices: { night: 1500 } }] };
    // Night: 1500 on the card; supplier 600 x 1.4.
    expect(priced('night', cards)).toMatchObject({ revenue: 2 * 1500, cost: 2 * 840 });
    // Evening: no card price, client uplift 25%; no supplier uplift.
    expect(priced('evening', cards)).toMatchObject({ revenue: 2 * 1250, cost: 2 * 600 });
    // The standard shift, however it is written, is the day's own price.
    expect(priced(undefined, cards)).toMatchObject({ revenue: 2 * 1000, cost: 2 * 600 });
    expect(priced('Day', cards)).toMatchObject({ revenue: 2 * 1000, cost: 2 * 600 });
  });

  it('takes the higher of the day and the shift price, and ignores a shift the program does not list', () => {
    expect(priceFor(1000, { sun: 1600, evening: 1200 }, 'sun', 'evening')).toBe(1600);
    expect(priceFor(1000, { sun: 1100, evening: 1200 }, 'sun', 'evening')).toBe(1200);
    // The built-in overnight key means nothing once the program lists its own shifts.
    const cards: Partial<ProgramInput> = { clientRates: [{ itemCode: 'CREW', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 1000, dayPrices: { overnight: 1600 } }] };
    expect(priced('Overnight', cards).revenue).toBe(2 * 1000);
  });

  it('gives the same result with no shifts listed as before shifts were program data', () => {
    const a = calculateProgram(input([row({ shift: 'Overnight' })]));
    const b = calculateProgram(input([row({ shift: 'overnight' })], { dayRates: { ...calendar, overnight: undefined, shifts: [{ code: 'overnight', supplierUpliftId: 'SUP-NIGHT' }] } }));
    expect(b.rows.map((r) => [r.revenue, r.cost])).toEqual(a.rows.map((r) => [r.revenue, r.cost]));
  });
});

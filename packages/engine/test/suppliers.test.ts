// Supplier assignment: a quote says what a supplier charges, an assignment says
// who does the work. The figures here are worked by hand from the inputs.

import { describe, expect, it } from 'vitest';
import {
  calculateProgram,
  SUPPLY_NO_QUOTE,
  SUPPLY_SHARES,
  SUPPLY_UNASSIGNED,
  type ForecastLine,
  type ProgramInput,
  type SupplierAssignment,
} from '../src/index.js';

const line = (id: string, venue: string): ForecastLine => ({
  id, venue, workstream: 'Works', category: 'Cat', subcategory: '', startMonth: '2030-01', endMonth: '2030-04',
  model: 'Rate card', revenueAssumptionId: 'REV', marginAssumptionId: 'MAR', tier: 'Estimate',
});

/** Three lines: two at the North venue, one at the South. PANEL is quoted by Alpha (50, signed) and Beta (55, quoted). */
function input(supplierAssignments: SupplierAssignment[], extra: Partial<ProgramInput> = {}): ProgramInput {
  return {
    settings: { name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0, phasingStart: '2030-01', phasingMonths: 12 },
    bands: { quantity: {}, clientRate: {}, supplierRate: {}, lumpSum: {} },
    assumptions: [
      { id: 'REV', version: 1, status: 'Active', value: 100_000 },
      { id: 'MAR', version: 1, status: 'Active', value: 0.4 },
    ],
    catalog: [
      { code: 'PANEL', discipline: 'Print', unit: 'm2', side: 'Both', minHireDays: 0, fallbackMarginId: 'MAR' },
      { code: 'CREW', discipline: 'Labor', unit: 'man-day', side: 'Both', minHireDays: 0, fallbackMarginId: 'MAR', pricing: 'Labor' },
    ],
    clientRates: [
      { itemCode: 'PANEL', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 100 },
      { itemCode: 'CREW', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 500 },
    ],
    supplierRates: [
      { supplier: 'Alpha', itemCode: 'PANEL', status: 'Signed', rate: 50 },
      { supplier: 'Beta', itemCode: 'PANEL', status: 'Quoted', rate: 55 },
      { supplier: 'Gamma', itemCode: 'PANEL', status: 'Expired', rate: 20 },
      { supplier: 'Beta', itemCode: 'CREW', status: 'Signed', rate: 300 },
    ],
    supplierAssignments,
    recipes: [], mixes: [], mixComponents: [],
    printRows: [
      { lineId: 'N1', code: 'PANEL', quantity: 100 },
      { lineId: 'N2', code: 'PANEL', quantity: 100 },
      { lineId: 'S1', code: 'PANEL', quantity: 100 },
    ],
    laborRows: [{ lineId: 'N1', roleCode: 'CREW', crew: 2, days: 5, billable: true, uplift: 0 }],
    equipmentRows: [],
    lines: [line('N1', 'North'), line('N2', 'North'), line('S1', 'South')],
    commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
    ...extra,
  };
}

const panelRows = (r: ReturnType<typeof calculateProgram>) => Object.fromEntries(r.rows.filter((x) => x.code === 'PANEL').map((x) => [x.lineId, x]));

describe('an item with no assignment', () => {
  it('is costed from its only live quote, with nothing to flag', () => {
    const r = calculateProgram(input([]));
    const crew = r.rows.find((x) => x.code === 'CREW')!;
    expect(crew.cost).toBe(10 * 300);
    expect(crew.supplierBasis).toBe('Signed');
    expect(crew.supply).toEqual({ via: 'quote', suppliers: ['Beta'], flag: '', flagged: [] });
  });

  it('is costed at its dearest live quote when it has several, and flagged', () => {
    const r = calculateProgram(input([]));
    const rows = panelRows(r);
    // Beta's 55 is the dearest; the expired 20 is not a live quote.
    for (const id of ['N1', 'N2', 'S1']) {
      expect(rows[id]!.cost).toBe(100 * 55);
      expect(rows[id]!.supplierBasis).toBe('Quoted');
      expect(rows[id]!.supply).toEqual({ via: 'dearest', suppliers: ['Beta'], flag: SUPPLY_UNASSIGNED, flagged: ['PANEL'] });
    }
    expect(r.rates.items.get('PANEL')!.check).toBe(SUPPLY_UNASSIGNED);
    expect(r.health.suppliersUnassigned).toEqual(['PANEL']);
    expect(r.health.suppliersWithoutQuote).toEqual([]);
  });
});

describe('a supplier assignment', () => {
  it('for the whole program splits an item between suppliers by their shares', () => {
    const r = calculateProgram(input([{ itemCode: 'PANEL', suppliers: [{ supplier: 'Alpha', share: 0.6 }, { supplier: 'Beta', share: 0.4 }] }]));
    const rows = panelRows(r);
    // 0.6 × 50 + 0.4 × 55 = 52. One of the two quotes is not signed, so the cost is Quoted.
    for (const id of ['N1', 'N2', 'S1']) {
      expect(rows[id]!.cost).toBeCloseTo(100 * 52, 9);
      expect(rows[id]!.supplierBasis).toBe('Quoted');
      expect(rows[id]!.supply).toEqual({ via: 'program', suppliers: ['Alpha', 'Beta'], flag: '', flagged: [] });
    }
    expect(r.rates.items.get('PANEL')!.check).toBe('OK');
    expect(r.health.suppliersUnassigned).toEqual([]);
  });

  it('on a venue wins over the program, and one on a line wins over its venue', () => {
    const r = calculateProgram(
      input([
        { itemCode: 'PANEL', suppliers: [{ supplier: 'Alpha', share: 0.6 }, { supplier: 'Beta', share: 0.4 }] },
        { venue: 'North', discipline: 'Print', suppliers: [{ supplier: 'Alpha', share: 1 }] },
        { lineId: 'N2', suppliers: [{ supplier: 'Beta', share: 1 }] },
      ]),
    );
    const rows = panelRows(r);
    // N1 is at North: all Alpha, signed. Even a discipline assignment there beats an item assignment further away.
    expect(rows.N1!.cost).toBe(100 * 50);
    expect(rows.N1!.supplierBasis).toBe('Signed');
    expect(rows.N1!.supply!.via).toBe('venue');
    // N2 has its own assignment.
    expect(rows.N2!.cost).toBe(100 * 55);
    expect(rows.N2!.supply).toEqual({ via: 'line', suppliers: ['Beta'], flag: '', flagged: [] });
    // S1 is at South: the program's split.
    expect(rows.S1!.cost).toBeCloseTo(100 * 52, 9);
    expect(rows.S1!.supply!.via).toBe('program');
    // The catalog shows the item as the whole program has it.
    expect(r.rates.items.get('PANEL')!.cost).toBeCloseTo(52, 9);
    expect(r.rates.itemAt('PANEL', { lineId: 'N1', venue: 'North' })!.cost).toBe(50);
    // The line's cost follows its rows: N1 has the panels and 10 crew-days from Beta.
    expect(r.lines.find((l) => l.id === 'N1')!.rcCost).toBe(100 * 50 + 10 * 300);
  });

  it('for an item wins over one for its discipline, which wins over one for everything, at the same place', () => {
    const everything = { venue: 'North', suppliers: [{ supplier: 'Beta', share: 1 }] };
    const discipline = { venue: 'North', discipline: 'Print', suppliers: [{ supplier: 'Alpha', share: 1 }] };
    const item = { venue: 'North', itemCode: 'PANEL', suppliers: [{ supplier: 'Beta', share: 1 }] };
    expect(panelRows(calculateProgram(input([everything]))).N1!.cost).toBe(100 * 55);
    expect(panelRows(calculateProgram(input([everything, discipline]))).N1!.cost).toBe(100 * 50);
    expect(panelRows(calculateProgram(input([discipline, everything, item]))).N1!.cost).toBe(100 * 55);
    // A discipline the item is not in does not reach it.
    const other = calculateProgram(input([{ venue: 'North', discipline: 'Labor', suppliers: [{ supplier: 'Alpha', share: 1 }] }]));
    expect(panelRows(other).N1!.supply!.via).toBe('dearest');
  });

  it('whose supplier has no quote for the item falls back to the estimated cost margin, and is flagged', () => {
    // Everything at North goes to Alpha, who has no quote for CREW.
    const r = calculateProgram(input([{ venue: 'North', suppliers: [{ supplier: 'Alpha', share: 1 }] }]));
    const crew = r.rows.find((x) => x.code === 'CREW')!;
    // 10 crew-days at 500 less the 40% margin.
    expect(crew.cost).toBeCloseTo(10 * 500 * 0.6, 9);
    expect(crew.supplierBasis).toBe('Estimated');
    expect(crew.supply).toEqual({ via: 'venue', suppliers: [], flag: SUPPLY_NO_QUOTE, flagged: ['CREW'] });
    expect(r.health.suppliersWithoutQuote).toEqual(['CREW']);
    expect(r.health.fallbackItemsInUse).toEqual(['CREW']);
    // Away from that venue the item is costed from its quote, so the catalog does not count it as on a fallback.
    expect(r.rates.items.get('CREW')!.costBasis).toBe('Signed');
  });

  it('leaves a supplier with no quote out of a split, and says so', () => {
    const r = calculateProgram(input([{ itemCode: 'PANEL', suppliers: [{ supplier: 'Alpha', share: 0.5 }, { supplier: 'Delta', share: 0.5 }] }]));
    const row = panelRows(r).S1!;
    expect(row.cost).toBe(100 * 50);
    expect(row.supply).toEqual({ via: 'program', suppliers: ['Alpha'], flag: SUPPLY_NO_QUOTE, flagged: ['PANEL'] });
  });

  it('with shares that do not total 100% is blended by their weights, and flagged', () => {
    const r = calculateProgram(input([{ itemCode: 'PANEL', suppliers: [{ supplier: 'Alpha', share: 0.6 }, { supplier: 'Beta', share: 0.2 }] }]));
    // (0.6 × 50 + 0.2 × 55) ÷ 0.8 = 51.25
    expect(panelRows(r).S1!.cost).toBeCloseTo(100 * 51.25, 9);
    expect(r.rates.items.get('PANEL')!.check).toBe(SUPPLY_SHARES);
  });
});

describe('a recipe', () => {
  const recipe: Partial<ProgramInput> = {
    catalog: [
      { code: 'PANEL', discipline: 'Print', unit: 'm2', side: 'Sell', minHireDays: 0, fallbackMarginId: 'MAR' },
      { code: 'BOARD', discipline: 'Materials', unit: 'm2', side: 'Cost', minHireDays: 0, fallbackMarginId: '' },
      { code: 'INK', discipline: 'Materials', unit: 'm2', side: 'Cost', minHireDays: 0, fallbackMarginId: '' },
    ],
    clientRates: [{ itemCode: 'PANEL', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 100 }],
    supplierRates: [
      { supplier: 'Alpha', itemCode: 'BOARD', status: 'Signed', rate: 20 },
      { supplier: 'Beta', itemCode: 'BOARD', status: 'Signed', rate: 24 },
      { supplier: 'Alpha', itemCode: 'INK', status: 'Signed', rate: 5 },
      { supplier: 'Beta', itemCode: 'INK', status: 'Quoted', rate: 4 },
    ],
    recipes: [
      { clientItem: 'PANEL', component: 'BOARD', factor: 1.1 },
      { clientItem: 'PANEL', component: 'INK', factor: 1 },
    ],
    laborRows: [],
  };

  it('costs each component at its dearest quote when nothing is assigned', () => {
    const r = calculateProgram(input([], recipe));
    const row = panelRows(r).N1!;
    // 1.1 × 24 + 1 × 5 = 31.4
    expect(row.cost).toBeCloseTo(100 * 31.4, 9);
    expect(row.supply).toEqual({ via: 'dearest', suppliers: ['Beta', 'Alpha'], flag: SUPPLY_UNASSIGNED, flagged: ['BOARD', 'INK'] });
    expect(r.health.suppliersUnassigned).toEqual(['BOARD', 'INK']);
  });

  it('costs its components from the supplier assigned to the row', () => {
    // North's print goes to Beta: the panel's board and ink are Beta's. 1.1 × 24 + 4 = 30.4, and Beta's ink is only quoted.
    const r = calculateProgram(input([{ venue: 'North', discipline: 'Print', suppliers: [{ supplier: 'Beta', share: 1 }] }], recipe));
    const row = panelRows(r).N1!;
    expect(row.cost).toBeCloseTo(100 * 30.4, 9);
    expect(row.supplierBasis).toBe('Quoted');
    expect(row.supply).toEqual({ via: 'venue', suppliers: ['Beta'], flag: '', flagged: [] });
  });

  it('lets an assignment for a component itself win at the same place', () => {
    const r = calculateProgram(
      input(
        [
          { venue: 'North', itemCode: 'PANEL', suppliers: [{ supplier: 'Beta', share: 1 }] },
          { venue: 'North', itemCode: 'INK', suppliers: [{ supplier: 'Alpha', share: 1 }] },
        ],
        recipe,
      ),
    );
    // Board from Beta (24), ink from Alpha (5): 1.1 × 24 + 5 = 31.4, all signed.
    const row = panelRows(r).N1!;
    expect(row.cost).toBeCloseTo(100 * 31.4, 9);
    expect(row.supplierBasis).toBe('Signed');
    expect(row.supply!.suppliers).toEqual(['Beta', 'Alpha']);
  });
});

describe('a rental item and a mix', () => {
  it('pick the dearest rental quote by what a day costs, and a mix carries its parts suppliers', () => {
    const r = calculateProgram(
      input([], {
        catalog: [
          { code: 'PANEL', discipline: 'Print', unit: 'm2', side: 'Both', minHireDays: 0, fallbackMarginId: 'MAR' },
          { code: 'MESH', discipline: 'Print', unit: 'm2', side: 'Both', minHireDays: 0, fallbackMarginId: 'MAR' },
          { code: 'LIFT', discipline: 'Machinery', unit: 'machine-day', side: 'Both', minHireDays: 0, fallbackMarginId: 'MAR', pricing: 'Rental' },
        ],
        clientRates: [
          { itemCode: 'PANEL', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 100 },
          { itemCode: 'MESH', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 40 },
          { itemCode: 'LIFT', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 200 },
        ],
        supplierRates: [
          { supplier: 'Alpha', itemCode: 'PANEL', status: 'Signed', rate: 50 },
          { supplier: 'Beta', itemCode: 'PANEL', status: 'Quoted', rate: 55 },
          { supplier: 'Alpha', itemCode: 'MESH', status: 'Signed', rate: 10 },
          { supplier: 'Alpha', itemCode: 'LIFT', status: 'Signed', rate: 90 },
          { supplier: 'Beta', itemCode: 'LIFT', status: 'Signed', rate: 120 },
        ],
        mixes: [{ code: 'MIX' }],
        mixComponents: [
          { mixCode: 'MIX', itemCode: 'PANEL', share: 0.5 },
          { mixCode: 'MIX', itemCode: 'MESH', share: 0.5 },
        ],
        printRows: [{ lineId: 'N1', code: 'MIX', quantity: 10 }],
        laborRows: [],
        equipmentRows: [{ lineId: 'N1', code: 'LIFT', units: 1, days: 3 }],
      }),
    );
    const lift = r.rows.find((x) => x.code === 'LIFT')!;
    expect(lift.cost).toBe(3 * 120);
    expect(lift.supply!.suppliers).toEqual(['Beta']);
    const mix = r.rows.find((x) => x.code === 'MIX')!;
    // Half panel at its dearest quote (55), half mesh at its only one (10).
    expect(mix.cost).toBeCloseTo(10 * (0.5 * 55 + 0.5 * 10), 9);
    expect(mix.supply).toEqual({ via: 'several', suppliers: ['Beta', 'Alpha'], flag: SUPPLY_UNASSIGNED, flagged: ['PANEL'] });
    expect(r.health.suppliersUnassigned).toEqual(['LIFT', 'PANEL']);
  });
});

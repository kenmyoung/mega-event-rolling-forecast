// Expense lines: cost only, from cost rows. All values are fictional.

import { describe, expect, it } from 'vitest';
import { calculateProgram, type ExpenseRow, type ForecastLine, type ProgramInput, type PurchaseOrder } from '../src/index.js';

const band = { low: 0, high: 0 };

function input(rows: ExpenseRow[], extra: Partial<ProgramInput> = {}): ProgramInput {
  const line: ForecastLine = {
    id: 'EXP-1', venue: 'Program-wide', workstream: 'Office', category: 'Travel', subcategory: '', startMonth: '2030-04', endMonth: '2030-09',
    model: 'Expense', revenueAssumptionId: '', marginAssumptionId: '',
  };
  return {
    settings: { name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0, phasingStart: '2030-01', phasingMonths: 12 },
    bands: {
      quantity: { Approved: band },
      clientRate: { Agreed: band },
      supplierRate: { Signed: band, Quoted: { low: -0.05, high: 0.05 }, Estimated: { low: -0.1, high: 0.25 } },
      lumpSum: { 'PO issued': { low: -0.02, high: 0.05 } },
    },
    assumptions: [{ id: 'TRIP', version: 1, status: 'Active', value: 1800 }],
    catalog: [], clientRates: [], supplierRates: [], recipes: [], mixes: [], mixComponents: [], printRows: [], laborRows: [], equipmentRows: [],
    lines: [line], commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
    expenseRows: rows,
    ...extra,
  };
}

const trips: ExpenseRow = { id: 'r1', lineId: 'EXP-1', description: 'Site visits', quantity: 12, unit: 'trip', unitCost: 0, unitCostAssumptionId: 'TRIP', basis: 'Estimated', month: null };
const licences: ExpenseRow = { id: 'r2', lineId: 'EXP-1', description: 'Licences', quantity: 20, unit: 'user', unitCost: 600, basis: 'Signed', month: '2030-01' };
const po = (amount: number, invoiced = 0): PurchaseOrder => ({ poNumber: 'PO1', lineId: 'EXP-1', status: 'Open', amount, sellValueCovered: 0, supplierInvoiced: invoiced });

describe('expense lines', () => {
  it('costs rows at quantity × unit cost with no revenue, and lowers GP', () => {
    const r = calculateProgram(input([trips, licences]));
    const l = r.lines[0]!;
    expect(l.revenueEac).toBe(0);
    expect(l.costEac).toBe(21_600 + 12_000);
    expect(l.grossProfit).toBe(-33_600);
    expect(r.kpis.costEac).toBe(33_600);
    expect(r.expenseRows.map((x) => x.unitCost)).toEqual([1800, 600]);
    expect(l.costSigned).toBe(12_000);
    expect(l.costFallback).toBe(21_600);
    expect(l.downsideCost).toBeCloseTo(21_600 * 1.25 + 12_000, 6);
    expect(l.check).toBe('OK');
  });

  it('phases rows by month, or evenly over the line', () => {
    const r = calculateProgram(input([trips, licences]));
    expect(r.phasing.cost[0]).toBe(12_000); // January
    expect(r.phasing.cost[3]).toBeCloseTo(3_600, 6); // April
    expect(r.phasing.cost[8]).toBeCloseTo(3_600, 6); // September
    expect(r.phasing.unphasedCost).toBeCloseTo(0, 6);
  });

  it('counts committed cost and only what is still planned beyond it', () => {
    const r = calculateProgram(input([licences], { purchaseOrders: [po(10_000, 4_000)] }));
    const l = r.lines[0]!;
    expect(l.committedCost).toBe(10_000);
    expect(l.etc).toBe(2_000);
    expect(l.costEac).toBe(12_000);
    expect(l.costActual).toBe(4_000);
    expect(l.costOpenPO).toBe(6_000);
    const over = calculateProgram(input([licences], { purchaseOrders: [po(15_000)] })).lines[0]!;
    expect(over.costEac).toBe(15_000);
    expect(over.check).toBe('Committed above plan');
    expect(calculateProgram(input([licences], { purchaseOrders: [po(15_000)] })).health).toMatchObject({ expenseOverPlan: 1, expenseNoRows: 0 });
    expect(calculateProgram(input([])).health).toMatchObject({ expenseOverPlan: 0, expenseNoRows: 1 });
  });

  it('flags a line with no rows, and rows with nowhere to phase', () => {
    expect(calculateProgram(input([])).lines[0]!.check).toBe('No cost rows');
    const noDates = input([trips]);
    noDates.lines[0] = { ...noDates.lines[0]!, startMonth: null, endMonth: null };
    expect(calculateProgram(noDates).lines[0]!.check).toBe('Missing / invalid phasing dates');
  });
});

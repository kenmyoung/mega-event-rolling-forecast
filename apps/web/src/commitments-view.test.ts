import { describe, expect, it } from 'vitest';
import type { Commitment, PurchaseOrder } from './api';
import { commitmentTotals, filterCommitments, filterPos, poTotals } from './commitments-view';

const po = (p: Partial<PurchaseOrder>): PurchaseOrder => ({
  id: p.poNumber ?? 'x', poNumber: 'PO', description: '', supplierId: null, supplier: '', supplierRetired: false, lineId: 'l1', lineCode: 'L-1', status: 'Open', amount: 0, sellValueCovered: 0, issuedOn: null, note: '', version: 1, invoiced: 0, remaining: 0, overInvoiced: false, ...p,
});
const cc = (c: Partial<Commitment>): Commitment => ({ id: c.reference ?? 'x', reference: 'C', lineId: 'l1', lineCode: 'L-1', teamId: null, team: '', amount: 0, date: null, note: '', version: 1, ...c });

describe('filterPos', () => {
  it('finds an order by its description as well as its number and supplier', () => {
    const pos = [po({ poNumber: 'A', description: 'Fence scrim, first run', supplier: 'Print Co' }), po({ poNumber: 'B', supplier: 'Rental Co' })];
    expect(filterPos(pos, 'scrim', '', '').map((p) => p.poNumber)).toEqual(['A']);
    expect(filterPos(pos, 'rental', '', '').map((p) => p.poNumber)).toEqual(['B']);
  });
});

describe('poTotals', () => {
  it('leaves out cancelled POs and counts open remaining only', () => {
    const t = poTotals([
      po({ poNumber: 'A', amount: 100, invoiced: 40, remaining: 60 }),
      po({ poNumber: 'B', amount: 50, invoiced: 70, remaining: -20, overInvoiced: true }),
      po({ poNumber: 'C', amount: 30, status: 'Closed', invoiced: 30 }),
      po({ poNumber: 'D', amount: 999, status: 'Cancelled' }),
    ]);
    expect(t).toEqual({ count: 3, committed: 180, invoiced: 140, openRemaining: 60, overInvoiced: 1 });
  });
});

describe('commitmentTotals', () => {
  it('totals client invoices, and counts the lines they are on', () => {
    expect(commitmentTotals([cc({ amount: 10 }), cc({ lineId: 'l2', amount: 50 }), cc({ amount: 5 }), cc({ lineId: null, lineCode: '', teamId: 't1', team: 'Logistics', amount: 1 })])).toEqual({ total: 66, count: 4, lines: 2, teams: 1 });
  });
});

describe('filters', () => {
  it('search supplier, number and line; filter by line and status', () => {
    const pos = [po({ poNumber: 'PO-1', supplier: 'Acme Print' }), po({ poNumber: 'PO-2', lineId: 'l2', lineCode: 'L-2', status: 'Closed' })];
    expect(filterPos(pos, 'acme', '', '').map((p) => p.poNumber)).toEqual(['PO-1']);
    expect(filterPos(pos, '', 'l2', '').map((p) => p.poNumber)).toEqual(['PO-2']);
    expect(filterPos(pos, '', '', 'Open').map((p) => p.poNumber)).toEqual(['PO-1']);
    const rows = [cc({ reference: 'CC-1' }), cc({ reference: 'CC-2', lineId: 'l2' })];
    expect(filterCommitments(rows, 'cc-2', '').map((r) => r.reference)).toEqual(['CC-2']);
    expect(filterCommitments(rows, '', 'l1').map((r) => r.reference)).toEqual(['CC-1']);
    const team = cc({ reference: 'CC-3', lineId: null, lineCode: '', teamId: 't1', team: 'Logistics' });
    expect(filterCommitments([...rows, team], 'logistics', '').map((r) => r.reference)).toEqual(['CC-3']);
    expect(filterCommitments([...rows, team], '', 'team:t1').map((r) => r.reference)).toEqual(['CC-3']);
    expect(filterCommitments([...rows, team], '', 'line:l2').map((r) => r.reference)).toEqual(['CC-2']);
  });
});

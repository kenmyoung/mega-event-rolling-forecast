import { describe, expect, it } from 'vitest';
import type { Commitment, PurchaseOrder } from './api';
import { commitmentTotals, filterCommitments, filterPos, poTotals } from './commitments-view';

const po = (p: Partial<PurchaseOrder>): PurchaseOrder => ({
  id: p.poNumber ?? 'x', poNumber: 'PO', supplier: '', lineId: 'l1', lineCode: 'L-1', status: 'Open', amount: 0, sellValueCovered: 0, issuedOn: null, note: '', version: 1, invoiced: 0, remaining: 0, overInvoiced: false, ...p,
});
const cc = (c: Partial<Commitment>): Commitment => ({ id: c.reference ?? 'x', reference: 'C', lineId: 'l1', lineCode: 'L-1', type: 'Budget Approved', amount: 0, date: null, note: '', version: 1, ...c });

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
  it('totals by type, largest first', () => {
    expect(commitmentTotals([cc({ amount: 10 }), cc({ type: 'Fixed Contract', amount: 50 }), cc({ amount: 5 })])).toEqual({ total: 65, byType: [['Fixed Contract', 50], ['Budget Approved', 15]] });
  });
});

describe('filters', () => {
  it('search supplier, number and line; filter by line and status or type', () => {
    const pos = [po({ poNumber: 'PO-1', supplier: 'Acme Print' }), po({ poNumber: 'PO-2', lineId: 'l2', lineCode: 'L-2', status: 'Closed' })];
    expect(filterPos(pos, 'acme', '', '').map((p) => p.poNumber)).toEqual(['PO-1']);
    expect(filterPos(pos, '', 'l2', '').map((p) => p.poNumber)).toEqual(['PO-2']);
    expect(filterPos(pos, '', '', 'Open').map((p) => p.poNumber)).toEqual(['PO-1']);
    const rows = [cc({ reference: 'CC-1' }), cc({ reference: 'CC-2', type: 'Fixed Contract' })];
    expect(filterCommitments(rows, 'cc-2', '', '').map((r) => r.reference)).toEqual(['CC-2']);
    expect(filterCommitments(rows, '', '', 'Budget Approved').map((r) => r.reference)).toEqual(['CC-1']);
  });
});

// Totals and filters for the purchase orders and invoices screen.

import type { Commitment, PurchaseOrder } from './api';

export function poTotals(pos: PurchaseOrder[]) {
  const live = pos.filter((p) => p.status !== 'Cancelled');
  const open = live.filter((p) => p.status === 'Open');
  return {
    count: live.length,
    committed: live.reduce((s, p) => s + p.amount, 0),
    invoiced: live.reduce((s, p) => s + p.invoiced, 0),
    openRemaining: open.reduce((s, p) => s + Math.max(0, p.remaining), 0),
    overInvoiced: live.filter((p) => p.overInvoiced).length,
  };
}

/** Client invoices: what has been invoiced in all, and across how many lines. */
export function commitmentTotals(rows: Commitment[]) {
  return { total: rows.reduce((s, r) => s + r.amount, 0), count: rows.length, lines: new Set(rows.map((r) => r.lineId)).size };
}

const has = (needle: string, ...fields: string[]) => !needle || fields.some((f) => f.toLowerCase().includes(needle));

export function filterPos(pos: PurchaseOrder[], q: string, lineId: string, status: string) {
  const n = q.trim().toLowerCase();
  return pos.filter((p) => has(n, p.poNumber, p.description, p.supplier, p.lineCode, p.note) && (!lineId || p.lineId === lineId) && (!status || p.status === status));
}

export function filterCommitments(rows: Commitment[], q: string, lineId: string) {
  const n = q.trim().toLowerCase();
  return rows.filter((r) => has(n, r.reference, r.lineCode, r.note) && (!lineId || r.lineId === lineId));
}

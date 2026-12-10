// Totals and filters for the commitments and purchase orders screen.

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

export function commitmentTotals(rows: Commitment[]) {
  const byType = new Map<string, number>();
  for (const r of rows) byType.set(r.type, (byType.get(r.type) ?? 0) + r.amount);
  return { total: rows.reduce((s, r) => s + r.amount, 0), byType: [...byType.entries()].sort((a, b) => b[1] - a[1]) };
}

const has = (needle: string, ...fields: string[]) => !needle || fields.some((f) => f.toLowerCase().includes(needle));

export function filterPos(pos: PurchaseOrder[], q: string, lineId: string, status: string) {
  const n = q.trim().toLowerCase();
  return pos.filter((p) => has(n, p.poNumber, p.supplier, p.lineCode, p.note) && (!lineId || p.lineId === lineId) && (!status || p.status === status));
}

export function filterCommitments(rows: Commitment[], q: string, lineId: string, type: string) {
  const n = q.trim().toLowerCase();
  return rows.filter((r) => has(n, r.reference, r.lineCode, r.note) && (!lineId || r.lineId === lineId) && (!type || r.type === type));
}

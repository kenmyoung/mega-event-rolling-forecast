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

/** Client invoices: what has been invoiced in all, and across how many lines and workstream teams. */
export function commitmentTotals(rows: Commitment[]) {
  return { total: rows.reduce((s, r) => s + r.amount, 0), count: rows.length, lines: new Set(rows.filter((r) => r.lineId).map((r) => r.lineId)).size, teams: new Set(rows.filter((r) => r.teamId).map((r) => r.teamId)).size };
}

/** Where a client invoice sits, as a select holds it: `line:<id>` or `team:<id>`. */
export const invoiceTarget = (c: Pick<Commitment, 'lineId' | 'teamId'>) => (c.teamId ? `team:${c.teamId}` : c.lineId ? `line:${c.lineId}` : '');
/** The body fields for a target a select holds. */
export const targetBody = (target: string) => (target.startsWith('team:') ? { teamId: target.slice(5) } : { lineId: target.slice(5) });

const has = (needle: string, ...fields: string[]) => !needle || fields.some((f) => f.toLowerCase().includes(needle));

export function filterPos(pos: PurchaseOrder[], q: string, lineId: string, status: string) {
  const n = q.trim().toLowerCase();
  return pos.filter((p) => has(n, p.poNumber, p.description, p.supplier, p.lineCode, p.note) && (!lineId || p.lineId === lineId) && (!status || p.status === status));
}

/** `target` is '' for all, a line's id, or `line:<id>` / `team:<id>`. */
export function filterCommitments(rows: Commitment[], q: string, target: string) {
  const n = q.trim().toLowerCase();
  const want = target && !target.includes(':') ? `line:${target}` : target;
  return rows.filter((r) => has(n, r.reference, r.lineCode, r.team, r.note) && (!want || invoiceTarget(r) === want));
}

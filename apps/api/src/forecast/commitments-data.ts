// Reads client commitments, purchase orders and invoices into the engine's
// shapes, and loads engine-shaped data (used by tests and seeds).

import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ClientCommitment, PurchaseOrder } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { clientCommitments, forecastLines, purchaseOrders, supplierInvoices } from '../db/schema.js';

export async function readCommitmentData(db: Db, programId: string) {
  const [lines, commitments, pos] = await Promise.all([
    db.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
    db.select().from(clientCommitments).where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt))),
    db.select().from(purchaseOrders).where(and(eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt))),
  ]);
  const invoices = pos.length
    ? await db.select().from(supplierInvoices).where(and(inArray(supplierInvoices.purchaseOrderId, pos.map((p) => p.id)), isNull(supplierInvoices.deletedAt)))
    : [];
  const lineCode = new Map(lines.map((l) => [l.id, l.code]));
  const invoiced = new Map<string, number>();
  for (const i of invoices) invoiced.set(i.purchaseOrderId, (invoiced.get(i.purchaseOrderId) ?? 0) + Number(i.amount));
  const data = {
    commitments: commitments
      .filter((c) => lineCode.has(c.lineId))
      .map((c): ClientCommitment => ({ id: c.reference, lineId: lineCode.get(c.lineId)!, type: c.type as ClientCommitment['type'], amount: Number(c.amount) })),
    purchaseOrders: pos
      .filter((p) => lineCode.has(p.lineId))
      .map((p): PurchaseOrder => ({
        poNumber: p.poNumber, supplier: p.supplier, lineId: lineCode.get(p.lineId)!, status: p.status as PurchaseOrder['status'],
        amount: Number(p.amount), sellValueCovered: Number(p.sellValueCovered), supplierInvoiced: invoiced.get(p.id) ?? 0,
      })),
  };
  return { data, commitments, pos, invoices, invoiced, lineCode };
}

/**
 * Loads engine-shaped commitments and POs. A PO's invoiced total becomes one
 * opening-balance invoice. Lines are matched by code. Run inside a transaction.
 */
export async function loadCommitmentData(
  tx: Db,
  programId: string,
  actorId: string | null,
  data: { commitments: ClientCommitment[]; purchaseOrders: PurchaseOrder[] },
) {
  const by = { createdBy: actorId, updatedBy: actorId };
  const lines = await tx.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
  const lineId = new Map(lines.map((l) => [l.code, l.id]));
  const commitments = data.commitments.filter((c) => lineId.has(c.lineId));
  if (commitments.length) {
    await tx.insert(clientCommitments).values(commitments.map((c) => ({ programId, reference: c.id, lineId: lineId.get(c.lineId)!, type: c.type, amount: String(c.amount), ...by })));
  }
  for (const p of data.purchaseOrders.filter((p) => lineId.has(p.lineId))) {
    const [po] = await tx
      .insert(purchaseOrders)
      .values({ programId, poNumber: p.poNumber, supplier: p.supplier ?? '', lineId: lineId.get(p.lineId)!, status: p.status || 'Open', amount: String(p.amount), sellValueCovered: String(p.sellValueCovered), ...by })
      .returning();
    if (p.supplierInvoiced) {
      await tx.insert(supplierInvoices).values({ programId, purchaseOrderId: po!.id, invoiceNumber: 'OPENING', amount: String(p.supplierInvoiced), note: 'Opening balance', ...by });
    }
  }
}

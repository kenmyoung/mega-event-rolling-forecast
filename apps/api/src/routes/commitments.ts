// Client commitments, purchase orders and supplier invoices (CMT-01 to CMT-04).
// These carry money on both sides, so reading needs costs.view and writing
// needs commitments.manage. Venue roles never see them.

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  can,
  commitmentCreateSchema,
  commitmentUpdateSchema,
  deleteSchema,
  invoiceCreateSchema,
  purchaseOrderCreateSchema,
  purchaseOrderUpdateSchema,
  type Capability,
} from '@rolling-forecast/domain';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { clientCommitments, forecastLines, purchaseOrders, supplierInvoices } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound, type Req } from '../http.js';

type Commitment = typeof clientCommitments.$inferSelect;
type Po = typeof purchaseOrders.$inferSelect;
type Invoice = typeof supplierInvoices.$inferSelect;

const stale = (what: string) => conflict(`This ${what} was changed by someone else. Reload and try again.`);
const num = (v: string | null) => Number(v ?? 0);

function commitmentFields(c: Commitment, lineCode: string) {
  return { id: c.id, reference: c.reference, lineId: c.lineId, lineCode, type: c.type, amount: num(c.amount), date: c.date, note: c.note, version: c.version };
}
function invoiceFields(i: Invoice) {
  return { id: i.id, invoiceNumber: i.invoiceNumber, amount: num(i.amount), invoicedOn: i.invoicedOn, note: i.note, version: i.version };
}
function poFields(p: Po, lineCode: string, invoices: Invoice[]) {
  const invoiced = invoices.reduce((s, i) => s + num(i.amount), 0);
  const amount = num(p.amount);
  return {
    id: p.id, poNumber: p.poNumber, supplier: p.supplier, lineId: p.lineId, lineCode, status: p.status, amount,
    sellValueCovered: num(p.sellValueCovered), issuedOn: p.issuedOn, note: p.note, version: p.version,
    invoiced, remaining: amount - invoiced, overInvoiced: invoiced > amount,
  };
}

export function commitmentRoutes(app: FastifyInstance, db: Db) {
  async function who(req: Req, cap: Capability) {
    const { programId } = req.params as { programId: string };
    const p = await principalFor(db, req, programId);
    if (!can(p, 'costs.view') || !can(p, cap)) throw forbidden();
    return { programId, who: p };
  }

  async function lineCodes(programId: string) {
    const rows = await db.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
    return new Map(rows.map((r) => [r.id, r.code]));
  }
  async function requireLine(programId: string, lineId: string) {
    const [l] = await db.select({ code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.id, lineId), eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
    if (!l) throw new HttpError(400, 'Unknown forecast line');
    return l.code;
  }
  async function requirePo(programId: string, poId: string) {
    const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt)));
    if (!po) throw notFound('Purchase order not found');
    return po;
  }
  async function invoicesFor(poIds: string[]) {
    if (!poIds.length) return [];
    return db.select().from(supplierInvoices).where(and(inArray(supplierInvoices.purchaseOrderId, poIds), isNull(supplierInvoices.deletedAt)));
  }

  // ------------------------------------------------------- client commitments

  app.get('/programs/:programId/commitments', async (req) => {
    const { programId } = await who(req, 'costs.view');
    const { lineId } = req.query as { lineId?: string };
    const [codes, rows] = await Promise.all([
      lineCodes(programId),
      db.select().from(clientCommitments).where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt), lineId ? eq(clientCommitments.lineId, lineId) : undefined)),
    ]);
    return rows.sort((a, b) => a.reference.localeCompare(b.reference)).map((c) => commitmentFields(c, codes.get(c.lineId) ?? ''));
  });

  app.post('/programs/:programId/commitments', async (req, reply) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const body = commitmentCreateSchema.parse(req.body);
    const lineCode = await requireLine(programId, body.lineId);
    const row = await db.transaction(async (tx) => {
      const [c] = await tx.insert(clientCommitments).values({ ...body, programId, amount: String(body.amount), createdBy: p.userId, updatedBy: p.userId }).returning();
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'client_commitment', entityId: c!.id, action: 'create', after: businessFields(c!) });
      return c!;
    });
    reply.status(201);
    return commitmentFields(row, lineCode);
  });

  app.patch('/programs/:programId/commitments/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { version, amount, ...rest } = commitmentUpdateSchema.parse(req.body);
    const [before] = await db.select().from(clientCommitments).where(and(eq(clientCommitments.id, id), eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt)));
    if (!before) throw notFound('Commitment not found');
    const lineCode = await requireLine(programId, rest.lineId ?? before.lineId);
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(clientCommitments)
        .set({ ...rest, ...(amount !== undefined ? { amount: String(amount) } : {}), version: sql`${clientCommitments.version} + 1`, updatedAt: new Date(), updatedBy: p.userId })
        .where(and(eq(clientCommitments.id, id), eq(clientCommitments.version, version)))
        .returning();
      if (!after) throw stale('commitment');
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'client_commitment', entityId: id, action: 'update', before: businessFields(before), after: businessFields(after) });
      return commitmentFields(after, lineCode);
    });
  });

  app.delete('/programs/:programId/commitments/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { reason, version } = deleteSchema.parse(req.body);
    const [before] = await db.select().from(clientCommitments).where(and(eq(clientCommitments.id, id), eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt)));
    if (!before) throw notFound('Commitment not found');
    await db.transaction(async (tx) => {
      const [after] = await tx
        .update(clientCommitments)
        .set({ deletedAt: new Date(), deletedBy: p.userId, deleteReason: reason, version: sql`${clientCommitments.version} + 1` })
        .where(and(eq(clientCommitments.id, id), eq(clientCommitments.version, version)))
        .returning();
      if (!after) throw stale('commitment');
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'client_commitment', entityId: id, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });

  // --------------------------------------------------------- purchase orders

  app.get('/programs/:programId/purchase-orders', async (req) => {
    const { programId } = await who(req, 'costs.view');
    const { lineId, status } = req.query as { lineId?: string; status?: string };
    const [codes, pos] = await Promise.all([
      lineCodes(programId),
      db.select().from(purchaseOrders).where(and(eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt), lineId ? eq(purchaseOrders.lineId, lineId) : undefined, status ? eq(purchaseOrders.status, status) : undefined)),
    ]);
    const invoices = await invoicesFor(pos.map((po) => po.id));
    return pos
      .sort((a, b) => a.poNumber.localeCompare(b.poNumber))
      .map((po) => poFields(po, codes.get(po.lineId) ?? '', invoices.filter((i) => i.purchaseOrderId === po.id)));
  });

  app.get('/programs/:programId/purchase-orders/:id', async (req) => {
    const { programId } = await who(req, 'costs.view');
    const { id } = req.params as { id: string };
    const po = await requirePo(programId, id);
    const [codes, invoices] = await Promise.all([lineCodes(programId), invoicesFor([po.id])]);
    return { ...poFields(po, codes.get(po.lineId) ?? '', invoices), invoices: invoices.sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber)).map(invoiceFields) };
  });

  app.post('/programs/:programId/purchase-orders', async (req, reply) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const body = purchaseOrderCreateSchema.parse(req.body);
    const lineCode = await requireLine(programId, body.lineId);
    const row = await db.transaction(async (tx) => {
      const [po] = await tx
        .insert(purchaseOrders)
        .values({ ...body, programId, amount: String(body.amount), sellValueCovered: String(body.sellValueCovered), createdBy: p.userId, updatedBy: p.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'purchase_order', entityId: po!.id, action: 'create', after: businessFields(po!) });
      return po!;
    });
    reply.status(201);
    return poFields(row, lineCode, []);
  });

  app.patch('/programs/:programId/purchase-orders/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { version, amount, sellValueCovered, ...rest } = purchaseOrderUpdateSchema.parse(req.body);
    const before = await requirePo(programId, id);
    const lineCode = await requireLine(programId, rest.lineId ?? before.lineId);
    const changes: Partial<typeof purchaseOrders.$inferInsert> = { ...rest };
    if (amount !== undefined) changes.amount = String(amount);
    if (sellValueCovered !== undefined) changes.sellValueCovered = String(sellValueCovered);
    const after = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(purchaseOrders)
        .set({ ...changes, version: sql`${purchaseOrders.version} + 1`, updatedAt: new Date(), updatedBy: p.userId })
        .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.version, version)))
        .returning();
      if (!row) throw stale('purchase order');
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'purchase_order', entityId: id, action: 'update', before: businessFields(before), after: businessFields(row) });
      return row;
    });
    return poFields(after, lineCode, await invoicesFor([id]));
  });

  /** Soft-deletes a PO and its invoices, with a reason. */
  app.delete('/programs/:programId/purchase-orders/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { reason, version } = deleteSchema.parse(req.body);
    const before = await requirePo(programId, id);
    await db.transaction(async (tx) => {
      const [after] = await tx
        .update(purchaseOrders)
        .set({ deletedAt: new Date(), deletedBy: p.userId, deleteReason: reason, version: sql`${purchaseOrders.version} + 1` })
        .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.version, version)))
        .returning();
      if (!after) throw stale('purchase order');
      await tx
        .update(supplierInvoices)
        .set({ deletedAt: new Date(), deletedBy: p.userId, deleteReason: `PO deleted: ${reason}`, version: sql`${supplierInvoices.version} + 1` })
        .where(and(eq(supplierInvoices.purchaseOrderId, id), isNull(supplierInvoices.deletedAt)));
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'purchase_order', entityId: id, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });

  // -------------------------------------------------------- supplier invoices

  app.post('/programs/:programId/purchase-orders/:id/invoices', async (req, reply) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const po = await requirePo(programId, id);
    if (po.status === 'Cancelled') throw conflict('This purchase order is cancelled');
    const body = invoiceCreateSchema.parse(req.body);
    const row = await db.transaction(async (tx) => {
      const [i] = await tx.insert(supplierInvoices).values({ ...body, programId, purchaseOrderId: po.id, amount: String(body.amount), createdBy: p.userId, updatedBy: p.userId }).returning();
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'supplier_invoice', entityId: i!.id, action: 'create', after: businessFields(i!) });
      return i!;
    });
    reply.status(201);
    return invoiceFields(row);
  });

  app.delete('/programs/:programId/purchase-orders/:id/invoices/:invoiceId', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id, invoiceId } = req.params as { id: string; invoiceId: string };
    await requirePo(programId, id);
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(supplierInvoices).where(and(eq(supplierInvoices.id, invoiceId), eq(supplierInvoices.purchaseOrderId, id), isNull(supplierInvoices.deletedAt)));
      if (!before) throw notFound('Invoice not found');
      const [after] = await tx
        .update(supplierInvoices)
        .set({ deletedAt: new Date(), deletedBy: p.userId, deleteReason: reason, version: sql`${supplierInvoices.version} + 1` })
        .where(and(eq(supplierInvoices.id, invoiceId), eq(supplierInvoices.version, version)))
        .returning();
      if (!after) throw stale('invoice');
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'supplier_invoice', entityId: invoiceId, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });
}

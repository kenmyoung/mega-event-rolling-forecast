// Client invoices, purchase orders and supplier invoices (CMT-01 to CMT-04).
// These carry money on both sides, so reading needs costs.view and writing
// needs commitments.manage. Venue roles never see them. The client-invoice
// routes keep the path they had when they also held budgets and contracts.
//
// A purchase order links to a supplier record and sits on any line. A client
// invoice sits on a line that earns revenue, or on a workstream's team. The numbers people type (PO
// number, invoice number, client invoice reference) are compared ignoring
// capitals and end spaces.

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
import { clientCommitments, forecastLines, purchaseOrders, referenceItems, supplierInvoices, teamWorkstreams } from '../db/schema.js';
import { assertInvoiceNumbersFree, assertPoNumberFree, assertReferenceFree, requireSupplier, supplierRefs, type SupplierRef } from '../forecast/order-records.js';
import { conflict, forbidden, HttpError, notFound, type Req } from '../http.js';

type Commitment = typeof clientCommitments.$inferSelect;
type Po = typeof purchaseOrders.$inferSelect;
type Invoice = typeof supplierInvoices.$inferSelect;

const stale = (what: string) => conflict(`This ${what} was changed by someone else. Reload and try again.`);
const num = (v: string | null) => Number(v ?? 0);

/** `lineCode` is the line's code, or '' on a team; `team` is the team's workstream, or '' on a line. */
function commitmentFields(c: Commitment, lineCode: string, team = '') {
  return { id: c.id, reference: c.reference, lineId: c.lineId, lineCode, teamId: c.teamId, team, amount: num(c.amount), date: c.date, note: c.note, version: c.version };
}
function invoiceFields(i: Invoice) {
  return { id: i.id, invoiceNumber: i.invoiceNumber, amount: num(i.amount), invoicedOn: i.invoicedOn, note: i.note, version: i.version };
}
function poFields(p: Po, lineCode: string, invoices: Invoice[], supplier: SupplierRef | undefined) {
  const invoiced = invoices.reduce((s, i) => s + num(i.amount), 0);
  const amount = num(p.amount);
  return {
    id: p.id, poNumber: p.poNumber, description: p.description,
    // The supplier record's name as it is now. An order from before orders linked to suppliers that named none has no supplier yet.
    supplierId: p.supplierId, supplier: supplier?.name ?? '', supplierRetired: !!supplier?.retired,
    lineId: p.lineId, lineCode, status: p.status, amount,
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
    const [l] = await db.select({ code: forecastLines.code, model: forecastLines.model }).from(forecastLines).where(and(eq(forecastLines.id, lineId), eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
    if (!l) throw new HttpError(400, 'Unknown forecast line');
    return l;
  }
  /** A client invoice sits on a line that earns revenue: Rate card or Fixed. */
  async function requireRevenueLine(programId: string, lineId: string) {
    const l = await requireLine(programId, lineId);
    if (l.model === 'Expense') throw new HttpError(400, `${l.code} is an Expense line, which earns no revenue. Put the client invoice on a Rate card or Fixed line.`);
    return l;
  }
  /** Each live workstream team of the program by id, with its workstream's name. */
  async function teamNames(programId: string) {
    const rows = await db
      .select({ id: teamWorkstreams.id, name: referenceItems.value })
      .from(teamWorkstreams)
      .innerJoin(referenceItems, eq(referenceItems.id, teamWorkstreams.workstreamId))
      .where(and(eq(teamWorkstreams.programId, programId), isNull(teamWorkstreams.deletedAt)));
    return new Map(rows.map((r) => [r.id, r.name]));
  }
  async function requireTeam(programId: string, teamId: string) {
    const name = (await teamNames(programId)).get(teamId);
    if (name === undefined) throw new HttpError(400, 'Unknown workstream team');
    return name;
  }
  /** Where an invoice sits: a line's code, or a team's workstream. */
  async function targetOf(programId: string, t: { lineId?: string | null; teamId?: string | null }, check: boolean) {
    if (t.teamId) return { lineCode: '', team: await requireTeam(programId, t.teamId) };
    const l = check ? await requireRevenueLine(programId, t.lineId!) : await requireLine(programId, t.lineId!);
    return { lineCode: l.code, team: '' };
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
    const { lineId, teamId } = req.query as { lineId?: string; teamId?: string };
    const [codes, teams, rows] = await Promise.all([
      lineCodes(programId),
      teamNames(programId),
      db
        .select()
        .from(clientCommitments)
        .where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt), lineId ? eq(clientCommitments.lineId, lineId) : undefined, teamId ? eq(clientCommitments.teamId, teamId) : undefined)),
    ]);
    return rows.sort((a, b) => a.reference.localeCompare(b.reference)).map((c) => commitmentFields(c, codes.get(c.lineId ?? '') ?? '', teams.get(c.teamId ?? '') ?? ''));
  });

  app.post('/programs/:programId/commitments', async (req, reply) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const body = commitmentCreateSchema.parse(req.body);
    const { lineCode, team } = await targetOf(programId, body, true);
    await assertReferenceFree(db, programId, body.reference);
    const row = await db.transaction(async (tx) => {
      const [c] = await tx
        .insert(clientCommitments)
        .values({ ...body, lineId: body.lineId ?? null, teamId: body.teamId ?? null, programId, amount: String(body.amount), createdBy: p.userId, updatedBy: p.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'client_commitment', entityId: c!.id, action: 'create', after: businessFields(c!) });
      return c!;
    });
    reply.status(201);
    return commitmentFields(row, lineCode, team);
  });

  app.patch('/programs/:programId/commitments/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { version, amount, lineId, teamId, ...rest } = commitmentUpdateSchema.parse(req.body);
    const [before] = await db.select().from(clientCommitments).where(and(eq(clientCommitments.id, id), eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt)));
    if (!before) throw notFound('Client invoice not found');
    // Naming a line moves the invoice off a team, and naming a team moves it off a line.
    const target = lineId ? { lineId, teamId: null } : teamId ? { lineId: null, teamId } : { lineId: before.lineId, teamId: before.teamId };
    // An invoice from before the rule stays where it is; one that moves goes to a line that earns revenue.
    const moved = target.lineId !== before.lineId || target.teamId !== before.teamId;
    const { lineCode, team } = await targetOf(programId, target, moved);
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(clientCommitments)
        .set({ ...rest, ...target, ...(amount !== undefined ? { amount: String(amount) } : {}), version: sql`${clientCommitments.version} + 1`, updatedAt: new Date(), updatedBy: p.userId })
        .where(and(eq(clientCommitments.id, id), eq(clientCommitments.version, version)))
        .returning();
      if (!after) throw stale('client invoice');
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'client_commitment', entityId: id, action: 'update', before: businessFields(before), after: businessFields(after) });
      return commitmentFields(after, lineCode, team);
    });
  });

  app.delete('/programs/:programId/commitments/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { reason, version } = deleteSchema.parse(req.body);
    const [before] = await db.select().from(clientCommitments).where(and(eq(clientCommitments.id, id), eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt)));
    if (!before) throw notFound('Client invoice not found');
    await db.transaction(async (tx) => {
      const [after] = await tx
        .update(clientCommitments)
        .set({ deletedAt: new Date(), deletedBy: p.userId, deleteReason: reason, version: sql`${clientCommitments.version} + 1` })
        .where(and(eq(clientCommitments.id, id), eq(clientCommitments.version, version)))
        .returning();
      if (!after) throw stale('client invoice');
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'client_commitment', entityId: id, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });

  // --------------------------------------------------------- purchase orders

  app.get('/programs/:programId/purchase-orders', async (req) => {
    const { programId } = await who(req, 'costs.view');
    const { lineId, status } = req.query as { lineId?: string; status?: string };
    const [codes, pos, supplierOf] = await Promise.all([
      lineCodes(programId),
      db.select().from(purchaseOrders).where(and(eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt), lineId ? eq(purchaseOrders.lineId, lineId) : undefined, status ? eq(purchaseOrders.status, status) : undefined)),
      supplierRefs(db, programId),
    ]);
    const invoices = await invoicesFor(pos.map((po) => po.id));
    return pos
      .sort((a, b) => a.poNumber.localeCompare(b.poNumber))
      .map((po) => poFields(po, codes.get(po.lineId) ?? '', invoices.filter((i) => i.purchaseOrderId === po.id), supplierOf.get(po.supplierId ?? '')));
  });

  app.get('/programs/:programId/purchase-orders/:id', async (req) => {
    const { programId } = await who(req, 'costs.view');
    const { id } = req.params as { id: string };
    const po = await requirePo(programId, id);
    const [codes, invoices, supplierOf] = await Promise.all([lineCodes(programId), invoicesFor([po.id]), supplierRefs(db, programId)]);
    return { ...poFields(po, codes.get(po.lineId) ?? '', invoices, supplierOf.get(po.supplierId ?? '')), invoices: invoices.sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber)).map(invoiceFields) };
  });

  app.post('/programs/:programId/purchase-orders', async (req, reply) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const body = purchaseOrderCreateSchema.parse(req.body);
    const line = await requireLine(programId, body.lineId);
    const supplier = await requireSupplier(db, programId, body.supplierId);
    await assertPoNumberFree(db, programId, body.poNumber);
    // An Expense line earns no revenue, so an order on one covers none.
    const covered = line.model === 'Expense' ? 0 : body.sellValueCovered;
    const row = await db.transaction(async (tx) => {
      const [po] = await tx
        .insert(purchaseOrders)
        .values({ ...body, programId, amount: String(body.amount), sellValueCovered: String(covered), createdBy: p.userId, updatedBy: p.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'purchase_order', entityId: po!.id, action: 'create', after: businessFields(po!) });
      return po!;
    });
    reply.status(201);
    return poFields(row, line.code, [], supplier);
  });

  app.patch('/programs/:programId/purchase-orders/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { version, amount, sellValueCovered, ...rest } = purchaseOrderUpdateSchema.parse(req.body);
    const before = await requirePo(programId, id);
    const line = await requireLine(programId, rest.lineId ?? before.lineId);
    // Every order that is edited has a supplier: one from before the link that named none is given one with its first edit.
    const supplierId = rest.supplierId ?? before.supplierId;
    if (!supplierId) throw new HttpError(400, 'Pick a supplier for this purchase order.');
    const supplier = await requireSupplier(db, programId, supplierId, before.supplierId);
    if (rest.poNumber !== undefined && rest.poNumber !== before.poNumber) await assertPoNumberFree(db, programId, rest.poNumber, id);
    const changes: Partial<typeof purchaseOrders.$inferInsert> = { ...rest };
    if (amount !== undefined) changes.amount = String(amount);
    if (sellValueCovered !== undefined) changes.sellValueCovered = String(sellValueCovered);
    if (line.model === 'Expense') changes.sellValueCovered = '0';
    const after = await db.transaction(async (tx) => {
      // The order's invoices follow it to its supplier, where each number is entered once.
      if (supplierId !== before.supplierId) {
        const numbers = (await tx.select({ n: supplierInvoices.invoiceNumber }).from(supplierInvoices).where(and(eq(supplierInvoices.purchaseOrderId, id), isNull(supplierInvoices.deletedAt)))).map((i) => i.n);
        if (numbers.length) await assertInvoiceNumbersFree(tx as Db, programId, { purchaseOrderId: id, supplierId, supplierName: supplier.name, numbers, adding: false });
      }
      const [row] = await tx
        .update(purchaseOrders)
        .set({ ...changes, version: sql`${purchaseOrders.version} + 1`, updatedAt: new Date(), updatedBy: p.userId })
        .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.version, version)))
        .returning();
      if (!row) throw stale('purchase order');
      await audit(tx as Db, { programId, actorId: p.userId, entity: 'purchase_order', entityId: id, action: 'update', before: businessFields(before), after: businessFields(row) });
      return row;
    });
    return poFields(after, line.code, await invoicesFor([id]), supplier);
  });

  /** Deletes a PO that has no supplier invoices, with a reason. One with invoices is cancelled or closed instead. */
  app.delete('/programs/:programId/purchase-orders/:id', async (req) => {
    const { programId, who: p } = await who(req, 'commitments.manage');
    const { id } = req.params as { id: string };
    const { reason, version } = deleteSchema.parse(req.body);
    const before = await requirePo(programId, id);
    await db.transaction(async (tx) => {
      const has = (await tx.select({ id: supplierInvoices.id }).from(supplierInvoices).where(and(eq(supplierInvoices.purchaseOrderId, id), isNull(supplierInvoices.deletedAt)))).length;
      if (has) throw conflict(`${before.poNumber} has ${has} supplier ${has === 1 ? 'invoice' : 'invoices'}. Cancel or close the order instead, or remove its invoices first.`);
      const [after] = await tx
        .update(purchaseOrders)
        .set({ deletedAt: new Date(), deletedBy: p.userId, deleteReason: reason, version: sql`${purchaseOrders.version} + 1` })
        .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.version, version)))
        .returning();
      if (!after) throw stale('purchase order');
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
    const supplierName = (po.supplierId && (await supplierRefs(db, programId)).get(po.supplierId)?.name) || '';
    const row = await db.transaction(async (tx) => {
      await assertInvoiceNumbersFree(tx as Db, programId, { purchaseOrderId: po.id, supplierId: po.supplierId, supplierName, numbers: [body.invoiceNumber], adding: true });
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

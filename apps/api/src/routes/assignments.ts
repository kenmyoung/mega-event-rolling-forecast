// Supplier assignments: who does the work, for the whole program, one venue
// or one line. They name suppliers and decide cost, so reading them needs
// costs.view and changing them needs catalog.manage, the right that maintains
// the catalog and supplier quotes.
//
// Where an assignment applies and what it covers are set when it is made.
// Only its suppliers change afterwards; for another place or cover, remove it
// and add another.

import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can, deleteSchema, supplierAssignmentCreateSchema, supplierAssignmentUpdateSchema, type Principal } from '@rolling-forecast/domain';
import { audit } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { supplierAssignmentShares, supplierAssignments } from '../db/schema.js';
import { conflict, forbidden, notFound } from '../http.js';
import { checkSuppliers, checkTarget, describeAssignment, insertShares, readAssignments, suppliersWithoutQuote, type AssignmentRecord } from '../rates/assignments.js';

const stale = () => conflict('This assignment was changed by someone else. Reload and try again.');

function requireCap(who: Principal, cap: Parameters<typeof can>[1]) {
  if (!can(who, cap)) throw forbidden();
}

/** What the audit trail keeps of an assignment: where, what and who, by name. */
const forAudit = (a: AssignmentRecord) => ({ assignment: describeAssignment(a), suppliers: a.suppliers.map((s) => ({ supplier: s.supplier, share: s.share })) });

async function one(db: Db, programId: string, id: string) {
  const [a] = await readAssignments(db, programId, [id]);
  if (!a) throw notFound('Assignment not found');
  return a;
}

const view = (a: AssignmentRecord, missing: Map<string, string[]>) => ({ ...a, withoutQuote: missing.get(a.id) ?? [] });

export function assignmentRoutes(app: FastifyInstance, db: Db) {
  /** Every live assignment of the program: the screens show the ones that reach the place they are about. */
  app.get('/programs/:programId/supplier-assignments', async (req) => {
    const { programId } = req.params as { programId: string };
    requireCap(await principalFor(db, req, programId), 'costs.view');
    const list = await readAssignments(db, programId);
    const missing = await suppliersWithoutQuote(db, programId, list);
    return list.map((a) => view(a, missing));
  });

  app.post('/programs/:programId/supplier-assignments', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { suppliers, ...target } = supplierAssignmentCreateSchema.parse(req.body);
    const made = await db.transaction(async (tx) => {
      const t = tx as Db;
      await checkTarget(t, programId, target);
      await checkSuppliers(t, programId, suppliers);
      const [row] = await tx.insert(supplierAssignments).values({ programId, ...target, createdBy: who.userId, updatedBy: who.userId }).returning({ id: supplierAssignments.id });
      await insertShares(t, row!.id, suppliers);
      const a = await one(t, programId, row!.id);
      await audit(t, { programId, actorId: who.userId, entity: 'supplier_assignment', entityId: a.id, action: 'create', after: forAudit(a) });
      return a;
    });
    reply.status(201);
    return view(made, await suppliersWithoutQuote(db, programId, [made]));
  });

  /** Changes who gets the work: one supplier, or several with a share each. */
  app.patch('/programs/:programId/supplier-assignments/:assignmentId', async (req) => {
    const { programId, assignmentId } = req.params as { programId: string; assignmentId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { suppliers, version } = supplierAssignmentUpdateSchema.parse(req.body);
    const after = await db.transaction(async (tx) => {
      const t = tx as Db;
      const before = await one(t, programId, assignmentId);
      await checkSuppliers(t, programId, suppliers, before.suppliers.map((s) => s.supplierId));
      const [bumped] = await tx
        .update(supplierAssignments)
        .set({ version: sql`${supplierAssignments.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(supplierAssignments.id, assignmentId), eq(supplierAssignments.version, version), isNull(supplierAssignments.deletedAt)))
        .returning({ id: supplierAssignments.id });
      if (!bumped) throw stale();
      await tx.delete(supplierAssignmentShares).where(eq(supplierAssignmentShares.assignmentId, assignmentId));
      await insertShares(t, assignmentId, suppliers);
      const now = await one(t, programId, assignmentId);
      await audit(t, { programId, actorId: who.userId, entity: 'supplier_assignment', entityId: assignmentId, action: 'update', before: forAudit(before), after: forAudit(now) });
      return now;
    });
    return view(after, await suppliersWithoutQuote(db, programId, [after]));
  });

  /** Removes an assignment. The rows it reached are costed from the next closest one, or from their quotes. */
  app.delete('/programs/:programId/supplier-assignments/:assignmentId', async (req) => {
    const { programId, assignmentId } = req.params as { programId: string; assignmentId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const t = tx as Db;
      const before = await one(t, programId, assignmentId);
      const [gone] = await tx
        .update(supplierAssignments)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${supplierAssignments.version} + 1` })
        .where(and(eq(supplierAssignments.id, assignmentId), eq(supplierAssignments.version, version), isNull(supplierAssignments.deletedAt)))
        .returning({ id: supplierAssignments.id });
      if (!gone) throw stale();
      await audit(t, { programId, actorId: who.userId, entity: 'supplier_assignment', entityId: assignmentId, action: 'delete', before: forAudit(before), after: { reason } });
    });
    return { ok: true };
  });
}

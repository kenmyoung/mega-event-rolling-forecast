import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can, CAPABILITIES, capabilitiesOf, isVenueScoped, memberSchema, programCopySchema, programCreateSchema, programUpdateSchema, type Principal } from '@rolling-forecast/domain';
import { audit, businessFields } from '../audit.js';
import { principalFor, requireUser } from '../auth.js';
import type { Db } from '../db/client.js';
import { assumptions, programMembers, programs, referenceItems, users } from '../db/schema.js';
import { conflict, forbidden, notFound } from '../http.js';

type ProgramRow = typeof programs.$inferSelect;

const toMonth = (d: string) => d.slice(0, 7);
const fromMonth = (m: string) => `${m}-01`;

/** Shapes a program for the caller; internal figures are left out for roles that cannot see costs (NFR-01). */
export function serializeProgram(p: ProgramRow, who: Principal | null) {
  const seesCosts = who === null || can(who, 'costs.view');
  const bands = p.bands as Record<string, unknown>;
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    client: p.client,
    stage: p.stage,
    currency: p.currency,
    asOfDate: p.asOfDate,
    phasingStart: toMonth(p.phasingStart),
    phasingMonths: p.phasingMonths,
    venuePlanTiers: p.venuePlanTiers,
    version: p.version,
    updatedAt: p.updatedAt,
    access: who === null ? { roles: [], capabilities: [...CAPABILITIES], venueScoped: false } : { roles: who.roles, capabilities: capabilitiesOf(who), venueScoped: isVenueScoped(who) },
    ...(seesCosts
      ? {
          contingencyBudget: Number(p.contingencyBudget),
          managementReservePct: Number(p.managementReservePct),
          executivesSeeCosts: p.executivesSeeCosts,
          drawdownApprovalThreshold: Number(p.drawdownApprovalThreshold),
          bands,
        }
      : { bands: { quantity: bands.quantity, clientRate: bands.clientRate } }),
  };
}

export function programRoutes(app: FastifyInstance, db: Db) {
  // Programs the user belongs to (all of them for a system admin).
  app.get('/programs', async (req) => {
    const user = requireUser(req);
    const live = isNull(programs.deletedAt);
    if (user.isSystemAdmin) {
      const rows = await db.select().from(programs).where(live);
      return rows.map((p) => serializeProgram(p, null));
    }
    const memberships = await db.select().from(programMembers).where(eq(programMembers.userId, user.id));
    const ids = [...new Set(memberships.map((m) => m.programId))];
    if (!ids.length) return [];
    const rows = await db.select().from(programs).where(and(live, inArray(programs.id, ids)));
    return rows.map((p) =>
      serializeProgram(p, {
        userId: user.id,
        isSystemAdmin: false,
        roles: memberships.filter((m) => m.programId === p.id).map((m) => m.role as Principal['roles'][number]),
        executivesSeeCosts: p.executivesSeeCosts,
      }),
    );
  });

  app.post('/programs', async (req, reply) => {
    const user = requireUser(req);
    if (!user.isSystemAdmin) throw forbidden('Only a system admin can create a program');
    const { copyFrom: copyRaw, ...rest } = (req.body ?? {}) as { copyFrom?: unknown };
    const copy = copyRaw === undefined || copyRaw === null ? null : programCopySchema.parse(copyRaw);
    const body = programCreateSchema.parse(rest);
    const created = await db.transaction(async (tx) => {
      const t = tx as Db;
      let source: ProgramRow | undefined;
      if (copy) {
        [source] = await t.select().from(programs).where(and(eq(programs.id, copy.programId), isNull(programs.deletedAt)));
        if (!source) throw notFound('The program to copy from was not found');
        if (copy.parts.includes('bands')) {
          body.bands = source.bands as typeof body.bands;
          body.venuePlanTiers = source.venuePlanTiers as typeof body.venuePlanTiers;
        }
      }
      const [p] = await tx
        .insert(programs)
        .values({
          ...body,
          phasingStart: fromMonth(body.phasingStart),
          contingencyBudget: String(body.contingencyBudget),
          managementReservePct: String(body.managementReservePct),
          drawdownApprovalThreshold: String(body.drawdownApprovalThreshold),
          createdBy: user.id,
          updatedBy: user.id,
        })
        .returning();
      await audit(t, { programId: p!.id, actorId: user.id, entity: 'program', entityId: p!.id, action: 'create', after: { ...businessFields(p!), copiedFrom: copy ?? undefined } });
      // The creator runs the new program until they add its team.
      await t.insert(programMembers).values({ programId: p!.id, userId: user.id, role: 'program_director', createdBy: user.id });
      if (source && copy?.parts.includes('lists')) {
        const items = await t.select().from(referenceItems).where(and(eq(referenceItems.programId, source.id), isNull(referenceItems.deletedAt)));
        if (items.length) await t.insert(referenceItems).values(items.map((r) => ({ programId: p!.id, list: r.list, value: r.value, sortOrder: r.sortOrder, createdBy: user.id, updatedBy: user.id })));
      }
      if (source && copy?.parts.includes('assumptions')) {
        const rows = await t.select().from(assumptions).where(and(eq(assumptions.programId, source.id), eq(assumptions.status, 'Active'), isNull(assumptions.deletedAt)));
        if (rows.length) {
          await t.insert(assumptions).values(
            rows.map((a) => ({ programId: p!.id, key: a.key, versionNo: 1, status: 'Active', value: a.value, driverType: a.driverType, description: a.description, unit: a.unit, confidence: a.confidence, owner: a.owner, createdBy: user.id, updatedBy: user.id })),
          );
        }
      }
      return p!;
    });
    reply.status(201);
    return serializeProgram(created, null);
  });

  app.get('/programs/:programId', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const [p] = await db.select().from(programs).where(eq(programs.id, programId));
    return { ...serializeProgram(p!, who), myRoles: who.roles, canManage: can(who, 'program.manage'), canSeeCosts: can(who, 'costs.view') };
  });

  app.patch('/programs/:programId', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'program.manage')) throw forbidden();
    const { version, ...changes } = programUpdateSchema.parse(req.body);
    const values: Record<string, unknown> = { ...changes };
    if (changes.phasingStart) values.phasingStart = fromMonth(changes.phasingStart);
    if (changes.contingencyBudget !== undefined) values.contingencyBudget = String(changes.contingencyBudget);
    if (changes.managementReservePct !== undefined) values.managementReservePct = String(changes.managementReservePct);
    if (changes.drawdownApprovalThreshold !== undefined) values.drawdownApprovalThreshold = String(changes.drawdownApprovalThreshold);

    const updated = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(programs).where(eq(programs.id, programId));
      const [after] = await tx
        .update(programs)
        .set({ ...values, version: sql`${programs.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(programs.id, programId), eq(programs.version, version), isNull(programs.deletedAt)))
        .returning();
      if (!after) throw conflict('This program was changed by someone else. Reload and try again.');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'program', entityId: programId, action: 'update', before: businessFields(before!), after: businessFields(after) });
      return after;
    });
    return serializeProgram(updated, who);
  });

  // Members and their roles.
  app.get('/programs/:programId/members', async (req) => {
    const { programId } = req.params as { programId: string };
    await principalFor(db, req, programId);
    return db
      .select({ userId: users.id, displayName: users.displayName, email: users.email, role: programMembers.role })
      .from(programMembers)
      .innerJoin(users, eq(users.id, programMembers.userId))
      .where(eq(programMembers.programId, programId));
  });

  app.post('/programs/:programId/members', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'members.manage')) throw forbidden();
    const m = memberSchema.parse(req.body);
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, m.userId));
    if (!u) throw notFound('No such user');
    const [dupe] = await db.select().from(programMembers).where(and(eq(programMembers.programId, programId), eq(programMembers.userId, m.userId), eq(programMembers.role, m.role)));
    if (dupe) throw conflict('They already have this role');
    await db.transaction(async (tx) => {
      await tx.insert(programMembers).values({ programId, userId: m.userId, role: m.role, createdBy: who.userId });
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'program_member', entityId: `${m.userId}:${m.role}`, action: 'add_member', after: m });
    });
    reply.status(201);
    return m;
  });

  app.delete('/programs/:programId/members/:userId/:role', async (req) => {
    const { programId, userId, role } = req.params as { programId: string; userId: string; role: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'members.manage')) throw forbidden();
    await db.transaction(async (tx) => {
      const removed = await tx
        .delete(programMembers)
        .where(and(eq(programMembers.programId, programId), eq(programMembers.userId, userId), eq(programMembers.role, role)))
        .returning();
      if (!removed.length) throw notFound('No such membership');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'program_member', entityId: `${userId}:${role}`, action: 'remove_member', before: { userId, role } });
    });
    return { ok: true };
  });
}

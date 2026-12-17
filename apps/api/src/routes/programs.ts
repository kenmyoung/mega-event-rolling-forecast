import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  bandsUpdateSchema,
  can,
  CAPABILITIES,
  capabilitiesOf,
  COST_TIER_LISTS,
  isVenueScoped,
  memberSchema,
  programCopySchema,
  programCreateSchema,
  programUpdateSchema,
  roleCreateSchema,
  roleUpdateSchema,
  TIER_LIST_KEYS,
  type BandLists,
  type Principal,
} from '@rolling-forecast/domain';
import { z } from 'zod';
import { assertStillManageable, creatorRoles, insertRoles, loadRoles, principalsOf, readBands, readBandsFor, seedBands, seedRoles, writeBands, type StoredRole } from '../access.js';
import { audit, businessFields } from '../audit.js';
import { principalFor, requireUser } from '../auth.js';
import type { Db } from '../db/client.js';
import { programMembers, programs, roleRights, roles, users } from '../db/schema.js';
import { integrityCheck } from '../db/integrity.js';
import { conflict, forbidden, notFound } from '../http.js';
import { copyAssumptions } from '../assumptions.js';
import { copyDaySettings, seedShifts } from '../rates/day-rates.js';
import { copyLists, seedLists } from '../lists.js';
import { venuesNaming } from './venues.js';

type ProgramRow = typeof programs.$inferSelect;

const toMonth = (d: string) => d.slice(0, 7);
const fromMonth = (m: string) => `${m}-01`;

/** Tier percentages as the caller may see them: cost-side lists are left out for people who cannot see costs. */
function visibleBands(bands: BandLists, seesCosts: boolean): Partial<BandLists> {
  if (seesCosts) return bands;
  return Object.fromEntries(TIER_LIST_KEYS.filter((l) => !COST_TIER_LISTS.includes(l)).map((l) => [l, bands[l]])) as Partial<BandLists>;
}

/** Shapes a program for the caller; internal figures are left out for people who cannot see costs (NFR-01). */
export function serializeProgram(p: ProgramRow, who: Principal | null, bands: BandLists) {
  const seesCosts = who === null || can(who, 'costs.view');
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
    version: p.version,
    updatedAt: p.updatedAt,
    access: who === null ? { roles: [], capabilities: [...CAPABILITIES], venueScoped: false } : { roles: who.roles, capabilities: capabilitiesOf(who), venueScoped: isVenueScoped(who) },
    bands: visibleBands(bands, seesCosts),
    ...(seesCosts
      ? {
          contingencyBudget: Number(p.contingencyBudget),
          managementReservePct: Number(p.managementReservePct),
          drawdownApprovalThreshold: Number(p.drawdownApprovalThreshold),
        }
      : {}),
  };
}

const roleView = (r: StoredRole, members: number) => ({ id: r.id, name: r.name, venueAccess: r.venueAccess, rights: r.rights, sortOrder: r.sortOrder, version: r.version, members });
const roleAudit = (r: { name: string; venueAccess: string; rights: readonly string[] }) => ({ name: r.name, venueAccess: r.venueAccess, rights: [...r.rights] });
const versionSchema = z.object({ version: z.number().int() });

export function programRoutes(app: FastifyInstance, db: Db) {
  /** The integrity check (pnpm db:check), for the notice system admins see on the programs page while it finds anything. */
  app.get('/admin/integrity', async (req) => {
    const user = requireUser(req);
    if (!user.isSystemAdmin) throw forbidden('Only a system admin can run the integrity check');
    return integrityCheck(db);
  });

  // Programs the user belongs to (all of them for a system admin).
  app.get('/programs', async (req) => {
    const user = requireUser(req);
    const live = isNull(programs.deletedAt);
    if (user.isSystemAdmin) {
      const rows = await db.select().from(programs).where(live);
      const bands = await readBandsFor(db, rows.map((p) => p.id));
      return rows.map((p) => serializeProgram(p, null, bands.get(p.id)!));
    }
    const memberships = await db.select({ programId: programMembers.programId }).from(programMembers).where(eq(programMembers.userId, user.id));
    const ids = [...new Set(memberships.map((m) => m.programId))];
    if (!ids.length) return [];
    const rows = await db.select().from(programs).where(and(live, inArray(programs.id, ids)));
    const [bands, principals] = await Promise.all([readBandsFor(db, ids), principalsOf(db, user, ids)]);
    return rows.filter((p) => principals.has(p.id)).map((p) => serializeProgram(p, principals.get(p.id)!, bands.get(p.id)!));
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
      // Every program starts with its tiers and roles in place: the starter set, or the copied program's.
      await seedBands(t, p!.id, user.id, source && copy?.parts.includes('bands') ? source.id : undefined);
      const seeded = await seedRoles(t, p!.id, user.id, source && copy?.parts.includes('roles') ? source.id : undefined);
      // The creator runs the new program until they add its team.
      const mine = creatorRoles(seeded);
      if (mine.length) await t.insert(programMembers).values(mine.map((r) => ({ programId: p!.id, userId: user.id, roleId: r.id, createdBy: user.id })));
      // Lists start with the unit starters, or with the copied program's values.
      if (source && copy?.parts.includes('lists')) await copyLists(t, source.id, p!.id, user.id);
      else await seedLists(t, p!.id, user.id);
      // After the lists, so a per-unit finds its value in the new program.
      if (source && copy?.parts.includes('assumptions')) await copyAssumptions(t, source.id, p!.id, user.id);
      // After the assumptions, so an uplift finds its assumption in the new program. Without a copy, the starter shifts.
      if (source && copy?.parts.includes('dayTypes')) await copyDaySettings(t, source.id, p!.id, user.id);
      await seedShifts(t, p!.id, user.id);
      return p!;
    });
    reply.status(201);
    return serializeProgram(created, null, await readBands(db, created.id));
  });

  app.get('/programs/:programId', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const [p] = await db.select().from(programs).where(eq(programs.id, programId));
    return { ...serializeProgram(p!, who, await readBands(db, programId)), myRoles: who.roles, canManage: can(who, 'program.manage'), canSeeCosts: can(who, 'costs.view') };
  });

  app.patch('/programs/:programId', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'program.manage')) throw forbidden();
    const { bands: bandsRaw, ...rest } = (req.body ?? {}) as { bands?: unknown };
    const { version, ...changes } = programUpdateSchema.parse(rest);
    // Tier percentages. Names and order are fixed, so only the percentages can differ.
    const bands = bandsRaw === undefined ? null : bandsUpdateSchema.parse(bandsRaw);
    if (bands && !can(who, 'costs.view') && COST_TIER_LISTS.some((l) => bands[l])) throw forbidden();
    const values: Record<string, unknown> = { ...changes };
    if (changes.phasingStart) values.phasingStart = fromMonth(changes.phasingStart);
    if (changes.contingencyBudget !== undefined) values.contingencyBudget = String(changes.contingencyBudget);
    if (changes.managementReservePct !== undefined) values.managementReservePct = String(changes.managementReservePct);
    if (changes.drawdownApprovalThreshold !== undefined) values.drawdownApprovalThreshold = String(changes.drawdownApprovalThreshold);

    const updated = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [before] = await tx.select().from(programs).where(eq(programs.id, programId));
      if (changes.code && changes.code !== before!.code) {
        const [taken] = await tx.select({ id: programs.id }).from(programs).where(and(eq(programs.code, changes.code), isNull(programs.deletedAt)));
        if (taken) throw conflict(`Another program already uses the code ${changes.code}.`);
      }
      const bandsBefore = bands ? await readBands(t, programId) : null;
      const [after] = await tx
        .update(programs)
        .set({ ...values, version: sql`${programs.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(programs.id, programId), eq(programs.version, version), isNull(programs.deletedAt)))
        .returning();
      if (!after) throw conflict('This program was changed by someone else. Reload and try again.');
      if (bands) await writeBands(t, programId, who.userId, bands);
      const changed = bands ? TIER_LIST_KEYS.filter((l) => bands[l]) : [];
      await audit(t, {
        programId, actorId: who.userId, entity: 'program', entityId: programId, action: 'update',
        before: { ...businessFields(before!), ...(bandsBefore ? { bands: Object.fromEntries(changed.map((l) => [l, bandsBefore[l]])) } : {}) },
        after: { ...businessFields(after), ...(bands ? { bands: Object.fromEntries(changed.map((l) => [l, bands[l]])) } : {}) },
      });
      return after;
    });
    return serializeProgram(updated, who, await readBands(db, programId));
  });

  // ---- Roles & Rights ----
  // Roles are the program's own data. Rights are the system list a role ticks from.

  async function roleCounts(programId: string) {
    const rows = await db.select({ roleId: programMembers.roleId, n: sql<number>`count(*)::int` }).from(programMembers).where(eq(programMembers.programId, programId)).groupBy(programMembers.roleId);
    return new Map(rows.map((r) => [r.roleId, r.n]));
  }

  app.get('/programs/:programId/roles', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const [all, counts] = await Promise.all([loadRoles(db, [programId]), roleCounts(programId)]);
    return { canManage: can(who, 'roles.manage'), roles: all.map((r) => roleView(r, counts.get(r.id) ?? 0)) };
  });

  app.post('/programs/:programId/roles', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'roles.manage')) throw forbidden();
    const body = roleCreateSchema.parse(req.body);
    const existing = await loadRoles(db, [programId]);
    if (existing.some((r) => r.name.toLowerCase() === body.name.toLowerCase())) throw conflict(`There is already a role called ${body.name}.`);
    const created = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [row] = await insertRoles(t, programId, who.userId, [body]);
      const sortOrder = Math.max(-1, ...existing.map((r) => r.sortOrder)) + 1;
      await tx.update(roles).set({ sortOrder }).where(eq(roles.id, row!.id));
      await audit(t, { programId, actorId: who.userId, entity: 'role', entityId: row!.id, action: 'create', after: roleAudit(row!) });
      return { ...row!, sortOrder };
    });
    reply.status(201);
    return roleView(created, 0);
  });

  app.patch('/programs/:programId/roles/:roleId', async (req) => {
    const { programId, roleId } = req.params as { programId: string; roleId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'roles.manage')) throw forbidden();
    const { version } = versionSchema.parse(req.body);
    const body = roleUpdateSchema.parse(req.body);
    const all = await loadRoles(db, [programId]);
    const before = all.find((r) => r.id === roleId);
    if (!before) throw notFound('Role not found');
    if (body.name && all.some((r) => r.id !== roleId && r.name.toLowerCase() === body.name!.toLowerCase())) throw conflict(`There is already a role called ${body.name}.`);
    const after = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [row] = await tx
        .update(roles)
        .set({ ...(body.name ? { name: body.name } : {}), ...(body.venueAccess ? { venueAccess: body.venueAccess } : {}), version: sql`${roles.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(roles.id, roleId), eq(roles.programId, programId), eq(roles.version, version), isNull(roles.deletedAt)))
        .returning();
      if (!row) throw conflict('This role was changed by someone else. Reload and try again.');
      if (body.rights) {
        await tx.delete(roleRights).where(eq(roleRights.roleId, roleId));
        if (body.rights.length) await tx.insert(roleRights).values(body.rights.map((rightKey) => ({ roleId, rightKey })));
        await assertStillManageable(t, programId, 'Taking this right away');
      }
      const next: StoredRole = { ...before, name: row.name, venueAccess: row.venueAccess as StoredRole['venueAccess'], version: row.version, rights: body.rights ? CAPABILITIES.filter((r) => body.rights!.includes(r)) : before.rights };
      await audit(t, { programId, actorId: who.userId, entity: 'role', entityId: roleId, action: 'update', before: roleAudit(before), after: roleAudit(next) });
      return next;
    });
    return roleView(after, (await roleCounts(programId)).get(roleId) ?? 0);
  });

  app.delete('/programs/:programId/roles/:roleId', async (req) => {
    const { programId, roleId } = req.params as { programId: string; roleId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'roles.manage')) throw forbidden();
    const { version } = versionSchema.parse(req.body);
    const before = (await loadRoles(db, [programId])).find((r) => r.id === roleId);
    if (!before) throw notFound('Role not found');
    const holders = (await roleCounts(programId)).get(roleId) ?? 0;
    if (holders) throw conflict(`${holders} ${holders === 1 ? 'person holds' : 'people hold'} the ${before.name} role. Move them to another role before deleting it.`);
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(roles)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: 'Deleted on the Roles & Rights screen', version: sql`${roles.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(roles.id, roleId), eq(roles.programId, programId), eq(roles.version, version), isNull(roles.deletedAt)))
        .returning();
      if (!row) throw conflict('This role was changed by someone else. Reload and try again.');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'role', entityId: roleId, action: 'delete', before: roleAudit(before) });
    });
    return { ok: true };
  });

  // Members and the roles they hold. A person can hold several: their rights add up.
  app.get('/programs/:programId/members', async (req) => {
    const { programId } = req.params as { programId: string };
    await principalFor(db, req, programId);
    return db
      .select({ userId: users.id, displayName: users.displayName, email: users.email, roleId: roles.id, role: roles.name })
      .from(programMembers)
      .innerJoin(users, eq(users.id, programMembers.userId))
      .innerJoin(roles, eq(roles.id, programMembers.roleId))
      .where(eq(programMembers.programId, programId));
  });

  app.post('/programs/:programId/members', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'members.manage')) throw forbidden();
    const m = memberSchema.parse(req.body);
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, m.userId));
    if (!u) throw notFound('No such user');
    const [role] = await db.select({ id: roles.id, name: roles.name }).from(roles).where(and(eq(roles.id, m.roleId), eq(roles.programId, programId), isNull(roles.deletedAt)));
    if (!role) throw notFound('No such role in this program');
    const [dupe] = await db.select().from(programMembers).where(and(eq(programMembers.programId, programId), eq(programMembers.userId, m.userId), eq(programMembers.roleId, m.roleId)));
    if (dupe) throw conflict('They already have this role');
    await db.transaction(async (tx) => {
      await tx.insert(programMembers).values({ programId, userId: m.userId, roleId: m.roleId, createdBy: who.userId });
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'program_member', entityId: `${m.userId}:${m.roleId}`, action: 'add_member', after: { ...m, role: role.name } });
    });
    reply.status(201);
    return { ...m, role: role.name };
  });

  app.delete('/programs/:programId/members/:userId/:roleId', async (req) => {
    const { programId, userId, roleId } = req.params as { programId: string; userId: string; roleId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'members.manage')) throw forbidden();
    const ids = z.object({ userId: z.string().uuid(), roleId: z.string().uuid() }).safeParse({ userId, roleId });
    if (!ids.success) throw notFound('No such membership');
    await db.transaction(async (tx) => {
      const t = tx as Db;
      const removed = await tx
        .delete(programMembers)
        .where(and(eq(programMembers.programId, programId), eq(programMembers.userId, userId), eq(programMembers.roleId, roleId)))
        .returning();
      if (!removed.length) throw notFound('No such membership');
      // A Venue Owner or Install Manager is a link to a team member, so the person stays on the team while a venue names them.
      const [stillOn] = await tx.select({ userId: programMembers.userId }).from(programMembers).where(and(eq(programMembers.programId, programId), eq(programMembers.userId, userId))).limit(1);
      if (!stillOn) {
        const named = await venuesNaming(t, programId, userId);
        if (named.length) {
          const list = named.slice(0, 5).map((v) => `${v.code} ${v.name}`).join(', ');
          throw conflict(
            `This person is the Venue Owner or Install Manager of ${named.length === 1 ? '1 venue' : `${named.length} venues`}: ${list}${named.length > 5 ? ' and more' : ''}. Name someone else there first, then take them off the team.`,
          );
        }
      }
      await assertStillManageable(t, programId, 'Removing this role');
      const [role] = await tx.select({ name: roles.name }).from(roles).where(eq(roles.id, roleId));
      await audit(t, { programId, actorId: who.userId, entity: 'program_member', entityId: `${userId}:${roleId}`, action: 'remove_member', before: { userId, roleId, role: role?.name } });
    });
    return { ok: true };
  });
}

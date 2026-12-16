// Roles & Rights and tier percentages: the stored side of a program's access
// model. Roles are rows; nothing here, or anywhere else, names a role.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  ADMIN_RIGHTS,
  bandLists,
  combineRoles,
  isAdminRole,
  isRight,
  RIGHTS,
  STARTER_BANDS,
  STARTER_ROLES,
  TIER_LIST_KEYS,
  type BandLists,
  type Principal,
  type Right,
  type RoleDefinition,
  type VenueAccess,
} from '@rolling-forecast/domain';
import type { Db } from './db/client.js';
import { programMembers, roleRights, roles, tierBands } from './db/schema.js';
import { conflict } from './http.js';

export interface StoredRole {
  id: string;
  programId: string;
  name: string;
  venueAccess: VenueAccess;
  sortOrder: number;
  version: number;
  rights: Right[];
}

/** Live roles of the given programs, in their set order, each with its rights in the system list's order. */
export async function loadRoles(db: Db, programIds: string[]): Promise<StoredRole[]> {
  if (!programIds.length) return [];
  const rows = await db
    .select()
    .from(roles)
    .where(and(inArray(roles.programId, programIds), isNull(roles.deletedAt)))
    .orderBy(asc(roles.sortOrder), asc(roles.name));
  if (!rows.length) return [];
  const held = await db.select().from(roleRights).where(inArray(roleRights.roleId, rows.map((r) => r.id)));
  return rows.map((r) => {
    const mine = new Set(held.filter((h) => h.roleId === r.id).map((h) => h.rightKey));
    return { id: r.id, programId: r.programId, name: r.name, venueAccess: r.venueAccess as VenueAccess, sortOrder: r.sortOrder, version: r.version, rights: RIGHTS.filter((x) => mine.has(x)) };
  });
}

/** What one user may do in each of the given programs, from the roles they hold there. Programs where they hold none are left out. */
export async function principalsOf(db: Db, user: { id: string; isSystemAdmin: boolean }, programIds: string[]): Promise<Map<string, Principal>> {
  const out = new Map<string, Principal>();
  if (!programIds.length) return out;
  const memberships = await db
    .select({ programId: programMembers.programId, roleId: programMembers.roleId })
    .from(programMembers)
    .where(and(eq(programMembers.userId, user.id), inArray(programMembers.programId, programIds)));
  const all = await loadRoles(db, [...new Set(memberships.map((m) => m.programId))]);
  for (const programId of programIds) {
    const mine = all.filter((r) => r.programId === programId && memberships.some((m) => m.roleId === r.id));
    if (!mine.length) continue;
    out.set(programId, { userId: user.id, isSystemAdmin: user.isSystemAdmin, roles: mine.map((r) => ({ id: r.id, name: r.name })), ...combineRoles(mine) });
  }
  return out;
}

/** Adds roles to a program and returns them in the order given. */
export async function insertRoles(tx: Db, programId: string, actorId: string | null, defs: readonly RoleDefinition[]): Promise<StoredRole[]> {
  const out: StoredRole[] = [];
  let i = 0;
  for (const d of defs) {
    const [row] = await tx.insert(roles).values({ programId, name: d.name, venueAccess: d.venueAccess, sortOrder: i++, createdBy: actorId, updatedBy: actorId }).returning();
    const rights = RIGHTS.filter((r) => d.rights.includes(r));
    if (rights.length) await tx.insert(roleRights).values(rights.map((rightKey) => ({ roleId: row!.id, rightKey })));
    out.push({ id: row!.id, programId, name: row!.name, venueAccess: d.venueAccess, sortOrder: row!.sortOrder, version: row!.version, rights });
  }
  return out;
}

/** A new program's roles: the starter roles, or a copy of another program's. */
export async function seedRoles(tx: Db, programId: string, actorId: string | null, copyFromProgramId?: string): Promise<StoredRole[]> {
  const source = copyFromProgramId ? await loadRoles(tx, [copyFromProgramId]) : [];
  return insertRoles(tx, programId, actorId, source.length ? source : STARTER_ROLES);
}

/**
 * The roles that put a program's creator in charge of it: the first role that
 * can manage both roles and members, or failing that the first roles that
 * together can.
 */
export function creatorRoles(all: readonly StoredRole[]): StoredRole[] {
  const one = all.find((r) => isAdminRole(r.rights));
  if (one) return [one];
  return ADMIN_RIGHTS.map((right) => all.find((r) => r.rights.includes(right))).filter((r): r is StoredRole => !!r);
}

/**
 * Lock-out protection. A program must always have at least one member whose
 * roles let them manage both roles and members, or nobody inside it could
 * repair its access. Call after any change to roles, rights or memberships,
 * inside the same transaction.
 */
export async function assertStillManageable(tx: Db, programId: string, what: string) {
  const rows = await tx
    .select({ userId: programMembers.userId, rightKey: roleRights.rightKey })
    .from(programMembers)
    .innerJoin(roles, and(eq(roles.id, programMembers.roleId), isNull(roles.deletedAt)))
    .innerJoin(roleRights, eq(roleRights.roleId, roles.id))
    .where(and(eq(programMembers.programId, programId), inArray(roleRights.rightKey, [...ADMIN_RIGHTS])));
  const byUser = new Map<string, Set<string>>();
  for (const r of rows) byUser.set(r.userId, (byUser.get(r.userId) ?? new Set()).add(r.rightKey));
  const ok = [...byUser.values()].some((held) => ADMIN_RIGHTS.every((r) => held.has(r)));
  if (!ok) throw conflict(`${what} would leave nobody in the program able to manage roles and members. Give another member a role that can do both first.`);
}

/** True when the user can add and remove members in at least one program. */
export async function managesMembersSomewhere(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(programMembers)
    .innerJoin(roles, and(eq(roles.id, programMembers.roleId), isNull(roles.deletedAt)))
    .innerJoin(roleRights, eq(roleRights.roleId, roles.id))
    .where(and(eq(programMembers.userId, userId), eq(roleRights.rightKey, 'members.manage')));
  return (row?.n ?? 0) > 0;
}

export const cleanRights = (values: readonly string[]): Right[] => RIGHTS.filter((r) => values.includes(r) && isRight(r));

// ---- Tier percentages ----

/** Every tier's percentages for the given programs, in the fixed lists and order. */
export async function readBandsFor(db: Db, programIds: string[]): Promise<Map<string, BandLists>> {
  const out = new Map<string, BandLists>();
  if (!programIds.length) return out;
  const rows = await db.select().from(tierBands).where(inArray(tierBands.programId, programIds));
  for (const id of programIds) out.set(id, bandLists(rows.filter((r) => r.programId === id).map((r) => ({ list: r.list, tier: r.tier, low: Number(r.low), high: Number(r.high) }))));
  return out;
}

export async function readBands(db: Db, programId: string): Promise<BandLists> {
  return (await readBandsFor(db, [programId])).get(programId)!;
}

/** Writes percentages for the lists given; other lists are left as they are. */
export async function writeBands(tx: Db, programId: string, actorId: string | null, bands: Partial<BandLists>) {
  for (const list of TIER_LIST_KEYS) {
    for (const b of bands[list] ?? []) {
      const values = { low: String(b.low), high: String(b.high), updatedAt: new Date(), updatedBy: actorId };
      await tx
        .insert(tierBands)
        .values({ programId, list, tier: b.tier, ...values })
        .onConflictDoUpdate({ target: [tierBands.programId, tierBands.list, tierBands.tier], set: values });
    }
  }
}

/** A new program's tiers: the starter percentages, or another program's. */
export async function seedBands(tx: Db, programId: string, actorId: string | null, copyFromProgramId?: string) {
  await writeBands(tx, programId, actorId, copyFromProgramId ? await readBands(tx, copyFromProgramId) : STARTER_BANDS);
}

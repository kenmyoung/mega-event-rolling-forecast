// Catalog items, mixes and suppliers as records: reading an item with the
// names its links point at, checking what an item links to, and counting what
// uses each record so nothing in use is deleted.
//
// An item's unit, discipline, estimated cost margin and parent are links. The
// engine and the screens still read a unit name, a margin key and a parent
// code, so the readers here join them in.

import { and, eq, getTableColumns, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { LIST_LABELS, type ReferenceList } from '@rolling-forecast/domain';
import type { Db } from '../db/client.js';
import { assumptionDefs, catalogItems, clientRates, mixComponents, mixProfiles, purchaseOrders, quantityRows, recipes, referenceItems, supplierAssignmentShares, supplierAssignments, supplierRates, teamPositions } from '../db/schema.js';
import { conflict, HttpError } from '../http.js';
import { describeUse, type Usage } from '../lists.js';

const badRequest = (msg: string) => new HttpError(400, msg);

const unitOf = alias(referenceItems, 'item_unit');
const disciplineOf = alias(referenceItems, 'item_discipline');
const marginOf = alias(assumptionDefs, 'item_margin');
const parentOf = alias(catalogItems, 'item_parent');

const itemColumns = {
  ...getTableColumns(catalogItems),
  /** The names the links point at, '' where there is none. */
  unit: sql<string>`coalesce(${unitOf.value}, '')`,
  discipline: sql<string>`coalesce(${disciplineOf.value}, '')`,
  fallbackMarginKey: sql<string>`coalesce(${marginOf.key}, '')`,
  parentCode: sql<string>`coalesce(${parentOf.code}, '')`,
};

/** A catalog item with the names of what it links to. */
export type ItemRow = typeof catalogItems.$inferSelect & { unit: string; discipline: string; fallbackMarginKey: string; parentCode: string };

/** A program's live items, retired ones included, narrowed by `where`. */
export function readItems(db: Db, programId: string, where?: SQL): Promise<ItemRow[]> {
  return db
    .select(itemColumns)
    .from(catalogItems)
    .leftJoin(unitOf, eq(unitOf.id, catalogItems.unitId))
    .leftJoin(disciplineOf, eq(disciplineOf.id, catalogItems.disciplineId))
    .leftJoin(marginOf, eq(marginOf.id, catalogItems.estimatedMarginId))
    .leftJoin(parentOf, eq(parentOf.id, catalogItems.parentId))
    .where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt), where));
}

export type MixRow = typeof mixProfiles.$inferSelect & { unit: string };

/** A program's live mixes, retired ones included, with their unit names. */
export function readMixes(db: Db, programId: string, where?: SQL): Promise<MixRow[]> {
  return db
    .select({ ...getTableColumns(mixProfiles), unit: sql<string>`coalesce(${unitOf.value}, '')` })
    .from(mixProfiles)
    .leftJoin(unitOf, eq(unitOf.id, mixProfiles.unitId))
    .where(and(eq(mixProfiles.programId, programId), isNull(mixProfiles.deletedAt), where));
}

// ------------------------------------------------------------------ links

/**
 * Checks a pick from a program list. A value the record already has always
 * passes, so an item keeps a unit that was retired after it was picked.
 */
export async function checkListPick(db: Db, programId: string, list: ReferenceList, id: string | null | undefined, current?: string | null) {
  if (!id || id === current) return;
  const [row] = await db.select().from(referenceItems).where(and(eq(referenceItems.id, id), eq(referenceItems.programId, programId), eq(referenceItems.list, list), isNull(referenceItems.deletedAt)));
  const name = LIST_LABELS[list].name;
  if (!row) throw badRequest(`That value is not in the ${name} list`);
  if (row.retiredAt) throw badRequest(`'${row.value}' is retired in the ${name} list. Restore it on Program setup to pick it.`);
}

/** The assumption a key names, as the id a link stores. The key is checked before this is called. */
export async function assumptionIdFor(db: Db, programId: string, key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  const [def] = await db.select({ id: assumptionDefs.id }).from(assumptionDefs).where(and(eq(assumptionDefs.programId, programId), eq(assumptionDefs.key, key)));
  return def?.id ?? null;
}

/** List values by name key, for loads that arrive with names. Missing names are added to the end of the list. */
export async function listIdsFor(tx: Db, programId: string, list: ReferenceList, names: readonly string[], actorId: string | null): Promise<(name: string | null | undefined) => string | null> {
  const key = (v: string) => v.trim().toLowerCase();
  const wanted = [...new Map(names.map((n) => n.trim()).filter(Boolean).map((n) => [key(n), n])).values()];
  const rows = await tx.select().from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, list), isNull(referenceItems.deletedAt)));
  const idOf = new Map(rows.map((r) => [key(r.value), r.id]));
  let next = rows.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
  for (const value of wanted) {
    if (idOf.has(key(value))) continue;
    const [row] = await tx.insert(referenceItems).values({ programId, list, value, sortOrder: next++, createdBy: actorId, updatedBy: actorId }).returning();
    idOf.set(key(value), row!.id);
  }
  return (name) => (name?.trim() ? (idOf.get(key(name)) ?? null) : null);
}

/** A code no live item or mix of the program has, ignoring capitals and spaces at the ends. */
export async function checkCodeFree(db: Db, programId: string, code: string, self?: { item?: string; mix?: string }) {
  const key = code.trim().toLowerCase();
  const [item] = await db
    .select({ id: catalogItems.id })
    .from(catalogItems)
    .where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt), sql`lower(btrim(${catalogItems.code})) = ${key}`, self?.item ? ne(catalogItems.id, self.item) : undefined));
  const [mix] = await db
    .select({ id: mixProfiles.id })
    .from(mixProfiles)
    .where(and(eq(mixProfiles.programId, programId), isNull(mixProfiles.deletedAt), sql`lower(btrim(${mixProfiles.code})) = ${key}`, self?.mix ? ne(mixProfiles.id, self.mix) : undefined));
  if (item || mix) throw conflict(`The code ${code} is already used by ${item ? (self?.item ? 'another item' : 'an item') : 'a mix'}. Codes are compared ignoring capitals.`);
}

// ------------------------------------------------------------------ usage

type What = [string, string];
const CLIENT_RATES: What = ['client rate', 'client rates'];
const QUOTES: What = ['supplier quote', 'supplier quotes'];
const RECIPES: What = ['recipe line', 'recipe lines'];
const MIXES: What = ['mix', 'mixes'];
const VARIANTS: What = ['variant', 'variants'];
const ROWS: What = ['quantity row', 'quantity rows'];
const POSITIONS: What = ['team position', 'team positions'];
/** A position whose team has a revision open still earns from the role the client approved. */
const APPROVED_POSITIONS: What = ['team position as approved', 'team positions as approved'];
const ORDERS: What = ['purchase order', 'purchase orders'];
const ASSIGNMENTS: What = ['supplier assignment', 'supplier assignments'];

class Counts {
  readonly byId = new Map<string, Usage>();
  add(id: string | null | undefined, what: What, n: number) {
    if (!id || !n) return;
    const u = this.byId.get(id) ?? this.byId.set(id, { total: 0, parts: [] }).get(id)!;
    u.total += n;
    const part = u.parts.find((p) => p.what === what);
    if (part) part.n += n;
    else u.parts.push({ what, n });
  }
}
const n = sql<number>`count(*)::int`;

/**
 * What uses each item: its rates and quotes, the recipes and mixes it is in,
 * its variants, the quantity rows that link to it, the team positions that
 * have it as their charge-out role (or had it when the client approved them,
 * while a revision is open) and the supplier assignments made for it.
 */
export async function itemUsage(db: Db, programId: string, itemIds?: string[]): Promise<Map<string, Usage>> {
  const out = new Counts();
  if (itemIds && !itemIds.length) return out.byId;
  const only = (col: AnyPgColumn) => (itemIds ? inArray(col, itemIds) : undefined);
  const approvedRole = sql<string | null>`${teamPositions.approved}->>'roleItemId'`;
  const [rates, quotes, asClient, asComponent, inMixes, variants, rows, positions, assigned, asApproved] = await Promise.all([
    db.select({ id: clientRates.itemId, n }).from(clientRates).where(and(eq(clientRates.programId, programId), isNull(clientRates.deletedAt), inArray(clientRates.lifecycle, ['Active', 'Proposed']), only(clientRates.itemId))).groupBy(clientRates.itemId),
    db.select({ id: supplierRates.itemId, n }).from(supplierRates).where(and(eq(supplierRates.programId, programId), isNull(supplierRates.deletedAt), only(supplierRates.itemId))).groupBy(supplierRates.itemId),
    db.select({ id: recipes.clientItemId, n }).from(recipes).where(and(eq(recipes.programId, programId), isNull(recipes.deletedAt), only(recipes.clientItemId))).groupBy(recipes.clientItemId),
    db.select({ id: recipes.componentItemId, n }).from(recipes).where(and(eq(recipes.programId, programId), isNull(recipes.deletedAt), only(recipes.componentItemId))).groupBy(recipes.componentItemId),
    db
      .select({ id: mixComponents.itemId, n })
      .from(mixComponents)
      .innerJoin(mixProfiles, eq(mixProfiles.id, mixComponents.mixId))
      .where(and(eq(mixProfiles.programId, programId), isNull(mixProfiles.deletedAt), only(mixComponents.itemId)))
      .groupBy(mixComponents.itemId),
    db.select({ id: catalogItems.parentId, n }).from(catalogItems).where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt), only(catalogItems.parentId))).groupBy(catalogItems.parentId),
    db.select({ id: quantityRows.itemId, n }).from(quantityRows).where(and(eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt), only(quantityRows.itemId))).groupBy(quantityRows.itemId),
    db.select({ id: teamPositions.roleItemId, n }).from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt), only(teamPositions.roleItemId))).groupBy(teamPositions.roleItemId),
    db.select({ id: supplierAssignments.itemId, n }).from(supplierAssignments).where(and(eq(supplierAssignments.programId, programId), isNull(supplierAssignments.deletedAt), only(supplierAssignments.itemId))).groupBy(supplierAssignments.itemId),
    db
      .select({ id: approvedRole, n })
      .from(teamPositions)
      .where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt), sql`${approvedRole} is not null`, itemIds ? sql`${approvedRole} in (${sql.join(itemIds.map((i) => sql`${i}`), sql`, `)})` : undefined))
      .groupBy(approvedRole),
  ]);
  for (const r of rates) out.add(r.id, CLIENT_RATES, r.n);
  for (const r of quotes) out.add(r.id, QUOTES, r.n);
  for (const r of [...asClient, ...asComponent]) out.add(r.id, RECIPES, r.n);
  for (const r of inMixes) out.add(r.id, MIXES, r.n);
  for (const r of variants) out.add(r.id, VARIANTS, r.n);
  for (const r of rows) out.add(r.id, ROWS, r.n);
  for (const r of positions) out.add(r.id, POSITIONS, r.n);
  for (const r of assigned) out.add(r.id, ASSIGNMENTS, r.n);
  for (const r of asApproved) out.add(r.id, APPROVED_POSITIONS, r.n);
  return out.byId;
}

/** How many of the uses are quantity rows and team positions (as they are or as approved): the records that take their shape from the item. */
export const rowUses = (u: Usage | undefined) => (u?.parts ?? []).filter((p) => p.what === ROWS || p.what === POSITIONS || p.what === APPROVED_POSITIONS).reduce((s, p) => s + p.n, 0);
export const usesOf = (u: Usage | undefined, kind: 'clientRates' | 'mixes' | 'rows' | 'recipes' | 'quotes' | 'orders' | 'assignments') =>
  (u?.parts ?? []).filter((p) => p.what === { clientRates: CLIENT_RATES, mixes: MIXES, rows: ROWS, recipes: RECIPES, quotes: QUOTES, orders: ORDERS, assignments: ASSIGNMENTS }[kind]).reduce((s, p) => s + p.n, 0);

/** What uses each mix: the quantity rows that link to it. */
export async function mixUsage(db: Db, programId: string): Promise<Map<string, Usage>> {
  const out = new Counts();
  const rows = await db.select({ id: quantityRows.mixId, n }).from(quantityRows).where(and(eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt))).groupBy(quantityRows.mixId);
  for (const r of rows) out.add(r.id, ROWS, r.n);
  return out.byId;
}

/** What uses each supplier: its quotes, expired ones included, the purchase orders that link to it and the assignments that name it. */
export async function supplierUsage(db: Db, programId: string): Promise<Map<string, Usage>> {
  const out = new Counts();
  const [rows, orders, assigned] = await Promise.all([
    db.select({ id: supplierRates.supplierId, n }).from(supplierRates).where(and(eq(supplierRates.programId, programId), isNull(supplierRates.deletedAt))).groupBy(supplierRates.supplierId),
    db.select({ id: purchaseOrders.supplierId, n }).from(purchaseOrders).where(and(eq(purchaseOrders.programId, programId), isNull(purchaseOrders.deletedAt))).groupBy(purchaseOrders.supplierId),
    db
      .select({ id: supplierAssignmentShares.supplierId, n })
      .from(supplierAssignmentShares)
      .innerJoin(supplierAssignments, eq(supplierAssignments.id, supplierAssignmentShares.assignmentId))
      .where(and(eq(supplierAssignments.programId, programId), isNull(supplierAssignments.deletedAt)))
      .groupBy(supplierAssignmentShares.supplierId),
  ]);
  for (const r of rows) out.add(r.id, QUOTES, r.n);
  for (const r of orders) out.add(r.id, ORDERS, r.n);
  for (const r of assigned) out.add(r.id, ASSIGNMENTS, r.n);
  return out.byId;
}

/** Refuses a delete of something in use, saying what uses it and that it can be retired instead. */
export function assertUnused(what: string, u: Usage | undefined) {
  if (u?.total) throw conflict(`${what} is used by ${describeUse(u)}, so it cannot be deleted. Retire it instead: it stops being offered and stays on the records that have it.`);
}

/** Every item a recipe reaches from `from`, walking component by component. */
export async function recipeReach(db: Db, programId: string, from: string): Promise<Set<string>> {
  const edges = await db.select({ a: recipes.clientItemId, b: recipes.componentItemId }).from(recipes).where(and(eq(recipes.programId, programId), isNull(recipes.deletedAt)));
  const seen = new Set<string>();
  const todo = [from];
  while (todo.length) {
    const at = todo.pop()!;
    for (const e of edges) if (e.a === at && !seen.has(e.b)) (seen.add(e.b), todo.push(e.b));
  }
  return seen;
}

// Supplier assignments: who does the work.
//
// A supplier quote says what a supplier charges for an item. An assignment
// says which supplier, or which split of suppliers, a quantity row's cost is
// taken from. It applies to one line, one venue or the whole program, and
// covers one catalog item, every item of one discipline, or everything. The
// engine picks the assignment closest to each row (packages/engine/src/rates.ts);
// this module stores them, reads them into the engine's shape and guards what
// they link to.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { assignmentSuppliersProblem } from '@rolling-forecast/domain';
import type { SupplierAssignment } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { catalogItems, forecastLines, referenceItems, supplierAssignmentShares, supplierAssignments, supplierRates, suppliers, venues } from '../db/schema.js';
import { conflict, HttpError, notFound } from '../http.js';
import { checkListPick } from './catalog.js';

const badRequest = (msg: string) => new HttpError(400, msg);

export type Place = 'program' | 'venue' | 'line';
export type Cover = 'everything' | 'discipline' | 'item';

/** An assignment with the names of what it links to. */
export interface AssignmentRecord {
  id: string;
  version: number;
  place: Place;
  venue: { id: string; code: string; name: string } | null;
  line: { id: string; code: string; description: string; venueId: string } | null;
  cover: Cover;
  item: { id: string; code: string; description: string } | null;
  discipline: { id: string; name: string } | null;
  suppliers: { supplierId: string; supplier: string; retired: boolean; share: number }[];
}

/**
 * A program's live assignments. One whose venue, line or item has since been
 * deleted is left out: it reaches nothing.
 */
export async function readAssignments(db: Db, programId: string, ids?: string[]): Promise<AssignmentRecord[]> {
  if (ids && !ids.length) return [];
  const rows = await db
    .select({
      a: supplierAssignments,
      venueCode: venues.code,
      venueName: venues.name,
      venueGone: venues.deletedAt,
      lineCode: forecastLines.code,
      lineDescription: forecastLines.description,
      lineVenueId: forecastLines.venueId,
      lineGone: forecastLines.deletedAt,
      itemCode: catalogItems.code,
      itemDescription: catalogItems.description,
      itemGone: catalogItems.deletedAt,
      discipline: referenceItems.value,
    })
    .from(supplierAssignments)
    .leftJoin(venues, eq(venues.id, supplierAssignments.venueId))
    .leftJoin(forecastLines, eq(forecastLines.id, supplierAssignments.lineId))
    .leftJoin(catalogItems, eq(catalogItems.id, supplierAssignments.itemId))
    .leftJoin(referenceItems, eq(referenceItems.id, supplierAssignments.disciplineId))
    .where(and(eq(supplierAssignments.programId, programId), isNull(supplierAssignments.deletedAt), ids ? inArray(supplierAssignments.id, ids) : undefined))
    .orderBy(asc(supplierAssignments.createdAt), asc(supplierAssignments.id));
  const live = rows.filter((r) => !r.venueGone && !r.lineGone && !r.itemGone);
  if (!live.length) return [];
  const shares = await db
    .select({ assignmentId: supplierAssignmentShares.assignmentId, supplierId: supplierAssignmentShares.supplierId, share: supplierAssignmentShares.share, supplier: suppliers.name, retiredAt: suppliers.retiredAt })
    .from(supplierAssignmentShares)
    .innerJoin(suppliers, eq(suppliers.id, supplierAssignmentShares.supplierId))
    .where(and(inArray(supplierAssignmentShares.assignmentId, live.map((r) => r.a.id)), isNull(suppliers.deletedAt)))
    .orderBy(asc(sql`lower(${suppliers.name})`));
  const sharesOf = new Map<string, AssignmentRecord['suppliers']>();
  for (const s of shares) {
    const list = sharesOf.get(s.assignmentId) ?? sharesOf.set(s.assignmentId, []).get(s.assignmentId)!;
    list.push({ supplierId: s.supplierId, supplier: s.supplier, retired: !!s.retiredAt, share: Number(s.share) });
  }
  return live.map(({ a, ...n }) => ({
    id: a.id,
    version: a.version,
    place: a.lineId ? 'line' : a.venueId ? 'venue' : 'program',
    venue: a.venueId ? { id: a.venueId, code: n.venueCode ?? '', name: n.venueName ?? '' } : null,
    line: a.lineId ? { id: a.lineId, code: n.lineCode ?? '', description: n.lineDescription ?? '', venueId: n.lineVenueId ?? '' } : null,
    cover: a.itemId ? 'item' : a.disciplineId ? 'discipline' : 'everything',
    item: a.itemId ? { id: a.itemId, code: n.itemCode ?? '', description: n.itemDescription ?? '' } : null,
    discipline: a.disciplineId ? { id: a.disciplineId, name: n.discipline ?? '' } : null,
    suppliers: sharesOf.get(a.id) ?? [],
  }));
}

/** Assignments as the engine takes them: lines by their code, venues by the name a line carries, suppliers by name. */
export const engineAssignments = (list: readonly AssignmentRecord[]): SupplierAssignment[] =>
  list
    .filter((a) => a.suppliers.length)
    .map((a) => ({
      ...(a.line ? { lineId: a.line.code } : {}),
      ...(a.venue ? { venue: a.venue.name } : {}),
      ...(a.item ? { itemCode: a.item.code } : {}),
      ...(a.discipline ? { discipline: a.discipline.name } : {}),
      suppliers: a.suppliers.map((s) => ({ supplier: s.supplier, share: s.share })),
    }));

/** How an assignment reads in a message: "Print at Harbour Hall", "PRN-001 for the whole program". */
export function describeAssignment(a: Pick<AssignmentRecord, 'venue' | 'line' | 'item' | 'discipline'>) {
  const what = a.item ? a.item.code : a.discipline ? a.discipline.name : 'Everything';
  const where = a.line ? `on line ${a.line.code}` : a.venue ? `at ${a.venue.name}` : 'for the whole program';
  return `${what} ${where}`;
}

export interface AssignmentTarget {
  venueId: string | null;
  lineId: string | null;
  itemId: string | null;
  disciplineId: string | null;
}

/** Checks where a new assignment applies and what it covers, and that no live one has the same place and cover. */
export async function checkTarget(db: Db, programId: string, t: AssignmentTarget) {
  if (t.venueId && t.lineId) throw badRequest('An assignment applies to a venue or to a line, not both.');
  if (t.itemId && t.disciplineId) throw badRequest('An assignment covers an item or a discipline, not both.');
  if (t.venueId) {
    const [v] = await db.select({ id: venues.id }).from(venues).where(and(eq(venues.id, t.venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
    if (!v) throw notFound('Venue not found');
  }
  if (t.lineId) {
    const [l] = await db.select({ code: forecastLines.code, model: forecastLines.model }).from(forecastLines).where(and(eq(forecastLines.id, t.lineId), eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
    if (!l) throw notFound('Line not found');
    // Only a rate-card line has quantity rows, and those are what an assignment costs.
    if (l.model !== 'Rate card') throw badRequest(`${l.code} is ${l.model === 'Expense' ? 'an Expense' : 'a Fixed'} line. It has no quantity rows, so there is nothing to assign a supplier to.`);
  }
  if (t.itemId) {
    const [i] = await db.select({ code: catalogItems.code, retiredAt: catalogItems.retiredAt }).from(catalogItems).where(and(eq(catalogItems.id, t.itemId), eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt)));
    if (!i) throw notFound('Item not found');
    if (i.retiredAt) throw badRequest(`${i.code} is retired. Restore it in the catalog to assign a supplier to it.`);
  }
  await checkListPick(db, programId, 'discipline', t.disciplineId);
  const same = (col: AnyPgColumn, v: string | null) => (v ? eq(col, v) : isNull(col));
  const [clash] = await db
    .select({ id: supplierAssignments.id })
    .from(supplierAssignments)
    .where(
      and(
        eq(supplierAssignments.programId, programId),
        isNull(supplierAssignments.deletedAt),
        same(supplierAssignments.venueId, t.venueId),
        same(supplierAssignments.lineId, t.lineId),
        same(supplierAssignments.itemId, t.itemId),
        same(supplierAssignments.disciplineId, t.disciplineId),
      ),
    );
  if (clash) throw conflict('There is already an assignment for this here. Change that one instead.');
}

/**
 * Checks the suppliers of an assignment: at least one, each named once, shares
 * that add up to 100%, and nobody retired who is not on it already.
 */
export async function checkSuppliers(db: Db, programId: string, list: readonly { supplierId: string; share: number }[], current: readonly string[] = []) {
  const problem = assignmentSuppliersProblem(list);
  if (problem) throw badRequest(problem);
  const rows = await db.select({ id: suppliers.id, name: suppliers.name, retiredAt: suppliers.retiredAt }).from(suppliers).where(and(eq(suppliers.programId, programId), isNull(suppliers.deletedAt), inArray(suppliers.id, list.map((s) => s.supplierId))));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const s of list) {
    const row = byId.get(s.supplierId);
    if (!row) throw notFound('Supplier not found');
    if (row.retiredAt && !current.includes(s.supplierId)) throw badRequest(`${row.name} is retired. Restore it on the Suppliers tab to assign work to it.`);
  }
}

export const insertShares = (tx: Db, assignmentId: string, list: readonly { supplierId: string; share: number }[]) =>
  tx.insert(supplierAssignmentShares).values(list.map((s) => ({ assignmentId, supplierId: s.supplierId, share: String(s.share) })));

/**
 * For each assignment that names an item: the suppliers on it with no live
 * quote for that item. The engine leaves such a supplier out and flags the
 * rows; this says so where the assignment is made.
 */
export async function suppliersWithoutQuote(db: Db, programId: string, list: readonly AssignmentRecord[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const withItem = list.filter((a) => a.item);
  if (!withItem.length) return out;
  const quotes = await db
    .select({ itemId: supplierRates.itemId, supplierId: supplierRates.supplierId })
    .from(supplierRates)
    .where(and(eq(supplierRates.programId, programId), isNull(supplierRates.deletedAt), sql`${supplierRates.status} <> 'Expired'`, inArray(supplierRates.itemId, [...new Set(withItem.map((a) => a.item!.id))])));
  const has = new Set(quotes.map((q) => `${q.itemId}|${q.supplierId}`));
  for (const a of withItem) {
    const missing = a.suppliers.filter((s) => !has.has(`${a.item!.id}|${s.supplierId}`)).map((s) => s.supplier);
    if (missing.length) out.set(a.id, missing);
  }
  return out;
}

/** Removes the assignments made on a line or a venue that is being deleted, in the same transaction. */
export async function removeAssignmentsAt(tx: Db, programId: string, at: { lineId: string } | { venueId: string }, actorId: string, reason: string) {
  await tx
    .update(supplierAssignments)
    .set({ deletedAt: new Date(), deletedBy: actorId, deleteReason: reason, version: sql`${supplierAssignments.version} + 1` })
    .where(and(eq(supplierAssignments.programId, programId), isNull(supplierAssignments.deletedAt), 'lineId' in at ? eq(supplierAssignments.lineId, at.lineId) : eq(supplierAssignments.venueId, at.venueId)));
}

/**
 * Loads engine-shaped assignments (used by the seed, tests and the reference
 * cases): venues by name, lines by code, items by code, disciplines and
 * suppliers by name. Everything named must already be in the program.
 */
export async function loadAssignments(tx: Db, programId: string, actorId: string | null, list: readonly SupplierAssignment[]) {
  if (!list.length) return;
  const live = <T extends { programId: any; deletedAt: any }>(t: T) => and(eq(t.programId, programId), isNull(t.deletedAt));
  const [vs, ls, is, ds, ss] = await Promise.all([
    tx.select({ id: venues.id, name: venues.name }).from(venues).where(live(venues)),
    tx.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(live(forecastLines)),
    tx.select({ id: catalogItems.id, code: catalogItems.code }).from(catalogItems).where(live(catalogItems)),
    tx.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(live(referenceItems), eq(referenceItems.list, 'discipline'))),
    tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(live(suppliers)),
  ]);
  const key = (v: string) => v.trim().toLowerCase();
  const find = (what: string, rows: { id: string }[], name: (r: any) => string, wanted: string | undefined) => {
    if (wanted === undefined) return null;
    const row = rows.find((r) => key(name(r)) === key(wanted));
    if (!row) throw new Error(`Unknown ${what} ${wanted} in a supplier assignment`);
    return row.id;
  };
  for (const a of list) {
    const [made] = await tx
      .insert(supplierAssignments)
      .values({
        programId,
        venueId: find('venue', vs, (r) => r.name, a.venue),
        lineId: find('line', ls, (r) => r.code, a.lineId),
        itemId: find('catalog item', is, (r) => r.code, a.itemCode),
        disciplineId: find('discipline', ds, (r) => r.value, a.discipline),
        createdBy: actorId,
        updatedBy: actorId,
      })
      .returning({ id: supplierAssignments.id });
    await tx.insert(supplierAssignmentShares).values(a.suppliers.map((s) => ({ assignmentId: made!.id, supplierId: find('supplier', ss, (r) => r.name, s.supplier)!, share: String(s.share) })));
  }
}

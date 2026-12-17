// Forecast lines, quantity rows and cost rows as records, read with the names
// their links point at.
//
// A line links to its workstream, its categories, its owner and its
// assumptions. A quantity row links to a catalog item or a mix and, for labor
// with no window, to a phase. A cost row links to its unit and its assumption.
// The engine and the screens still read names, codes and assumption keys, so
// the readers here join them in. A quantity row has no type of its own: the
// pricing model of its item gives it its shape.

import { and, asc, eq, getTableColumns, isNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { lineCode, lineCodeNumber, rowShape, type Daily, type RowShape } from '@rolling-forecast/domain';
import type { Db } from '../db/client.js';
import { assumptionDefs, catalogItems, expenseRows, forecastLines, mixProfiles, quantityRows, referenceItems, users, venueWindows } from '../db/schema.js';
import { HttpError } from '../http.js';

const badRequest = (msg: string) => new HttpError(400, msg);

// ------------------------------------------------------------------ lines

const workstreamOf = alias(referenceItems, 'line_workstream');
const revenueCategoryOf = alias(referenceItems, 'line_revenue_category');
const expenseCategoryOf = alias(referenceItems, 'line_expense_category');
const ownerOf = alias(users, 'line_owner');
const revenueAssumptionOf = alias(assumptionDefs, 'line_revenue_assumption');
const marginAssumptionOf = alias(assumptionDefs, 'line_margin_assumption');

const lineColumns = {
  ...getTableColumns(forecastLines),
  /** The names the links point at as they are now, '' where there is none. */
  workstream: sql<string>`coalesce(${workstreamOf.value}, '')`,
  revenueCategory: sql<string>`coalesce(${revenueCategoryOf.value}, '')`,
  expenseCategory: sql<string>`coalesce(${expenseCategoryOf.value}, '')`,
  owner: sql<string>`coalesce(${ownerOf.displayName}, '')`,
  /** False once the owner is no longer on the program's team. */
  ownerOnTeam: sql<boolean>`exists (select 1 from program_members m where m.program_id = ${forecastLines.programId} and m.user_id = ${forecastLines.ownerId})`,
  revenueAssumptionKey: sql<string>`coalesce(${revenueAssumptionOf.key}, '')`,
  marginAssumptionKey: sql<string>`coalesce(${marginAssumptionOf.key}, '')`,
};

export type LineRow = typeof forecastLines.$inferSelect;
/** A line with the names of what it links to. */
export type LineView = LineRow & { workstream: string; revenueCategory: string; expenseCategory: string; owner: string; ownerOnTeam: boolean; revenueAssumptionKey: string; marginAssumptionKey: string };

/** A program's live lines, narrowed by `where`. */
export function readLines(db: Db, programId: string, where?: SQL): Promise<LineView[]> {
  return db
    .select(lineColumns)
    .from(forecastLines)
    .leftJoin(workstreamOf, eq(workstreamOf.id, forecastLines.workstreamId))
    .leftJoin(revenueCategoryOf, eq(revenueCategoryOf.id, forecastLines.revenueCategoryId))
    .leftJoin(expenseCategoryOf, eq(expenseCategoryOf.id, forecastLines.expenseCategoryId))
    .leftJoin(ownerOf, eq(ownerOf.id, forecastLines.ownerId))
    .leftJoin(revenueAssumptionOf, eq(revenueAssumptionOf.id, forecastLines.revenueAssumptionId))
    .leftJoin(marginAssumptionOf, eq(marginAssumptionOf.id, forecastLines.marginAssumptionId))
    .where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt), where));
}

/** The category a line reports under: an Expense line's expense category, any other line's revenue category. */
export const lineCategory = (l: { model: string; revenueCategory: string; expenseCategory: string }) => (l.model === 'Expense' ? l.expenseCategory : l.revenueCategory);

/** The next codes the app hands out in a program. Codes are never reused, so deleted lines count too. Run inside the transaction that adds the lines. */
export async function nextLineCodes(tx: Db, programId: string, n: number): Promise<string[]> {
  // One program's lines are numbered one at a time.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`line-codes:${programId}`}))`);
  const taken = await tx.select({ code: forecastLines.code }).from(forecastLines).where(eq(forecastLines.programId, programId));
  const top = taken.reduce((m, r) => Math.max(m, lineCodeNumber(r.code)), 0);
  return Array.from({ length: n }, (_, i) => lineCode(top + 1 + i));
}

// ------------------------------------------------------------ quantity rows

const itemUnitOf = alias(referenceItems, 'row_item_unit');
const itemDisciplineOf = alias(referenceItems, 'row_item_discipline');
const mixUnitOf = alias(referenceItems, 'row_mix_unit');
const phaseOf = alias(referenceItems, 'row_phase');
const windowPhaseOf = alias(referenceItems, 'row_window_phase');

export type QtyRow = typeof quantityRows.$inferSelect;
/** A quantity row with what its item or mix says about it. */
export interface RowView extends QtyRow {
  /** The item's or mix's code as it is now; for a row from before rows were links whose code matched nothing, that old code. */
  code: string;
  /** False only for such an old row: it is not priced. */
  inCatalog: boolean;
  shape: RowShape;
  /** The item's pricing model; null for a mix. */
  pricing: string | null;
  description: string;
  unit: string;
  /** The item's discipline from the Disciplines list, '' for a mix or where it has none. */
  itemDiscipline: string;
  minHireDays: number;
  /** The phase the row shows: its window's when it is on one, else its own. */
  phase: string;
}

/**
 * A program's live quantity rows in their order, narrowed by `where`.
 * Held rows are the copies of what the client approved, kept while a line is
 * revised. They are left out unless asked for: 'held' reads only them, 'all' both.
 */
export async function readRows(db: Db, programId: string, where?: SQL, which: 'working' | 'held' | 'all' = 'working'): Promise<RowView[]> {
  const rows = await db
    .select({
      row: quantityRows,
      itemCode: catalogItems.code, pricing: catalogItems.pricing, itemDescription: catalogItems.description, minHireDays: catalogItems.minHireDays,
      itemUnit: itemUnitOf.value, itemDiscipline: itemDisciplineOf.value,
      mixCode: mixProfiles.code, mixDescription: mixProfiles.description, mixUnit: mixUnitOf.value,
      ownPhase: phaseOf.value, windowPhase: windowPhaseOf.value,
    })
    .from(quantityRows)
    .leftJoin(catalogItems, eq(catalogItems.id, quantityRows.itemId))
    .leftJoin(itemUnitOf, eq(itemUnitOf.id, catalogItems.unitId))
    .leftJoin(itemDisciplineOf, eq(itemDisciplineOf.id, catalogItems.disciplineId))
    .leftJoin(mixProfiles, eq(mixProfiles.id, quantityRows.mixId))
    .leftJoin(mixUnitOf, eq(mixUnitOf.id, mixProfiles.unitId))
    .leftJoin(phaseOf, eq(phaseOf.id, quantityRows.phaseId))
    .leftJoin(venueWindows, eq(venueWindows.id, quantityRows.windowId))
    .leftJoin(windowPhaseOf, eq(windowPhaseOf.id, venueWindows.phaseId))
    .where(and(eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt), which === 'all' ? undefined : eq(quantityRows.held, which === 'held'), where))
    .orderBy(asc(quantityRows.sortOrder), asc(quantityRows.createdAt), asc(quantityRows.id));
  return rows.map((r) => ({
    ...r.row,
    code: r.itemCode ?? r.mixCode ?? r.row.legacyCode ?? '',
    inCatalog: !!(r.row.itemId || r.row.mixId),
    // An old row with no item keeps the shape it was entered in: only a labor row has a shift.
    shape: r.row.itemId ? rowShape(r.pricing) : r.row.mixId ? 'quantity' : r.row.shiftId ? 'labor' : 'quantity',
    pricing: r.row.itemId ? r.pricing : null,
    description: r.itemDescription ?? r.mixDescription ?? '',
    unit: r.itemUnit ?? r.mixUnit ?? '',
    itemDiscipline: r.itemDiscipline ?? '',
    minHireDays: r.minHireDays ?? 0,
    phase: (r.row.windowId ? r.windowPhase : r.ownPhase) ?? '',
  }));
}

export async function readRow(db: Db, programId: string, rowId: string): Promise<RowView> {
  const [row] = await readRows(db, programId, eq(quantityRows.id, rowId));
  if (!row) throw new HttpError(404, 'Row not found');
  return row;
}

/** A row as the screens read it: the fields its shape has. */
export function rowFields(q: RowView) {
  const base = {
    id: q.id, shape: q.shape, itemId: q.itemId, mixId: q.mixId, code: q.code, inCatalog: q.inCatalog, pricing: q.pricing, itemDiscipline: q.itemDiscipline,
    description: q.description, unit: q.unit, note: q.note, version: q.version,
  };
  if (q.shape === 'quantity') return { ...base, quantity: Number(q.quantity ?? 0) };
  const daily = (q.daily as Daily | null) ?? null;
  if (q.shape === 'labor') {
    return { ...base, crew: Number(q.count ?? 0), days: Number(q.days ?? 0), phaseId: q.phaseId, phase: q.phase, windowId: q.windowId, billable: q.billable, uplift: Number(q.uplift), shiftId: q.shiftId, daily };
  }
  return { ...base, units: Number(q.count ?? 0), days: Number(q.days ?? 0), daily };
}

export interface RowTarget {
  itemId: string | null;
  mixId: string | null;
  code: string;
  shape: RowShape;
}

/**
 * The catalog item or mix a row is for. A row takes a live item that has a
 * client price side, or a live mix; a retired one stays on the rows that have
 * it and is not picked for others.
 */
export async function pickRowTarget(db: Db, programId: string, pick: { itemId?: string; mixId?: string }): Promise<RowTarget> {
  if (pick.itemId) {
    const [item] = await db
      .select({ id: catalogItems.id, code: catalogItems.code, pricing: catalogItems.pricing, side: catalogItems.side, retiredAt: catalogItems.retiredAt })
      .from(catalogItems)
      .where(and(eq(catalogItems.id, pick.itemId), eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt)));
    if (!item) throw badRequest('That item is not in the catalog');
    if (item.retiredAt) throw badRequest(`${item.code} is a retired item. Restore it on the Rate cards screen to use it on a new row.`);
    if (item.side === 'Cost') throw badRequest(`${item.code} is a cost-only item, so it has no client price. A quantity row takes an item the client is charged for.`);
    return { itemId: item.id, mixId: null, code: item.code, shape: rowShape(item.pricing) };
  }
  const [mix] = await db
    .select({ id: mixProfiles.id, code: mixProfiles.code, retiredAt: mixProfiles.retiredAt })
    .from(mixProfiles)
    .where(and(eq(mixProfiles.id, pick.mixId ?? ''), eq(mixProfiles.programId, programId), isNull(mixProfiles.deletedAt)));
  if (!mix) throw badRequest('That mix is not in the mix profiles');
  if (mix.retiredAt) throw badRequest(`${mix.code} is a retired mix. Restore it on the Rate cards screen to use it on a new row.`);
  return { itemId: null, mixId: mix.id, code: mix.code, shape: 'quantity' };
}

// ---------------------------------------------------------------- cost rows

const costUnitOf = alias(referenceItems, 'cost_row_unit');
const costAssumptionOf = alias(assumptionDefs, 'cost_row_assumption');

export type CostRow = typeof expenseRows.$inferSelect;
export type CostView = CostRow & { unit: string; unitCostAssumptionKey: string };

/** A program's live cost rows in their order, narrowed by `where`. */
export function readCostRows(db: Db, programId: string, where?: SQL): Promise<CostView[]> {
  return db
    .select({ ...getTableColumns(expenseRows), unit: sql<string>`coalesce(${costUnitOf.value}, '')`, unitCostAssumptionKey: sql<string>`coalesce(${costAssumptionOf.key}, '')` })
    .from(expenseRows)
    .leftJoin(costUnitOf, eq(costUnitOf.id, expenseRows.unitId))
    .leftJoin(costAssumptionOf, eq(costAssumptionOf.id, expenseRows.unitCostAssumptionId))
    .where(and(eq(expenseRows.programId, programId), isNull(expenseRows.deletedAt), where))
    .orderBy(asc(expenseRows.sortOrder), asc(expenseRows.createdAt), asc(expenseRows.id));
}

export function expenseRowFields(r: CostView) {
  return {
    id: r.id, description: r.description, quantity: Number(r.quantity), unitId: r.unitId, unit: r.unit, unitCost: Number(r.unitCost), unitCostAssumptionKey: r.unitCostAssumptionKey,
    basis: r.basis, month: r.month, note: r.note, version: r.version,
  };
}

// ------------------------------------------------------------- audit trail

/** A line or row as its table holds it: the joined names are left out of the audit trail, which records the links. */
export function lineRecord(l: LineView): LineRow {
  const { workstream: _w, revenueCategory: _r, expenseCategory: _e, owner: _o, ownerOnTeam: _t, revenueAssumptionKey: _rk, marginAssumptionKey: _mk, ...record } = l;
  return record;
}
export function rowRecord(r: RowView): QtyRow {
  const { code: _c, inCatalog: _i, shape: _s, pricing: _p, description: _d, unit: _u, itemDiscipline: _g, minHireDays: _m, phase: _ph, ...record } = r;
  return record;
}

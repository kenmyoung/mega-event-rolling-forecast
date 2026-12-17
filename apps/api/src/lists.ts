// Program lists: what uses each value, and the rules that keep a list and the
// records that pick from it in step.
//
// Every field that picks from a list is a link (a forecast line's workstream
// and categories, a team position's workstream, a labor row's phase, a cost
// row's unit, an assumption's unit, a catalog item's unit and discipline, a
// mix's unit, a venue's cluster, a venue window's phase): it is counted
// through the link and needs nothing from a rename. USES is kept for a field
// that would hold a value by name, and holds none now.

import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { listKey, LIST_LABELS, REFERENCE_LISTS, STARTER_LIST_VALUES, type ReferenceList } from '@rolling-forecast/domain';
import type { Db } from './db/client.js';
import { assumptionDefs, catalogItems, clientCommitments, expenseRows, forecastLines, mixProfiles, quantityRows, referenceItems, supplierAssignments, teamPositions, teamWorkstreams, venueWindows, venues } from './db/schema.js';

export type ListRow = typeof referenceItems.$inferSelect;

interface Use {
  table: PgTable;
  programId: AnyPgColumn;
  deletedAt: AnyPgColumn;
  column: AnyPgColumn;
  /** What the record is called, one and many. */
  what: [string, string];
}

const use = <T extends PgTable & { programId: AnyPgColumn; deletedAt: AnyPgColumn }>(table: T, column: AnyPgColumn, one: string, many: string): Use => ({
  table, programId: table.programId, deletedAt: table.deletedAt, column, what: [one, many],
});

/** The text fields that still carry a list's values by name. */
const USES: Record<ReferenceList, Use[]> = {
  workstream: [],
  revenue_category: [],
  expense_category: [],
  unit: [],
  phase: [],
  discipline: [],
  cluster: [],
};
const LINES: [string, string] = ['forecast line', 'forecast lines'];
const LABOR_ROWS: [string, string] = ['labor row', 'labor rows'];
const COST_ROWS: [string, string] = ['cost row', 'cost rows'];
const VENUES: [string, string] = ['venue', 'venues'];
const WINDOWS: [string, string] = ['venue window', 'venue windows'];
const ASSUMPTIONS: [string, string] = ['assumption', 'assumptions'];
const ITEMS: [string, string] = ['catalog item', 'catalog items'];
const ASSIGNMENTS: [string, string] = ['supplier assignment', 'supplier assignments'];
const MIX_PROFILES: [string, string] = ['mix profile', 'mix profiles'];
const POSITIONS: [string, string] = ['team position', 'team positions'];
const TEAM_INVOICES: [string, string] = ['client invoice on its team', 'client invoices on its team'];

export interface Usage {
  total: number;
  parts: { what: [string, string]; n: number }[];
}

/** "3 forecast lines and 1 team position" */
export function describeUse(u: Usage | undefined): string {
  if (!u?.total) return '';
  const parts = u.parts.map((p) => `${p.n} ${p.n === 1 ? p.what[0] : p.what[1]}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!;
}

/** What uses each value of the lists asked for, keyed by list then by the value's name key. */
export async function listUsage(db: Db, programId: string, lists: readonly ReferenceList[] = REFERENCE_LISTS): Promise<Map<ReferenceList, Map<string, Usage>>> {
  const out = new Map<ReferenceList, Map<string, Usage>>();
  const add = (list: ReferenceList, key: string, what: [string, string], n: number) => {
    if (!key || !n) return;
    const byKey = out.get(list) ?? out.set(list, new Map()).get(list)!;
    const u = byKey.get(key) ?? byKey.set(key, { total: 0, parts: [] }).get(key)!;
    u.total += n;
    const part = u.parts.find((p) => p.what === what);
    if (part) part.n += n;
    else u.parts.push({ what, n });
  };
  for (const list of lists) {
    for (const u of USES[list]) {
      const key = sql<string>`lower(btrim(${u.column}))`;
      const rows = await db.select({ key, n: sql<number>`count(*)::int` }).from(u.table).where(and(eq(u.programId, programId), isNull(u.deletedAt))).groupBy(key);
      for (const r of rows) add(list, r.key, u.what, r.n);
    }
  }
  // Links: counted through the link, whatever the value is called now.
  const key = sql<string>`lower(btrim(${referenceItems.value}))`;
  const linked = async <T extends PgTable & { programId: AnyPgColumn; deletedAt: AnyPgColumn }>(list: ReferenceList, table: T, column: AnyPgColumn, what: [string, string]) => {
    const rows = await db
      .select({ key, n: sql<number>`count(*)::int` })
      .from(table as PgTable)
      .innerJoin(referenceItems, eq(referenceItems.id, column))
      .where(and(eq(table.programId, programId), isNull(table.deletedAt)))
      .groupBy(key);
    for (const r of rows) add(list, r.key, what, r.n);
  };
  if (lists.includes('workstream')) {
    await linked('workstream', forecastLines, forecastLines.workstreamId, LINES);
    await linked('workstream', teamPositions, teamPositions.workstreamId, POSITIONS);
    // A client invoice on a workstream's team keeps the workstream in use after its positions go.
    const rows = await db
      .select({ key, n: sql<number>`count(*)::int` })
      .from(clientCommitments)
      .innerJoin(teamWorkstreams, eq(teamWorkstreams.id, clientCommitments.teamId))
      .innerJoin(referenceItems, eq(referenceItems.id, teamWorkstreams.workstreamId))
      .where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt)))
      .groupBy(key);
    for (const r of rows) add('workstream', r.key, TEAM_INVOICES, r.n);
  }
  if (lists.includes('revenue_category')) await linked('revenue_category', forecastLines, forecastLines.revenueCategoryId, LINES);
  if (lists.includes('expense_category')) await linked('expense_category', forecastLines, forecastLines.expenseCategoryId, LINES);
  if (lists.includes('unit')) {
    await linked('unit', expenseRows, expenseRows.unitId, COST_ROWS);
    await linked('unit', catalogItems, catalogItems.unitId, ITEMS);
    await linked('unit', mixProfiles, mixProfiles.unitId, MIX_PROFILES);
    await linked('unit', assumptionDefs, assumptionDefs.perUnitId, ASSUMPTIONS);
  }
  if (lists.includes('discipline')) {
    await linked('discipline', catalogItems, catalogItems.disciplineId, ITEMS);
    await linked('discipline', supplierAssignments, supplierAssignments.disciplineId, ASSIGNMENTS);
  }
  if (lists.includes('cluster')) await linked('cluster', venues, venues.clusterId, VENUES);
  if (lists.includes('phase')) {
    await linked('phase', venueWindows, venueWindows.phaseId, WINDOWS);
    await linked('phase', quantityRows, quantityRows.phaseId, LABOR_ROWS);
  }
  return out;
}

/** Carries a rename to every record that holds the old name. */
export async function renameEverywhere(tx: Db, programId: string, list: ReferenceList, from: string, to: string) {
  const old = listKey(from);
  for (const u of USES[list]) {
    await tx.update(u.table).set({ [u.column.name]: to } as never).where(and(eq(u.programId, programId), sql`lower(btrim(${u.column})) = ${old}`));
  }
}

/** A program's live list values in their order, retired ones included. */
export const readLists = (db: Db, programId: string, list?: ReferenceList) =>
  db
    .select()
    .from(referenceItems)
    .where(and(eq(referenceItems.programId, programId), isNull(referenceItems.deletedAt), list ? eq(referenceItems.list, list) : undefined))
    .orderBy(asc(referenceItems.list), asc(referenceItems.sortOrder), asc(referenceItems.value));

/**
 * Adds values to the end of a list. A name already in the list, ignoring
 * capitals, is skipped and reported, whether it is in use or retired.
 */
export async function addListValues(tx: Db, programId: string, list: ReferenceList, values: readonly string[], actorId: string | null) {
  const existing = await readLists(tx, programId, list);
  const taken = new Map(existing.map((r) => [listKey(r.value), r]));
  let next = existing.reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1;
  const added: ListRow[] = [];
  const skipped: { value: string; retired: boolean }[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const clash = taken.get(listKey(value));
    if (clash) {
      skipped.push({ value, retired: !!clash.retiredAt });
      continue;
    }
    const [row] = await tx.insert(referenceItems).values({ programId, list, value, sortOrder: next++, createdBy: actorId, updatedBy: actorId }).returning();
    taken.set(listKey(value), row!);
    added.push(row!);
  }
  return { added, skipped };
}

/** The values every new program starts with. */
export async function seedLists(tx: Db, programId: string, actorId: string | null) {
  for (const list of REFERENCE_LISTS) {
    if (STARTER_LIST_VALUES[list].length) await addListValues(tx, programId, list, STARTER_LIST_VALUES[list], actorId);
  }
}

/** Copies another program's lists: names and order. Retired values are left behind. */
export async function copyLists(tx: Db, fromProgramId: string, toProgramId: string, actorId: string | null) {
  const rows = (await readLists(tx, fromProgramId)).filter((r) => !r.retiredAt);
  for (const list of REFERENCE_LISTS) {
    await addListValues(tx, toProgramId, list, rows.filter((r) => r.list === list).map((r) => r.value), actorId);
  }
}

/** The name of a list as a sentence uses it: "the Units list". */
export const listName = (list: ReferenceList) => `the ${LIST_LABELS[list].name} list`;

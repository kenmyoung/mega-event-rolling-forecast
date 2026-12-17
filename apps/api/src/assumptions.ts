// Assumptions: one record each (assumption_defs) with the versions of its
// value beneath (assumptions). This module holds what the routes share: what
// uses an assumption, the check a field makes before it picks one, the keys
// the app hands out, and loading or copying assumptions into a program.
//
// A forecast line, a cost row, a catalog item, a day type and a shift link to
// the assumptions they pick. The team plan's fields still store a key as text
// until their pass turns them into links. Keys never change, so the text stays
// right; these checks keep every pick pointing at a live assumption with the
// purpose the field takes.

import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  ASSUMPTION_USES, assumptionKey, assumptionKeyNumber, listKey, NO_ASSUMPTION_USES, PURPOSE_VALUE_TYPE, purposeOfDriverType, valueTypeOfUnit,
  type AssumptionPurpose, type AssumptionUse, type AssumptionUseCounts, type ValueType,
} from '@rolling-forecast/domain';
import type { Assumption } from '@rolling-forecast/engine';
import type { Db } from './db/client.js';
import { assumptionDefs, assumptions, catalogItems, dayTypes, expenseRows, forecastLines, programMembers, referenceItems, shifts, teamOneTimeRules, teamPositions, users } from './db/schema.js';
import { HttpError } from './http.js';

const badRequest = (msg: string) => new HttpError(400, msg);

export type AssumptionDef = typeof assumptionDefs.$inferSelect;
export type AssumptionVersionRow = typeof assumptions.$inferSelect;

/** The basis of a one-time team rule whose assumption is a share of salary; any other basis is an amount per person. */
export const SALARY_BASIS = 'Salary %';
export const oneTimeUse = (basis: string): AssumptionUse => (basis === SALARY_BASIS ? 'oneTimeSalary' : 'oneTimePerPerson');

/** Every key a program's day types and shifts name as an uplift, repeats included. These are links: the key comes from the assumption they point at. */
export async function upliftKeys(db: Db, programId: string): Promise<string[]> {
  const [types, shiftRows, defs] = await Promise.all([
    db.select({ client: dayTypes.clientUpliftId, supplier: dayTypes.supplierUpliftId }).from(dayTypes).where(and(eq(dayTypes.programId, programId), isNull(dayTypes.deletedAt))),
    db.select({ client: shifts.clientUpliftId, supplier: shifts.supplierUpliftId }).from(shifts).where(and(eq(shifts.programId, programId), isNull(shifts.deletedAt))),
    db.select({ id: assumptionDefs.id, key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.programId, programId)),
  ]);
  const keyOf = new Map(defs.map((d) => [d.id, d.key]));
  return [...types, ...shiftRows].flatMap((r) => [r.client, r.supplier]).map((id) => (id ? keyOf.get(id) : undefined)).filter((k): k is string => !!k);
}

/** What uses each assumption, by the field that picks it. */
export async function assumptionUsage(db: Db, programId: string): Promise<(key: string) => AssumptionUseCounts> {
  const [lineRefs, itemRefs, positionRefs, ruleRefs, costRefs, uplifts, defs] = await Promise.all([
    // Lines, items and cost rows link to their assumptions: the key comes from the assumption each points at.
    db.select({ rev: forecastLines.revenueAssumptionId, margin: forecastLines.marginAssumptionId }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
    db.select({ key: assumptionDefs.key }).from(catalogItems).innerJoin(assumptionDefs, eq(assumptionDefs.id, catalogItems.estimatedMarginId)).where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt))),
    // Team positions and one-time costs link to their assumptions too.
    db.select({ benefits: teamPositions.benefitsAssumptionId, bonus: teamPositions.bonusAssumptionId }).from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt))),
    db.select({ key: assumptionDefs.key, basis: teamOneTimeRules.basis }).from(teamOneTimeRules).innerJoin(assumptionDefs, eq(assumptionDefs.id, teamOneTimeRules.assumptionId)).where(and(eq(teamOneTimeRules.programId, programId), isNull(teamOneTimeRules.deletedAt))),
    db.select({ key: assumptionDefs.key }).from(expenseRows).innerJoin(assumptionDefs, eq(assumptionDefs.id, expenseRows.unitCostAssumptionId)).where(and(eq(expenseRows.programId, programId), isNull(expenseRows.deletedAt))),
    upliftKeys(db, programId),
    db.select({ id: assumptionDefs.id, key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.programId, programId)),
  ]);
  const idOf = new Map(defs.map((d) => [d.key, d.id]));
  return (key) => ({
    lineRevenue: lineRefs.filter((l) => l.rev && l.rev === idOf.get(key)).length,
    lineMargin: lineRefs.filter((l) => l.margin && l.margin === idOf.get(key)).length,
    fallbackMargin: itemRefs.filter((i) => i.key === key).length,
    uplift: uplifts.filter((k) => k === key).length,
    teamRate: positionRefs.filter((p) => (p.benefits && p.benefits === idOf.get(key)) || (p.bonus && p.bonus === idOf.get(key))).length,
    oneTimeSalary: ruleRefs.filter((r) => r.key === key && r.basis === SALARY_BASIS).length,
    oneTimePerPerson: ruleRefs.filter((r) => r.key === key && r.basis !== SALARY_BASIS).length,
    expenseUnitCost: costRefs.filter((r) => r.key === key).length,
  });
}

export interface AssumptionPick {
  key: string | null | undefined;
  use: AssumptionUse;
  /** What the field holds now. Leaving it as it is always passes, so old data can still be saved. */
  current?: string | null;
}

/**
 * Refuses a pick that is not a live assumption with the purpose its field
 * takes. An assumption with only a proposal can be picked: it counts as zero
 * until adopted.
 */
export async function checkAssumptionPicks(db: Db, programId: string, picks: AssumptionPick[]) {
  const asked = picks.filter((p): p is AssumptionPick & { key: string } => !!p.key && p.key !== (p.current ?? ''));
  if (!asked.length) return;
  const keys = [...new Set(asked.map((p) => p.key))];
  const [defs, versions] = await Promise.all([
    db.select({ key: assumptionDefs.key, purpose: assumptionDefs.purpose }).from(assumptionDefs).where(and(eq(assumptionDefs.programId, programId), isNull(assumptionDefs.deletedAt), inArray(assumptionDefs.key, keys))),
    db.select({ key: assumptions.key }).from(assumptions).where(and(eq(assumptions.programId, programId), isNull(assumptions.deletedAt), inArray(assumptions.key, keys), inArray(assumptions.status, ['Active', 'Proposed']))),
  ]);
  const purposeOf = new Map(defs.map((d) => [d.key, d.purpose]));
  const live = new Set(versions.map((v) => v.key));
  for (const p of asked) {
    const purpose = purposeOf.get(p.key);
    if (!purpose) throw badRequest(`Unknown assumption "${p.key}"`);
    if (!live.has(p.key)) throw badRequest(`Assumption ${p.key} is retired. Pick another, or restore it first.`);
    const want = ASSUMPTION_USES[p.use];
    if (purpose !== want.purpose) throw badRequest(`Assumption ${p.key} can't be used as ${want.as}: its purpose is ${purpose}. Pick one whose purpose is ${want.purpose}.`);
  }
}
export const checkAssumptionPick = (db: Db, programId: string, key: AssumptionPick['key'], use: AssumptionUse, current?: string | null) => checkAssumptionPicks(db, programId, [{ key, use, current }]);

/** Keys of the assumptions with this purpose that a field can pick: not retired, with an Active or Proposed version. */
export async function liveAssumptionKeys(db: Db, programId: string, purpose: AssumptionPurpose): Promise<Set<string>> {
  const rows = await db
    .select({ key: assumptionDefs.key })
    .from(assumptionDefs)
    .innerJoin(assumptions, eq(assumptions.defId, assumptionDefs.id))
    .where(and(eq(assumptionDefs.programId, programId), eq(assumptionDefs.purpose, purpose), isNull(assumptionDefs.deletedAt), isNull(assumptions.deletedAt), inArray(assumptions.status, ['Active', 'Proposed'])));
  return new Set(rows.map((r) => r.key));
}

/** The next keys the app hands out in a program. Keys are never reused, so removed assumptions count too. */
export async function nextAssumptionKeys(tx: Db, programId: string, n: number): Promise<string[]> {
  const taken = await tx.select({ key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.programId, programId));
  const top = taken.reduce((m, r) => Math.max(m, assumptionKeyNumber(r.key)), 0);
  return Array.from({ length: n }, (_, i) => assumptionKey(top + 1 + i));
}

/** The people on a program's team, by id. */
export async function teamMemberIds(db: Db, programId: string): Promise<Set<string>> {
  const rows = await db.select({ id: programMembers.userId }).from(programMembers).where(eq(programMembers.programId, programId));
  return new Set(rows.map((r) => r.id));
}

/** A live value of the program's Units list, or a refusal. */
export async function checkPerUnit(db: Db, programId: string, perUnitId: string | null | undefined) {
  if (!perUnitId) return;
  const [u] = await db.select({ retiredAt: referenceItems.retiredAt }).from(referenceItems).where(and(eq(referenceItems.id, perUnitId), eq(referenceItems.programId, programId), eq(referenceItems.list, 'unit'), isNull(referenceItems.deletedAt)));
  if (!u) throw badRequest('That unit is not in the Units list');
  if (u.retiredAt) throw badRequest('That unit is retired. Pick another, or restore it in Lists.');
}

export interface NewAssumption {
  description: string;
  purpose: AssumptionPurpose;
  valueType: ValueType;
  perUnitId?: string | null;
  ownerId: string | null;
  value: number;
}

/** Adds assumptions with generated keys, each with its first version. Run inside a transaction. */
export async function createAssumptions(tx: Db, programId: string, actorId: string | null, items: NewAssumption[], status: 'Active' | 'Proposed', note: string) {
  const keys = await nextAssumptionKeys(tx, programId, items.length);
  const by = { createdBy: actorId, updatedBy: actorId };
  const defs = await tx
    .insert(assumptionDefs)
    .values(items.map((a, i) => ({ programId, key: keys[i]!, description: a.description, purpose: a.purpose, valueType: a.valueType, perUnitId: a.valueType === 'Percentage' ? null : (a.perUnitId ?? null), ownerId: a.ownerId, ...by })))
    .returning();
  const versions = await tx
    .insert(assumptions)
    .values(defs.map((d, i) => ({ programId, defId: d.id, key: d.key, versionNo: 1, status, value: String(items[i]!.value), note, ...by })))
    .returning();
  return defs.map((def, i) => ({ def, version: versions[i]! }));
}

const CHUNK = 500;

/**
 * Loads assumptions that arrive with their own keys and versions (the demo
 * data and the reference cases). Each keeps its key. Its purpose is read from
 * its driver type and its value type from its unit; its owner is the team
 * member with the same name, or failing that whoever loads it.
 */
export async function loadAssumptions(tx: Db, programId: string, actorId: string | null, list: Assumption[]) {
  if (!list.length) return;
  const by = { createdBy: actorId, updatedBy: actorId };
  const [members, units] = await Promise.all([
    tx.select({ id: users.id, name: users.displayName }).from(programMembers).innerJoin(users, eq(users.id, programMembers.userId)).where(eq(programMembers.programId, programId)),
    tx.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'unit'), isNull(referenceItems.deletedAt))),
  ]);
  const memberId = new Map(members.map((m) => [listKey(m.name), m.id]));
  const unitId = new Map(units.map((u) => [listKey(u.value), u.id]));
  // The newest version of each key describes it.
  const newest = new Map<string, Assumption>();
  for (const a of list) if (!newest.has(a.id) || newest.get(a.id)!.version <= a.version) newest.set(a.id, a);
  const defId = new Map<string, string>();
  const described = [...newest.values()];
  for (let i = 0; i < described.length; i += CHUNK) {
    const rows = await tx
      .insert(assumptionDefs)
      .values(
        described.slice(i, i + CHUNK).map((a) => {
          const purpose = purposeOfDriverType(a.driverType ?? '');
          const valueType = PURPOSE_VALUE_TYPE[purpose] ?? valueTypeOfUnit(a.unit ?? '');
          return {
            programId, key: a.id, description: a.description ?? '', purpose, valueType,
            perUnitId: valueType === 'Percentage' ? null : (unitId.get(listKey(a.unit ?? '')) ?? null),
            ownerId: memberId.get(listKey(a.owner ?? '')) ?? actorId, ...by,
          };
        }),
      )
      .returning({ id: assumptionDefs.id, key: assumptionDefs.key });
    for (const r of rows) defId.set(r.key, r.id);
  }
  for (let i = 0; i < list.length; i += CHUNK) {
    await tx.insert(assumptions).values(list.slice(i, i + CHUNK).map((a) => ({ programId, defId: defId.get(a.id)!, key: a.id, versionNo: a.version, status: a.status, value: String(a.value), ...by })));
  }
}

/**
 * Copies a program's assumptions into a new one: every assumption that is not
 * retired, at its adopted value, as version 1 with the same key. The person
 * making the copy owns them. A per-unit carries over when the new program's
 * Units list has a value of the same name.
 */
export async function copyAssumptions(tx: Db, sourceId: string, targetId: string, userId: string) {
  const [defs, active, sourceUnits, targetUnits] = await Promise.all([
    tx.select().from(assumptionDefs).where(and(eq(assumptionDefs.programId, sourceId), isNull(assumptionDefs.deletedAt))),
    tx.select().from(assumptions).where(and(eq(assumptions.programId, sourceId), eq(assumptions.status, 'Active'), isNull(assumptions.deletedAt))),
    tx.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, sourceId), eq(referenceItems.list, 'unit'))),
    tx.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, targetId), eq(referenceItems.list, 'unit'), isNull(referenceItems.deletedAt))),
  ]);
  const valueOf = new Map(active.map((a) => [a.defId, a.value]));
  const unitName = new Map(sourceUnits.map((u) => [u.id, listKey(u.value)]));
  const unitHere = new Map(targetUnits.map((u) => [listKey(u.value), u.id]));
  const copied = defs.filter((d) => valueOf.has(d.id));
  if (!copied.length) return 0;
  const by = { createdBy: userId, updatedBy: userId };
  const made = await tx
    .insert(assumptionDefs)
    .values(
      copied.map((d) => ({
        programId: targetId, key: d.key, description: d.description, purpose: d.purpose, valueType: d.valueType,
        perUnitId: d.perUnitId ? (unitHere.get(unitName.get(d.perUnitId) ?? '') ?? null) : null, ownerId: userId, ...by,
      })),
    )
    .returning({ id: assumptionDefs.id, key: assumptionDefs.key });
  const newId = new Map(made.map((m) => [m.key, m.id]));
  await tx.insert(assumptions).values(copied.map((d) => ({ programId: targetId, defId: newId.get(d.key)!, key: d.key, versionNo: 1, status: 'Active', value: valueOf.get(d.id)!, ...by })));
  return copied.length;
}

export { NO_ASSUMPTION_USES };

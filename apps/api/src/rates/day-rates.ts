// Labor day types, holidays and shifts, and the prices rates hold for them.
//
// Each day type, holiday and shift is a row of its own. A day type or shift
// links to the Labor uplift assumptions used where a rate has no price for it,
// and a price on a client rate or supplier quote is a row linked to its day
// type or shift (rate_day_prices). On the wire and in the calculation engine a
// day type or shift is named by its id, and an uplift by its assumption's key.

import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { assumedDaily, dayRatesProblem, holidaysFirst, STARTER_SHIFTS, type Daily, type DayRatesInput, type DayTypeRef } from '@rolling-forecast/domain';
import { dayTypeResolver, type DayRateSettings } from '@rolling-forecast/engine';
import { checkAssumptionPicks } from '../assumptions.js';
import { audit, businessFields } from '../audit.js';
import type { Db } from '../db/client.js';
import { assumptionDefs, catalogItems, dayTypes, forecastLines, holidays, quantityRows, rateDayPrices, shifts, venues } from '../db/schema.js';
import { conflict, HttpError } from '../http.js';
import { readTimelines } from '../venue-windows.js';

const badRequest = (msg: string) => new HttpError(400, msg);

export interface DayTypeView {
  id: string;
  name: string;
  weekdays: number[];
  holidays: boolean;
  /** Keys of the Labor uplift assumptions. */
  clientUpliftId?: string;
  supplierUpliftId?: string;
  retired: boolean;
  /** Rates that hold a price for it. With any, it can be retired but not removed. */
  prices: number;
}

export interface ShiftView {
  id: string;
  name: string;
  /** The standard shift prices at the day's own price and cannot be retired or removed. */
  standard: boolean;
  clientUpliftId?: string;
  supplierUpliftId?: string;
  retired: boolean;
  prices: number;
  /** Labor rows on this shift. */
  rows: number;
}

export interface DaySettings {
  dayTypes: DayTypeView[];
  holidays: { date: string; name: string }[];
  shifts: ShiftView[];
}

type DayTypeRow = typeof dayTypes.$inferSelect;
type ShiftRow = typeof shifts.$inferSelect;

async function rawSettings(db: Db, programId: string) {
  const [types, days, shiftRows] = await Promise.all([
    db.select().from(dayTypes).where(and(eq(dayTypes.programId, programId), isNull(dayTypes.deletedAt))).orderBy(asc(dayTypes.sortOrder), asc(dayTypes.createdAt), asc(dayTypes.id)),
    db.select().from(holidays).where(and(eq(holidays.programId, programId), isNull(holidays.deletedAt))).orderBy(asc(holidays.date)),
    db.select().from(shifts).where(and(eq(shifts.programId, programId), isNull(shifts.deletedAt))).orderBy(asc(shifts.sortOrder), asc(shifts.createdAt), asc(shifts.id)),
  ]);
  return { types, days, shiftRows };
}

/** Assumption keys by id, and ids by key, for a program. */
async function assumptionIds(db: Db, programId: string) {
  const defs = await db.select({ id: assumptionDefs.id, key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.programId, programId));
  return { keyOf: new Map(defs.map((d) => [d.id, d.key])), idOf: new Map(defs.map((d) => [d.key, d.id])) };
}

const uplifts = (row: { clientUpliftId: string | null; supplierUpliftId: string | null }, keyOf: Map<string, string>) => ({
  ...(row.clientUpliftId && keyOf.has(row.clientUpliftId) ? { clientUpliftId: keyOf.get(row.clientUpliftId)! } : {}),
  ...(row.supplierUpliftId && keyOf.has(row.supplierUpliftId) ? { supplierUpliftId: keyOf.get(row.supplierUpliftId)! } : {}),
});

/** A program's day types, holidays and shifts, with what holds each in place. */
export async function readDaySettings(db: Db, programId: string): Promise<DaySettings> {
  const [{ types, days, shiftRows }, { keyOf }, priced, onRows] = await Promise.all([
    rawSettings(db, programId),
    assumptionIds(db, programId),
    db
      .select({ dayTypeId: rateDayPrices.dayTypeId, shiftId: rateDayPrices.shiftId, n: sql<number>`count(*)::int` })
      .from(rateDayPrices)
      .where(eq(rateDayPrices.programId, programId))
      .groupBy(rateDayPrices.dayTypeId, rateDayPrices.shiftId),
    db
      .select({ shiftId: quantityRows.shiftId, n: sql<number>`count(*)::int` })
      .from(quantityRows)
      .where(and(eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt), isNotNull(quantityRows.shiftId)))
      .groupBy(quantityRows.shiftId),
  ]);
  const prices = new Map(priced.map((p) => [p.dayTypeId ?? p.shiftId!, p.n]));
  const rows = new Map(onRows.map((r) => [r.shiftId, r.n]));
  return {
    dayTypes: types.map((t) => ({ id: t.id, name: t.name, weekdays: (t.weekdays as number[]) ?? [], holidays: t.holidays, ...uplifts(t, keyOf), retired: !!t.retiredAt, prices: prices.get(t.id) ?? 0 })),
    holidays: days.map((h) => ({ date: h.date, name: h.name })),
    shifts: shiftRows.map((x) => ({ id: x.id, name: x.name, standard: x.standard, ...uplifts(x, keyOf), retired: !!x.retiredAt, prices: prices.get(x.id) ?? 0, rows: rows.get(x.id) ?? 0 })),
  };
}

/**
 * The settings as the calculation reads them. Retired day types cover nothing.
 * The day type that covers holidays comes first, so a holiday wins over its
 * weekday. Every shift apart from the standard one is listed, retired or not:
 * rows already on a retired shift keep its price.
 */
export function engineDayRates(s: { dayTypes: Omit<DayTypeView, 'prices'>[]; holidays: { date: string; name: string }[]; shifts: Pick<ShiftView, 'id' | 'name' | 'standard' | 'clientUpliftId' | 'supplierUpliftId'>[] }): DayRateSettings {
  const up = (x: { clientUpliftId?: string; supplierUpliftId?: string }) => ({ ...(x.clientUpliftId ? { clientUpliftId: x.clientUpliftId } : {}), ...(x.supplierUpliftId ? { supplierUpliftId: x.supplierUpliftId } : {}) });
  return {
    dayTypes: holidaysFirst(s.dayTypes.filter((t) => !t.retired)).map((t) => ({ code: t.id, name: t.name, weekdays: t.weekdays, holidays: t.holidays, ...up(t) })),
    holidays: s.holidays,
    shifts: s.shifts.filter((x) => !x.standard).map((x) => ({ code: x.id, name: x.name, ...up(x) })),
  };
}

export async function readDayRates(db: Db, programId: string): Promise<DayRateSettings> {
  return engineDayRates(await readDaySettings(db, programId));
}

/** The price columns a labor card can carry: live day types, then live shifts apart from the standard one. */
export async function priceRefs(db: Db, programId: string): Promise<DayTypeRef[]> {
  const { types, shiftRows } = await rawSettings(db, programId);
  return [...types.filter((t) => !t.retiredAt), ...shiftRows.filter((x) => !x.standard && !x.retiredAt)].map((r) => ({ code: r.id, name: r.name }));
}

/** Ids by the code a day type or the overnight shift had before they were rows. Saved import layouts from then still use the codes. */
export async function legacyPriceKeys(db: Db, programId: string): Promise<Map<string, string>> {
  const { types, shiftRows } = await rawSettings(db, programId);
  return new Map([...types, ...shiftRows].filter((r) => r.legacyCode).map((r) => [r.legacyCode!, r.id]));
}

// ---------------------------------------------------------------- shifts on rows

/** Gives a program its starter shifts if it has none. Run inside the transaction that creates the program. */
export async function seedShifts(tx: Db, programId: string, userId: string | null) {
  const [have] = await tx.select({ id: shifts.id }).from(shifts).where(eq(shifts.programId, programId)).limit(1);
  if (have) return;
  await tx.insert(shifts).values(STARTER_SHIFTS.map((name, i) => ({ programId, name, standard: i === 0, sortOrder: i, createdBy: userId, updatedBy: userId })));
}

/** The shifts a labor row can be put on, and the one a row gets when none is named. */
export async function rowShifts(db: Db, programId: string) {
  const rows = await db.select().from(shifts).where(and(eq(shifts.programId, programId), isNull(shifts.deletedAt)));
  const standard = rows.find((r) => r.standard);
  if (!standard) throw new Error('The program has no standard shift');
  return { standard, byId: new Map(rows.map((r) => [r.id, r])) };
}

/**
 * The shift for a labor row being saved. A retired shift can stay on a row
 * that already has it, but cannot be picked.
 */
export async function pickShift(db: Db, programId: string, shiftId: string | undefined, current?: string | null): Promise<string> {
  const { standard, byId } = await rowShifts(db, programId);
  if (!shiftId) return current ?? standard.id;
  const shift = byId.get(shiftId);
  if (!shift) throw badRequest('Unknown shift');
  if (shift.retiredAt && shiftId !== current) throw badRequest(`The ${shift.name} shift is retired. Pick another, or restore it in Program setup.`);
  return shiftId;
}

// ---------------------------------------------------------------- day prices on rates

export type DayPrices = Record<string, number>;
export type RateSide = 'client' | 'supplier';

/** Every rate's prices by day type or shift id. Rates with none are not in the map. */
export async function readDayPrices(db: Db, programId: string): Promise<{ client: Map<string, DayPrices>; supplier: Map<string, DayPrices> }> {
  const rows = await db.select().from(rateDayPrices).where(eq(rateDayPrices.programId, programId));
  const client = new Map<string, DayPrices>();
  const supplier = new Map<string, DayPrices>();
  for (const r of rows) {
    const into = r.clientRateId ? client : supplier;
    const rateId = (r.clientRateId ?? r.supplierRateId)!;
    const prices = into.get(rateId) ?? {};
    prices[(r.dayTypeId ?? r.shiftId)!] = Number(r.price);
    into.set(rateId, prices);
  }
  return { client, supplier };
}

/** What a price can be filed under in a program. */
export async function priceKinds(db: Db, programId: string) {
  const { types, shiftRows } = await rawSettings(db, programId);
  return {
    dayTypes: new Map(types.map((t) => [t.id, t])),
    shifts: new Map(shiftRows.map((x) => [x.id, x])),
  };
}
type PriceKinds = Awaited<ReturnType<typeof priceKinds>>;

/**
 * Checks the day prices for a rate being saved: each is for one of the
 * program's day types or shifts that is in use (not retired, not the standard
 * shift), and the item is priced as labor. A price the rate already holds can
 * stay, so a retired day type keeps its prices through later versions.
 */
export function checkDayPrices(kinds: PriceKinds, prices: DayPrices | undefined, opts: { labor: boolean; item: string; current?: DayPrices | DayPrices[] }) {
  const held = opts.current ? [opts.current].flat() : [];
  for (const [key, price] of Object.entries(prices ?? {})) {
    // A price a rate of the item already holds is carried as it is.
    if (held.some((h) => h[key] === price)) continue;
    const dayType = kinds.dayTypes.get(key);
    const shift = kinds.shifts.get(key);
    if (!dayType && !shift) throw badRequest(`${opts.item}: a price is for a day type or shift that is not set up in Program setup`);
    if (!opts.labor) throw badRequest(`${opts.item}: only labor items take a price by day type or shift`);
    if (shift?.standard) throw badRequest(`${opts.item}: the ${shift.name} shift is the standard one, priced at the rate itself`);
    const record = (dayType ?? shift)!;
    if (record.retiredAt) throw badRequest(`${opts.item}: ${record.name} is retired. Restore it in Program setup to price it.`);
  }
}

/** Writes the prices of rates just inserted. */
export async function insertDayPrices(tx: Db, programId: string, side: RateSide, kinds: PriceKinds, rates: { id: string; dayPrices?: DayPrices | null }[]) {
  const values = rates.flatMap((r) =>
    Object.entries(r.dayPrices ?? {})
      .filter(([key, price]) => Number.isFinite(price) && (kinds.dayTypes.has(key) || kinds.shifts.has(key)))
      .map(([key, price]) => ({
        programId,
        clientRateId: side === 'client' ? r.id : null,
        supplierRateId: side === 'supplier' ? r.id : null,
        dayTypeId: kinds.dayTypes.has(key) ? key : null,
        shiftId: kinds.dayTypes.has(key) ? null : key,
        price: String(price),
      })),
  );
  for (let i = 0; i < values.length; i += 500) await tx.insert(rateDayPrices).values(values.slice(i, i + 500));
}

/** Replaces the prices of a supplier quote that is edited in place. */
export async function replaceDayPrices(tx: Db, programId: string, kinds: PriceKinds, supplierRateId: string, prices: DayPrices) {
  await tx.delete(rateDayPrices).where(eq(rateDayPrices.supplierRateId, supplierRateId));
  await insertDayPrices(tx, programId, 'supplier', kinds, [{ id: supplierRateId, dayPrices: prices }]);
}

// ---------------------------------------------------------------- what a change reprices

/**
 * Labor rows a new set of day types and holidays would price differently:
 * rows with a day that moves from one day type to another. Rows of a line the
 * client has approved (with its venue plan, or on its own) are counted apart,
 * since their charge is agreed. A line being revised is open to the change.
 */
export async function repricedRows(db: Db, programId: string, next: DayRatesInput): Promise<{ rows: number; signedOff: number }> {
  const [current, lineRows, rows, venueRows, timelines] = await Promise.all([
    readDaySettings(db, programId),
    db.select({ id: forecastLines.id, venueId: forecastLines.venueId, tier: forecastLines.tier, revision: forecastLines.revision }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
    // Labor rows are the rows with a shift. The copies kept while a line is revised are not rows of their own.
    db.select().from(quantityRows).where(and(eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt), isNotNull(quantityRows.shiftId), eq(quantityRows.held, false))),
    db.select({ id: venues.id }).from(venues).where(eq(venues.programId, programId)),
    readTimelines(db, programId),
  ]);
  const was = dayTypeResolver(engineDayRates(current));
  // New day types have no id yet; any stand-in that differs from the ids will do.
  const now = dayTypeResolver(engineDayRates({ dayTypes: next.dayTypes.map((t, i) => ({ ...t, id: t.id ?? `new-${i}` })), holidays: next.holidays, shifts: [] }));
  const lineOf = new Map(lineRows.map((l) => [l.id, l]));
  const venue = new Map(venueRows.map((v) => [v.id, v]));
  let moved = 0;
  let signedOff = 0;
  for (const r of rows) {
    const line = lineOf.get(r.lineId);
    if (!line) continue;
    const v = venue.get(line.venueId);
    const daily = (r.daily as Daily | null) ?? assumedDaily({ shape: 'labor', count: Number(r.count ?? 0), days: Number(r.days ?? 0), windowId: r.windowId }, timelines.get(v?.id ?? '') ?? []);
    if (!daily) continue;
    if (!Object.entries(daily).some(([day, qty]) => qty > 0 && was(day) !== now(day))) continue;
    moved += 1;
    if (line.tier === 'Approved' && !line.revision && r.billable) signedOff += 1;
  }
  return { rows: moved, signedOff };
}

// ---------------------------------------------------------------- saving

const sameSet = (a: readonly number[], b: readonly number[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * Saves a program's whole set of day types, holidays and shifts: adds the new
 * ones, changes the ones that differ and removes the ones left out, each with
 * its own audit entry. Run inside a transaction.
 */
export async function saveDaySettings(tx: Db, programId: string, userId: string, input: DayRatesInput) {
  const problem = dayRatesProblem(input);
  if (problem) throw badRequest(problem);
  const [{ types, days, shiftRows }, { keyOf, idOf }, usage] = await Promise.all([rawSettings(tx, programId), assumptionIds(tx, programId), readDaySettings(tx, programId)]);
  const typeById = new Map(types.map((t) => [t.id, t]));
  const shiftById = new Map(shiftRows.map((x) => [x.id, x]));
  const pricesOf = new Map([...usage.dayTypes, ...usage.shifts].map((u) => [u.id, u.prices]));
  const rowsOf = new Map(usage.shifts.map((u) => [u.id, u.rows]));
  const standard = shiftRows.find((x) => x.standard);

  for (const t of input.dayTypes) if (t.id && !typeById.has(t.id)) throw conflict(`${t.name} was removed by someone else. Reload and try again.`);
  for (const x of input.shifts) if (x.id && !shiftById.has(x.id)) throw conflict(`The ${x.name} shift was removed by someone else. Reload and try again.`);
  if (standard) {
    const sent = input.shifts.find((x) => x.id === standard.id);
    if (!sent) throw badRequest(`The ${standard.name} shift is the standard one and cannot be removed`);
    if (sent.retired) throw badRequest(`The ${standard.name} shift is the standard one and cannot be retired`);
    if (sent.clientUpliftId || sent.supplierUpliftId) throw badRequest(`The ${standard.name} shift is the standard one: it prices at the rate itself and takes no uplift`);
  }

  // An uplift newly picked must be a live Labor uplift assumption; one already in place can stay.
  const inPlace = (row: { clientUpliftId: string | null; supplierUpliftId: string | null } | undefined) => new Set([row?.clientUpliftId, row?.supplierUpliftId].filter(Boolean).map((id) => keyOf.get(id!)));
  const picks: { key: string; use: 'uplift' }[] = [];
  for (const [list, byId] of [[input.dayTypes, typeById], [input.shifts, shiftById]] as const) {
    for (const r of list) {
      const have = inPlace(r.id ? (byId as Map<string, DayTypeRow | ShiftRow>).get(r.id) : undefined);
      for (const key of [r.clientUpliftId, r.supplierUpliftId]) if (key && !have.has(key)) picks.push({ key, use: 'uplift' });
    }
  }
  await checkAssumptionPicks(tx, programId, picks);
  const link = (key: string | undefined) => (key ? (idOf.get(key) ?? null) : null);
  const stamp = { updatedAt: new Date(), updatedBy: userId };
  const record = async (entity: string, action: 'create' | 'update' | 'delete', before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined, id: string) =>
    audit(tx, { programId, actorId: userId, entity, entityId: id, action, ...(before ? { before: businessFields(before) } : {}), ...(after ? { after: businessFields(after) } : {}) });

  // Removals first, so a name freed here can be taken by a new record in the same save.
  const keptTypes = new Set(input.dayTypes.map((t) => t.id).filter(Boolean));
  for (const t of types) {
    if (keptTypes.has(t.id)) continue;
    const n = pricesOf.get(t.id) ?? 0;
    if (n) throw conflict(`${t.name} cannot be removed: ${n} ${n === 1 ? 'rate holds a price' : 'rates hold a price'} for it. Retire it instead, and its prices are kept.`);
    const [gone] = await tx.update(dayTypes).set({ deletedAt: new Date(), deletedBy: userId, deleteReason: 'Removed in Program setup', version: sql`${dayTypes.version} + 1`, ...stamp }).where(eq(dayTypes.id, t.id)).returning();
    await record('day_type', 'delete', t, gone, t.id);
  }
  const keptShifts = new Set(input.shifts.map((x) => x.id).filter(Boolean));
  for (const x of shiftRows) {
    if (keptShifts.has(x.id)) continue;
    const onRows = rowsOf.get(x.id) ?? 0;
    const n = pricesOf.get(x.id) ?? 0;
    if (onRows) throw conflict(`The ${x.name} shift cannot be removed: ${onRows} labor ${onRows === 1 ? 'row is' : 'rows are'} on it. Retire it instead, and those rows keep it.`);
    if (n) throw conflict(`The ${x.name} shift cannot be removed: ${n} ${n === 1 ? 'rate holds a price' : 'rates hold a price'} for it. Retire it instead, and its prices are kept.`);
    const [gone] = await tx.update(shifts).set({ deletedAt: new Date(), deletedBy: userId, deleteReason: 'Removed in Program setup', version: sql`${shifts.version} + 1`, ...stamp }).where(eq(shifts.id, x.id)).returning();
    await record('shift', 'delete', x, gone, x.id);
  }

  for (const [i, t] of input.dayTypes.entries()) {
    const values = { name: t.name, weekdays: [...t.weekdays].sort((a, b) => a - b), holidays: t.holidays, clientUpliftId: link(t.clientUpliftId), supplierUpliftId: link(t.supplierUpliftId), sortOrder: i };
    const before = t.id ? typeById.get(t.id)! : undefined;
    if (!before) {
      const [made] = await tx.insert(dayTypes).values({ programId, ...values, retiredAt: t.retired ? new Date() : null, createdBy: userId, updatedBy: userId }).returning();
      await record('day_type', 'create', undefined, made, made!.id);
      continue;
    }
    const same =
      before.name === values.name && sameSet(before.weekdays as number[], values.weekdays) && before.holidays === values.holidays && before.clientUpliftId === values.clientUpliftId &&
      before.supplierUpliftId === values.supplierUpliftId && !!before.retiredAt === t.retired;
    if (same) {
      if (before.sortOrder !== i) await tx.update(dayTypes).set({ sortOrder: i }).where(eq(dayTypes.id, before.id));
      continue;
    }
    const retiredAt = t.retired ? (before.retiredAt ?? new Date()) : null;
    const [after] = await tx.update(dayTypes).set({ ...values, retiredAt, version: sql`${dayTypes.version} + 1`, ...stamp }).where(eq(dayTypes.id, before.id)).returning();
    await record('day_type', 'update', before, after, before.id);
  }

  for (const [i, x] of input.shifts.entries()) {
    const values = { name: x.name, clientUpliftId: link(x.clientUpliftId), supplierUpliftId: link(x.supplierUpliftId), sortOrder: i };
    const before = x.id ? shiftById.get(x.id)! : undefined;
    if (!before) {
      const [made] = await tx.insert(shifts).values({ programId, ...values, standard: false, retiredAt: x.retired ? new Date() : null, createdBy: userId, updatedBy: userId }).returning();
      await record('shift', 'create', undefined, made, made!.id);
      continue;
    }
    const same = before.name === values.name && before.clientUpliftId === values.clientUpliftId && before.supplierUpliftId === values.supplierUpliftId && !!before.retiredAt === x.retired;
    if (same) {
      if (before.sortOrder !== i) await tx.update(shifts).set({ sortOrder: i }).where(eq(shifts.id, before.id));
      continue;
    }
    const retiredAt = x.retired ? (before.retiredAt ?? new Date()) : null;
    const [after] = await tx.update(shifts).set({ ...values, retiredAt, version: sql`${shifts.version} + 1`, ...stamp }).where(eq(shifts.id, before.id)).returning();
    await record('shift', 'update', before, after, before.id);
  }

  const byDate = new Map(days.map((h) => [h.date, h]));
  const wanted = new Map(input.holidays.map((h) => [h.date, h]));
  for (const h of days) {
    if (wanted.has(h.date)) continue;
    const [gone] = await tx.update(holidays).set({ deletedAt: new Date(), deletedBy: userId, deleteReason: 'Removed in Program setup', version: sql`${holidays.version} + 1`, ...stamp }).where(eq(holidays.id, h.id)).returning();
    await record('holiday', 'delete', h, gone, h.id);
  }
  for (const h of input.holidays) {
    const before = byDate.get(h.date);
    if (!before) {
      const [made] = await tx.insert(holidays).values({ programId, date: h.date, name: h.name, createdBy: userId, updatedBy: userId }).returning();
      await record('holiday', 'create', undefined, made, made!.id);
    } else if (before.name !== h.name) {
      const [after] = await tx.update(holidays).set({ name: h.name, version: sql`${holidays.version} + 1`, ...stamp }).where(eq(holidays.id, before.id)).returning();
      await record('holiday', 'update', before, after, before.id);
    }
  }
}

// ---------------------------------------------------------------- copying

/**
 * Copies another program's day types, holidays and shifts into a new program.
 * An uplift pick comes across only when the new program has an assumption with
 * the same key, which it does when assumptions were copied too. Retired ones
 * are left behind. Run after the assumptions are copied.
 */
export async function copyDaySettings(tx: Db, sourceId: string, targetId: string, userId: string) {
  const [{ types, days, shiftRows }, source, target] = await Promise.all([rawSettings(tx, sourceId), assumptionIds(tx, sourceId), assumptionIds(tx, targetId)]);
  const here = (id: string | null) => (id ? (target.idOf.get(source.keyOf.get(id) ?? '') ?? null) : null);
  const by = { createdBy: userId, updatedBy: userId };
  const liveTypes = types.filter((t) => !t.retiredAt);
  if (liveTypes.length) {
    await tx.insert(dayTypes).values(liveTypes.map((t, i) => ({ programId: targetId, name: t.name, weekdays: t.weekdays, holidays: t.holidays, clientUpliftId: here(t.clientUpliftId), supplierUpliftId: here(t.supplierUpliftId), sortOrder: i, ...by })));
  }
  if (days.length) await tx.insert(holidays).values(days.map((h) => ({ programId: targetId, date: h.date, name: h.name, ...by })));
  const liveShifts = shiftRows.filter((x) => !x.retiredAt);
  if (liveShifts.length) {
    await tx.insert(shifts).values(liveShifts.map((x, i) => ({ programId: targetId, name: x.name, standard: x.standard, clientUpliftId: here(x.clientUpliftId), supplierUpliftId: here(x.supplierUpliftId), sortOrder: i, ...by })));
  }
}

/** Whether an item is priced as labor, by id. */
export async function laborItems(db: Db, programId: string, itemIds: string[]): Promise<Map<string, { code: string; labor: boolean }>> {
  if (!itemIds.length) return new Map();
  const rows = await db.select({ id: catalogItems.id, code: catalogItems.code, pricing: catalogItems.pricing }).from(catalogItems).where(and(eq(catalogItems.programId, programId), inArray(catalogItems.id, itemIds)));
  return new Map(rows.map((r) => [r.id, { code: r.code, labor: r.pricing === 'Labor' }]));
}

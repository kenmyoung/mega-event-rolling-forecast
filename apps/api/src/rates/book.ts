// Reads a program's catalog and rate cards into the engine's shapes, and loads
// engine-shaped rate data into the database (used by the seed, tests and the
// rate-card importer).

import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  pricingOf,
  resolveRates,
  type Assumption,
  type AssumptionSet,
  type CatalogItem,
  type ClientRate,
  type MixComponent,
  type MixProfile,
  type Recipe,
  type PricingModel,
  type RentalTerms,
  type SupplierAssignment,
  type SupplierRate,
} from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { insertDayPrices, priceKinds, readDayPrices, readDayRates, seedShifts } from './day-rates.js';
import { loadAssumptions } from '../assumptions.js';
import { assumptionDefs, assumptions, catalogItems, clientRates, mixComponents, mixProfiles, rateChanges, recipes, supplierRates, suppliers } from '../db/schema.js';
import { engineAssignments, loadAssignments, readAssignments } from './assignments.js';
import { listIdsFor, readItems, readMixes } from './catalog.js';

export interface RateData {
  assumptions: Assumption[];
  catalog: CatalogItem[];
  clientRates: ClientRate[];
  supplierRates: SupplierRate[];
  /** Who does the work. Left out, every item is costed from its quotes alone. */
  supplierAssignments?: SupplierAssignment[];
  recipes: Recipe[];
  mixes: MixProfile[];
  mixComponents: MixComponent[];
}

const num = (v: string) => Number(v);
/** A rate's prices by day type or shift for the engine, left out when it has none. */
const dayPricesOf = (d: Record<string, number> | undefined) => (d && Object.keys(d).length ? { dayPrices: d } : {});
/** A rate's rental terms for the engine, left out when it has none. */
const rentalOf = (v: unknown) => {
  const r = (v ?? {}) as RentalTerms;
  return r.periods?.length || r.dropOff || r.pickUp || r.minHireDays !== undefined ? { rental: r } : {};
};
/** Numbers go to Postgres as text so numeric columns keep every digit. */
const dec = (v: number) => String(v);

/** Loads the live (not deleted) rate data for a program, keyed by item code as the engine expects. */
export async function readRateData(db: Db, programId: string) {
  const live = <T extends { programId: any; deletedAt: any }>(t: T) => and(eq(t.programId, programId), isNull(t.deletedAt));
  const [items, crs, sups, srs, rcs, mixes, asms, dayPrices, assigned] = await Promise.all([
    readItems(db, programId),
    db.select().from(clientRates).where(live(clientRates)),
    db.select().from(suppliers).where(live(suppliers)),
    db.select().from(supplierRates).where(live(supplierRates)),
    db.select().from(recipes).where(live(recipes)),
    readMixes(db, programId),
    db.select().from(assumptions).where(live(assumptions)),
    readDayPrices(db, programId),
    readAssignments(db, programId),
  ]);
  const comps = mixes.length ? await db.select().from(mixComponents).where(inArray(mixComponents.mixId, mixes.map((m) => m.id))) : [];

  const codeOf = new Map(items.map((i) => [i.id, i.code]));
  const supplierName = new Map(sups.map((s) => [s.id, s.name]));
  const mixCode = new Map(mixes.map((m) => [m.id, m.code]));

  const data: RateData = {
    // Retired keys are not part of the forecast.
    assumptions: asms.filter((a) => a.status !== 'Retired').map((a) => ({ id: a.key, version: a.versionNo, status: a.status as Assumption['status'], value: num(a.value) })),
    catalog: items.map((i) => ({
      code: i.code,
      discipline: i.discipline,
      description: i.description,
      unit: i.unit,
      side: i.side as CatalogItem['side'],
      pricing: i.pricing as PricingModel,
      minHireDays: i.minHireDays,
      fallbackMarginId: i.fallbackMarginKey,
      variant: i.variant,
      parentCode: i.parentCode,
    })),
    clientRates: crs
      .filter((r) => codeOf.has(r.itemId))
      .map((r) => ({ itemCode: codeOf.get(r.itemId)!, version: r.versionNo, lifecycle: r.lifecycle as ClientRate['lifecycle'], agreement: r.agreement as ClientRate['agreement'], rate: num(r.rate), ...dayPricesOf(dayPrices.client.get(r.id)), ...rentalOf(r.rental) })),
    supplierRates: srs
      .filter((r) => codeOf.has(r.itemId) && supplierName.has(r.supplierId))
      .map((r) => ({ supplier: supplierName.get(r.supplierId)!, itemCode: codeOf.get(r.itemId)!, status: r.status as SupplierRate['status'], rate: num(r.rate), ...dayPricesOf(dayPrices.supplier.get(r.id)), ...rentalOf(r.rental) })),
    supplierAssignments: engineAssignments(assigned),
    recipes: rcs
      .filter((r) => codeOf.has(r.clientItemId) && codeOf.has(r.componentItemId))
      .map((r) => ({ clientItem: codeOf.get(r.clientItemId)!, component: codeOf.get(r.componentItemId)!, factor: num(r.factor) })),
    mixes: mixes.map((m) => ({ code: m.code, description: m.description, unit: m.unit })),
    mixComponents: comps
      .filter((c) => codeOf.has(c.itemId))
      .map((c) => ({ mixCode: mixCode.get(c.mixId)!, itemCode: codeOf.get(c.itemId)!, share: num(c.share) })),
  };
  return { data, rows: { items, clientRates: crs, suppliers: sups, supplierRates: srs, recipes: rcs, mixes, mixComponents: comps }, dayPrices, assignments: assigned };
}

/** Resolves every item and mix with the engine, in Active or preview mode. */
export async function resolveProgramRates(db: Db, programId: string, set: AssumptionSet) {
  const [{ data, rows, dayPrices }, dayRates] = await Promise.all([readRateData(db, programId), readDayRates(db, programId)]);
  const book = resolveRates({ ...data, assumptionSet: set, dayRates });
  return { book, data, rows, dayPrices };
}

const CHUNK = 500;
async function insertChunked<T>(rows: T[], insert: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += CHUNK) await insert(rows.slice(i, i + CHUNK));
}

/**
 * Loads engine-shaped rate data into an empty program as one recorded change.
 * Run it inside a transaction.
 */
export async function loadRateData(tx: Db, programId: string, actorId: string | null, data: RateData, note = '') {
  const by = { createdBy: actorId, updatedBy: actorId };
  const [change] = await tx
    .insert(rateChanges)
    .values({ programId, kind: 'load', note, itemCount: data.catalog.length, detail: { clientRates: data.clientRates.length, supplierRates: data.supplierRates.length }, createdBy: actorId })
    .returning();

  await loadAssumptions(tx, programId, actorId, data.assumptions);

  const itemId = new Map<string, string>();
  const seen = new Set<string>();
  const catalog = data.catalog.filter((i) => (seen.has(i.code) ? false : (seen.add(i.code), true)));
  // The data names units, disciplines and margins; the items link to them. Names the lists lack are added.
  const unitId = await listIdsFor(tx, programId, 'unit', [...catalog.map((i) => i.unit), ...data.mixes.map((m) => m.unit ?? '')], actorId);
  const disciplineId = await listIdsFor(tx, programId, 'discipline', catalog.map((i) => i.discipline), actorId);
  const defs = await tx.select({ id: assumptionDefs.id, key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.programId, programId));
  const marginId = new Map(defs.map((d) => [d.key, d.id]));
  await insertChunked(catalog, async (c) => {
    const rows = await tx
      .insert(catalogItems)
      .values(
        c.map((i) => ({
          programId, code: i.code, disciplineId: disciplineId(i.discipline), description: i.description || i.code, unitId: unitId(i.unit), side: i.side, pricing: pricingOf(i),
          minHireDays: i.minHireDays, estimatedMarginId: marginId.get(i.fallbackMarginId) ?? null, variant: i.variant ?? '', ...by,
        })),
      )
      .returning({ id: catalogItems.id, code: catalogItems.code });
    for (const r of rows) itemId.set(r.code, r.id);
  });
  // A variant links to its parent once every item has an id.
  for (const i of catalog) {
    const parent = i.parentCode ? itemId.get(i.parentCode) : undefined;
    if (parent && parent !== itemId.get(i.code)) await tx.update(catalogItems).set({ parentId: parent }).where(eq(catalogItems.id, itemId.get(i.code)!));
  }
  const idFor = (code: string) => {
    const id = itemId.get(code);
    if (!id) throw new Error(`Unknown catalog item ${code}`);
    return id;
  };

  // Day prices arrive filed under a day type's or shift's id, its name, or the code it had before it was a row.
  await seedShifts(tx, programId, actorId);
  const kinds = await priceKinds(tx, programId);
  const priceKey = new Map<string, string>();
  for (const r of [...kinds.dayTypes.values(), ...kinds.shifts.values()]) {
    priceKey.set(r.name.trim().toLowerCase(), r.id);
    if (r.legacyCode) priceKey.set(r.legacyCode, r.id);
    priceKey.set(r.id, r.id);
  }
  const keyed = (prices: Record<string, number> | undefined) => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(prices ?? {})) {
      const id = priceKey.get(k) ?? priceKey.get(k.trim().toLowerCase());
      if (!id) throw new Error(`Unknown day type or shift ${k}`);
      out[id] = v;
    }
    return out;
  };

  await insertChunked(data.clientRates, async (c) => {
    const made = await tx
      .insert(clientRates)
      .values(c.map((r) => ({ programId, itemId: idFor(r.itemCode), versionNo: r.version, lifecycle: r.lifecycle, agreement: r.agreement, rate: dec(r.rate), rental: r.rental ?? {}, changeId: change!.id, ...by })))
      .returning({ id: clientRates.id });
    await insertDayPrices(tx, programId, 'client', kinds, made.map((m, i) => ({ id: m.id, dayPrices: keyed(c[i]!.dayPrices) })));
  });

  const supplierId = new Map<string, string>();
  for (const name of new Set(data.supplierRates.map((s) => s.supplier))) {
    const [s] = await tx.insert(suppliers).values({ programId, name, ...by }).returning();
    supplierId.set(name, s!.id);
  }
  await insertChunked(data.supplierRates, async (c) => {
    const made = await tx
      .insert(supplierRates)
      .values(c.map((r) => ({ programId, supplierId: supplierId.get(r.supplier)!, itemId: idFor(r.itemCode), status: r.status, rate: dec(r.rate), rental: r.rental ?? {}, ...by })))
      .returning({ id: supplierRates.id });
    await insertDayPrices(tx, programId, 'supplier', kinds, made.map((m, i) => ({ id: m.id, dayPrices: keyed(c[i]!.dayPrices) })));
  });

  await insertChunked(data.recipes, (c) =>
    tx.insert(recipes).values(c.map((r) => ({ programId, clientItemId: idFor(r.clientItem), componentItemId: idFor(r.component), factor: dec(r.factor), ...by }))),
  );

  for (const m of data.mixes) {
    const [mix] = await tx.insert(mixProfiles).values({ programId, code: m.code, description: m.description ?? '', unitId: unitId(m.unit), ...by }).returning();
    const comps = data.mixComponents.filter((c) => c.mixCode === m.code);
    if (comps.length) await tx.insert(mixComponents).values(comps.map((c) => ({ mixId: mix!.id, itemId: idFor(c.itemCode), share: dec(c.share) })));
  }
  // Assignments for the whole program go in with the rates. Ones on a venue or a line wait for loadAssignments, once those exist.
  await loadAssignments(tx, programId, actorId, (data.supplierAssignments ?? []).filter((a) => a.lineId === undefined && a.venue === undefined));
  return { changeId: change!.id, items: itemId.size };
}

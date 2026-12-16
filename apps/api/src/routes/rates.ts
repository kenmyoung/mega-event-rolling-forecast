// Catalog and rate cards (RCT-01 to RCT-08).
//
// Everyone in a program can read the catalog at client rates. Supplier rates,
// costs, margins, recipes and fallback margins are only in responses for roles
// with costs.view (NFR-01); the venue-role serializers have no such fields.

import { and, asc, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  can,
  dayRatesProblem,
  catalogItemCreateSchema,
  catalogItemUpdateSchema,
  clientRateAdoptSchema,
  clientRateAgreementSchema,
  clientRateProposalSchema,
  dayRatesUpdateSchema,
  deleteSchema,
  mixCreateSchema,
  recipeCreateSchema,
  supplierCreateSchema,
  supplierRateCreateSchema,
  supplierRateUpdateSchema,
  type Principal,
  type RentalTermsInput,
} from '@rolling-forecast/domain';
import { SUPPLIER_TIERS, type ResolvedItem, type ResolvedMix } from '@rolling-forecast/engine';
import { checkAssumptionPick } from '../assumptions.js';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { catalogItems, clientRates, mixComponents, mixProfiles, programs, quantityRows, rateChanges, recipes, supplierRates, suppliers, teamPositions } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { resolveProgramRates } from '../rates/book.js';
import { checkDayPrices, insertDayPrices, laborItems, priceKinds, readDayPrices, readDaySettings, replaceDayPrices, repricedRows, saveDaySettings, type DayPrices } from '../rates/day-rates.js';

type ItemRow = typeof catalogItems.$inferSelect;
type ClientRateRow = typeof clientRates.$inferSelect;

const stale = (what: string) => conflict(`This ${what} was changed by someone else. Reload and try again.`);
const badRequest = (msg: string) => new HttpError(400, msg);

function requireCap(who: Principal, cap: Parameters<typeof can>[1]) {
  if (!can(who, cap)) throw forbidden();
}

type DayPriceMap = Map<string, DayPrices>;
const rateVersion = (r: ClientRateRow | undefined, days: DayPriceMap) =>
  r ? { id: r.id, version: r.versionNo, agreement: r.agreement, rate: Number(r.rate), dayPrices: days.get(r.id) ?? {}, rental: (r.rental ?? {}) as RentalTermsInput } : null;

/** Catalog row at client rates: the only shape venue roles ever receive. */
function clientView(item: ItemRow, resolved: ResolvedItem | undefined, days: DayPriceMap, active?: ClientRateRow, proposed?: ClientRateRow) {
  return {
    id: item.id,
    code: item.code,
    discipline: item.discipline,
    description: item.description,
    unit: item.unit,
    side: item.side,
    pricing: item.pricing,
    minHireDays: item.minHireDays,
    variant: item.variant,
    parentCode: item.parentCode,
    version: item.version,
    /** The client rate in force for the requested set (Active, or Proposed in preview). */
    clientRate: resolved?.clientRate ?? 0,
    clientAgreement: resolved?.clientAgreement ?? 'None',
    /** Client prices by day type or shift id, where they differ from the base (card price or program uplift). */
    clientDay: resolved?.clientDay ?? {},
    active: rateVersion(active, days),
    proposed: rateVersion(proposed, days),
  };
}

/** Adds internal cost fields for roles that can see costs. */
function costView(item: ItemRow, resolved: ResolvedItem | undefined, days: DayPriceMap, active?: ClientRateRow, proposed?: ClientRateRow) {
  return {
    ...clientView(item, resolved, days, active, proposed),
    fallbackMarginKey: item.fallbackMarginKey,
    fallbackMargin: resolved?.fallbackMargin ?? 0,
    supplierRate: resolved?.supplierRate ?? 0,
    supplierShare: resolved?.supplierShare ?? 0,
    supplierBasis: SUPPLIER_TIERS[resolved?.supplierRank ?? 0],
    recipeRows: resolved?.recipeRows ?? 0,
    recipeCost: resolved?.recipeCost ?? 0,
    cost: resolved?.cost ?? 0,
    costDay: resolved?.costDay ?? {},
    costBasis: resolved?.costBasis ?? 'Estimated',
    impliedMargin: resolved?.impliedMargin ?? null,
    check: resolved?.check ?? 'OK',
  };
}

function mixView(m: typeof mixProfiles.$inferSelect, comps: { itemId: string; code: string; share: number }[], r: ResolvedMix | undefined, seesCosts: boolean) {
  const base = {
    id: m.id,
    code: m.code,
    description: m.description,
    unit: m.unit,
    version: m.version,
    components: comps,
    shareTotal: r?.shareTotal ?? 0,
    clientRate: r?.clientRate ?? 0,
  };
  return seesCosts ? { ...base, cost: r?.cost ?? 0, costBasis: SUPPLIER_TIERS[r?.costRank ?? 0], check: r?.check ?? 'OK' } : base;
}

export function rateRoutes(app: FastifyInstance, db: Db) {
  // ---------------------------------------------------------------- day types, holidays and shifts

  /** The program's labor day types, holidays and shifts. Everyone can read them. */
  app.get('/programs/:programId/day-rates', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const [p] = await db.select({ version: programs.version }).from(programs).where(eq(programs.id, programId));
    if (!p) throw notFound('Program not found');
    return { dayRates: await readDaySettings(db, programId), version: p.version, canEdit: can(who, 'catalog.manage') };
  });

  /** How many labor rows a set of day types and holidays would price differently, before it is saved. */
  app.post('/programs/:programId/day-rates/preview', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { dayRates } = dayRatesUpdateSchema.pick({ dayRates: true }).parse(req.body);
    const problem = dayRatesProblem(dayRates);
    if (problem) throw badRequest(problem);
    return repricedRows(db, programId, dayRates);
  });

  /** Saves the whole set. The program's version guards against two people saving over each other. */
  app.put('/programs/:programId/day-rates', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { dayRates, version } = dayRatesUpdateSchema.parse(req.body);
    const tidy = { ...dayRates, holidays: [...dayRates.holidays].sort((a, b) => a.date.localeCompare(b.date)) };
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const [after] = await tx
        .update(programs)
        .set({ version: sql`${programs.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(programs.id, programId), eq(programs.version, version), isNull(programs.deletedAt)))
        .returning();
      if (!after) throw stale('program');
      // The client signed off a charge for each labor row on a signed-off venue plan: a change that reprices one waits until that plan is reopened.
      const moved = await repricedRows(t, programId, tidy);
      if (moved.signedOff) {
        throw conflict(
          `This would reprice ${moved.signedOff} labor ${moved.signedOff === 1 ? 'row' : 'rows'} on venue plans the client has signed off. Reopen those plans first, or leave their days as they are.`,
        );
      }
      await saveDaySettings(t, programId, who.userId, tidy);
      // Day types replace the old per-row labor uplift: clear it, with each change in the audit trail.
      if (tidy.dayTypes.some((d) => !d.retired)) {
        const uplifted = await tx
          .select()
          .from(quantityRows)
          .where(and(eq(quantityRows.programId, programId), eq(quantityRows.discipline, 'labor'), isNull(quantityRows.deletedAt), sql`${quantityRows.uplift} <> 0`));
        for (const r of uplifted) {
          const [cleared] = await tx
            .update(quantityRows)
            .set({ uplift: '0', note: [r.note, `Uplift ${+(Number(r.uplift) * 100).toFixed(2)}% retired: day types now price this row.`].filter(Boolean).join(' ').slice(0, 500), version: sql`${quantityRows.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
            .where(eq(quantityRows.id, r.id))
            .returning();
          await audit(t, { programId, actorId: who.userId, entity: 'quantity_row', entityId: r.id, action: 'update', before: businessFields(r), after: businessFields(cleared!) });
        }
      }
      return { dayRates: await readDaySettings(t, programId), version: after.version, canEdit: true };
    });
  });

  // ---------------------------------------------------------------- catalog

  /** The resolved catalog. `?set=preview` shows Proposed client rates where they exist. */
  app.get('/programs/:programId/catalog', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const { set } = req.query as { set?: string };
    const { book, rows, dayPrices } = await resolveProgramRates(db, programId, set === 'preview' ? 'preview' : 'active');
    const seesCosts = can(who, 'costs.view');
    const active = new Map(rows.clientRates.filter((r) => r.lifecycle === 'Active').map((r) => [r.itemId, r]));
    const proposed = new Map(rows.clientRates.filter((r) => r.lifecycle === 'Proposed').map((r) => [r.itemId, r]));
    return rows.items
      // Cost-only components are internal: venue roles never see them.
      .filter((i) => seesCosts || i.side !== 'Cost')
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((i) => (seesCosts ? costView : clientView)(i, book.items.get(i.code), dayPrices.client, active.get(i.id), proposed.get(i.id)));
  });

  app.post('/programs/:programId/catalog', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const body = catalogItemCreateSchema.parse(req.body);
    await checkAssumptionPick(db, programId, body.fallbackMarginKey, 'fallbackMargin');
    const created = await db.transaction(async (tx) => {
      const [row] = await tx.insert(catalogItems).values({ ...body, programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'catalog_item', entityId: row!.id, action: 'create', after: businessFields(row!) });
      return row!;
    });
    reply.status(201);
    return { id: created.id, code: created.code, version: created.version };
  });

  app.patch('/programs/:programId/catalog/:itemId', async (req) => {
    const { programId, itemId } = req.params as { programId: string; itemId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { version, ...changes } = catalogItemUpdateSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const before = await liveItem(tx as Db, programId, itemId);
      await checkAssumptionPick(tx as Db, programId, changes.fallbackMarginKey, 'fallbackMargin', before.fallbackMarginKey);
      const recoded = changes.code !== undefined && changes.code !== before.code ? await recode(tx as Db, programId, before.code, changes.code, who.userId) : undefined;
      const [after] = await tx
        .update(catalogItems)
        .set({ ...changes, version: sql`${catalogItems.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(catalogItems.id, itemId), eq(catalogItems.version, version)))
        .returning();
      if (!after) throw stale('item');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'catalog_item', entityId: itemId, action: 'update', before: businessFields(before), after: { ...businessFields(after), ...(recoded ? { recoded } : {}) } });
      return { id: after.id, code: after.code, version: after.version, ...(recoded ? { recoded } : {}) };
    });
  });

  app.delete('/programs/:programId/catalog/:itemId', async (req) => {
    const { programId, itemId } = req.params as { programId: string; itemId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { reason, version } = deleteSchema.parse(req.body);
    await softDelete(db, who, { table: catalogItems, entity: 'catalog_item', programId, id: itemId, version, reason });
    return { ok: true };
  });

  // ----------------------------------------------------------- client rates

  /** Every version of an item's client rate, newest first. */
  app.get('/programs/:programId/catalog/:itemId/client-rates', async (req) => {
    const { programId, itemId } = req.params as { programId: string; itemId: string };
    const who = await principalFor(db, req, programId);
    const item = await liveItem(db, programId, itemId);
    if (item.side === 'Cost' && !can(who, 'costs.view')) throw notFound('Item not found');
    const [rows, days] = await Promise.all([
      db.select().from(clientRates).where(and(eq(clientRates.itemId, itemId), isNull(clientRates.deletedAt))).orderBy(desc(clientRates.versionNo)),
      readDayPrices(db, programId),
    ]);
    return rows.map((r) => ({ id: r.id, version: r.versionNo, lifecycle: r.lifecycle, agreement: r.agreement, rate: Number(r.rate), dayPrices: days.client.get(r.id) ?? {}, rental: r.rental ?? {}, changeId: r.changeId, createdAt: r.createdAt, createdBy: r.createdBy }));
  });

  /** Proposes new client rates. An open proposal for the same item is superseded by the new one. */
  app.post('/programs/:programId/client-rates/proposals', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'client_rates.manage');
    const { note, items } = clientRateProposalSchema.parse(req.body);
    const ids = items.map((i) => i.itemId);
    if (new Set(ids).size !== ids.length) throw badRequest('Each item can appear only once in a proposal');
    const result = await db.transaction(async (tx) => {
      const t = tx as Db;
      const catalog = await liveItems(t, programId, ids);
      const costOnly = catalog.filter((i) => i.side === 'Cost');
      if (costOnly.length) throw badRequest(`Cost-only items have no client rate: ${costOnly.map((i) => i.code).join(', ')}`);
      const code = new Map(catalog.map((i) => [i.id, i.code]));
      const next = await nextVersions(t, ids);
      // A proposal without day prices keeps the item's current ones.
      const current = await t
        .select({ id: clientRates.id, itemId: clientRates.itemId, rental: clientRates.rental })
        .from(clientRates)
        .where(and(inArray(clientRates.itemId, ids), eq(clientRates.lifecycle, 'Active'), isNull(clientRates.deletedAt)));
      const [stored, kinds] = await Promise.all([readDayPrices(t, programId), priceKinds(t, programId)]);
      const currentDays = new Map(current.map((c) => [c.itemId, stored.client.get(c.id) ?? {}]));
      const pricing = new Map(catalog.map((i) => [i.id, i.pricing]));
      const daysFor = (i: (typeof items)[number]) => i.dayPrices ?? currentDays.get(i.itemId) ?? {};
      // Prices the item's rate in use or its open proposal already holds can be carried as they are, even for a retired day type.
      const open = await t
        .select({ id: clientRates.id, itemId: clientRates.itemId })
        .from(clientRates)
        .where(and(inArray(clientRates.itemId, ids), eq(clientRates.lifecycle, 'Proposed'), isNull(clientRates.deletedAt)));
      const held = new Map<string, DayPrices[]>();
      for (const r of [...current, ...open]) held.set(r.itemId, [...(held.get(r.itemId) ?? []), stored.client.get(r.id) ?? {}]);
      for (const i of items) checkDayPrices(kinds, i.dayPrices, { labor: pricing.get(i.itemId) === 'Labor', item: code.get(i.itemId) ?? 'Item', current: held.get(i.itemId) });
      const currentRental = new Map(current.map((c) => [c.itemId, c.rental ?? {}]));
      const replaced = await t
        .update(clientRates)
        .set({ lifecycle: 'Superseded', version: sql`${clientRates.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(inArray(clientRates.itemId, ids), eq(clientRates.lifecycle, 'Proposed'), isNull(clientRates.deletedAt)))
        .returning();
      const change = await recordChange(t, who, programId, 'propose', note, items.length);
      const created = await t
        .insert(clientRates)
        .values(items.map((i) => ({ programId, itemId: i.itemId, versionNo: next(i.itemId), lifecycle: 'Proposed', agreement: i.agreement ?? 'Draft', rate: String(i.rate), rental: i.rental ?? currentRental.get(i.itemId) ?? {}, changeId: change.id, createdBy: who.userId, updatedBy: who.userId })))
        .returning();
      const proposedDays = new Map(items.map((i) => [i.itemId, daysFor(i)]));
      await insertDayPrices(t, programId, 'client', kinds, created.map((r) => ({ id: r.id, dayPrices: proposedDays.get(r.itemId) })));
      await audit(t, {
        programId, actorId: who.userId, entity: 'rate_change', entityId: change.id, action: 'create',
        before: { proposals: replaced.map((r) => ({ item: code.get(r.itemId), version: r.versionNo, rate: Number(r.rate) })) },
        after: { kind: 'propose', note, proposals: created.map((r) => ({ item: code.get(r.itemId), version: r.versionNo, rate: Number(r.rate), dayPrices: proposedDays.get(r.itemId) ?? {}, rental: r.rental })) },
      });
      return { changeId: change.id, proposed: created.length, replaced: replaced.length };
    });
    reply.status(201);
    return result;
  });

  /** Adopts proposals: each Proposed version becomes Active and the previous Active is superseded. */
  app.post('/programs/:programId/client-rates/adopt', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'client_rates.manage');
    const { note, itemIds } = clientRateAdoptSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const open = await t
        .select()
        .from(clientRates)
        .where(and(eq(clientRates.programId, programId), eq(clientRates.lifecycle, 'Proposed'), isNull(clientRates.deletedAt), itemIds ? inArray(clientRates.itemId, itemIds) : undefined));
      if (!open.length) throw conflict('There are no open proposals to adopt');
      if (itemIds && open.length !== new Set(itemIds).size) throw conflict('Some of these items have no open proposal. Reload and try again.');
      const items = open.map((r) => r.itemId);
      const code = new Map((await liveItems(t, programId, items)).map((i) => [i.id, i.code]));
      const change = await recordChange(t, who, programId, 'adopt', note, open.length);
      const superseded = await t
        .update(clientRates)
        .set({ lifecycle: 'Superseded', version: sql`${clientRates.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(inArray(clientRates.itemId, items), eq(clientRates.lifecycle, 'Active'), isNull(clientRates.deletedAt)))
        .returning();
      const adopted = await t
        .update(clientRates)
        .set({ lifecycle: 'Active', version: sql`${clientRates.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(inArray(clientRates.id, open.map((r) => r.id)))
        .returning();
      await audit(t, {
        programId, actorId: who.userId, entity: 'rate_change', entityId: change.id, action: 'create',
        before: { active: superseded.map((r) => ({ item: code.get(r.itemId), version: r.versionNo, rate: Number(r.rate), agreement: r.agreement })) },
        after: { kind: 'adopt', note, active: adopted.map((r) => ({ item: code.get(r.itemId), version: r.versionNo, rate: Number(r.rate), agreement: r.agreement })) },
      });
      return { changeId: change.id, adopted: adopted.length };
    });
  });

  /**
   * Marks Active client rates Submitted or Agreed as one versioned change (RCT-08):
   * each affected item gets a new Active version with the same rate and the new status.
   */
  app.post('/programs/:programId/client-rates/agreement', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'client_rates.manage');
    const { note, agreement, itemIds } = clientRateAgreementSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const t = tx as Db;
      const current = await t
        .select()
        .from(clientRates)
        .where(and(eq(clientRates.programId, programId), eq(clientRates.lifecycle, 'Active'), isNull(clientRates.deletedAt), itemIds ? inArray(clientRates.itemId, itemIds) : undefined));
      if (itemIds && current.length !== new Set(itemIds).size) throw conflict('Some of these items have no active client rate');
      const toChange = current.filter((r) => r.agreement !== agreement);
      if (!toChange.length) return { changeId: null, changed: 0, unchanged: current.length };
      const items = toChange.map((r) => r.itemId);
      const code = new Map((await liveItems(t, programId, items)).map((i) => [i.id, i.code]));
      const next = await nextVersions(t, items);
      const change = await recordChange(t, who, programId, 'agreement', note, toChange.length, { agreement });
      await t
        .update(clientRates)
        .set({ lifecycle: 'Superseded', version: sql`${clientRates.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(inArray(clientRates.id, toChange.map((r) => r.id)));
      const created = await t
        .insert(clientRates)
        .values(toChange.map((r) => ({ programId, itemId: r.itemId, versionNo: next(r.itemId), lifecycle: 'Active', agreement, rate: r.rate, rental: r.rental ?? {}, changeId: change.id, createdBy: who.userId, updatedBy: who.userId })))
        .returning();
      // The new version carries the same day prices as the one it replaces.
      const [stored, kinds] = await Promise.all([readDayPrices(t, programId), priceKinds(t, programId)]);
      const carried = new Map(toChange.map((r) => [r.itemId, stored.client.get(r.id)]));
      await insertDayPrices(t, programId, 'client', kinds, created.map((r) => ({ id: r.id, dayPrices: carried.get(r.itemId) })));
      await audit(t, {
        programId, actorId: who.userId, entity: 'rate_change', entityId: change.id, action: 'create',
        before: { active: toChange.map((r) => ({ item: code.get(r.itemId), version: r.versionNo, agreement: r.agreement })) },
        after: { kind: 'agreement', note, active: created.map((r) => ({ item: code.get(r.itemId), version: r.versionNo, agreement: r.agreement })) },
      });
      return { changeId: change.id, changed: created.length, unchanged: current.length - toChange.length };
    });
  });

  /** The history of rate changes, newest first. */
  app.get('/programs/:programId/rate-changes', async (req) => {
    const { programId } = req.params as { programId: string };
    await principalFor(db, req, programId);
    const rows = await db.select().from(rateChanges).where(eq(rateChanges.programId, programId)).orderBy(desc(rateChanges.createdAt)).limit(200);
    return rows.map((r) => ({ id: r.id, kind: r.kind, note: r.note, itemCount: r.itemCount, createdAt: r.createdAt, createdBy: r.createdBy }));
  });

  // ------------------------------------------------- suppliers and their rates

  app.get('/programs/:programId/suppliers', async (req) => {
    const { programId } = req.params as { programId: string };
    requireCap(await principalFor(db, req, programId), 'costs.view');
    const rows = await db.select().from(suppliers).where(and(eq(suppliers.programId, programId), isNull(suppliers.deletedAt))).orderBy(asc(suppliers.name));
    return rows.map((s) => ({ id: s.id, name: s.name, version: s.version }));
  });

  app.post('/programs/:programId/suppliers', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const body = supplierCreateSchema.parse(req.body);
    const row = await createAudited(db, who, programId, 'supplier', suppliers, body);
    reply.status(201);
    return { id: row.id, name: row.name, version: row.version };
  });

  app.get('/programs/:programId/supplier-rates', async (req) => {
    const { programId } = req.params as { programId: string };
    requireCap(await principalFor(db, req, programId), 'costs.view');
    const [rows, days] = await Promise.all([
      db
        .select({ r: supplierRates, supplier: suppliers.name, itemCode: catalogItems.code })
        .from(supplierRates)
        .innerJoin(suppliers, eq(suppliers.id, supplierRates.supplierId))
        .innerJoin(catalogItems, eq(catalogItems.id, supplierRates.itemId))
        .where(and(eq(supplierRates.programId, programId), isNull(supplierRates.deletedAt)))
        .orderBy(asc(catalogItems.code), asc(suppliers.name)),
      readDayPrices(db, programId),
    ]);
    return rows.map(({ r, supplier, itemCode }) => ({
      id: r.id, supplierId: r.supplierId, supplier, itemId: r.itemId, itemCode, status: r.status,
      rate: Number(r.rate), share: Number(r.share), dayPrices: days.supplier.get(r.id) ?? {}, rental: (r.rental ?? {}) as RentalTermsInput, reference: r.reference, version: r.version,
    }));
  });

  app.post('/programs/:programId/supplier-rates', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { dayPrices, ...body } = supplierRateCreateSchema.parse(req.body);
    const item = await liveItem(db, programId, body.itemId);
    await liveRow(db, suppliers, programId, body.supplierId, 'Supplier');
    const kinds = await priceKinds(db, programId);
    checkDayPrices(kinds, dayPrices, { labor: item.pricing === 'Labor', item: item.code });
    const row = await db.transaction(async (tx) => {
      const [made] = await tx.insert(supplierRates).values({ ...body, rate: String(body.rate), share: String(body.share), programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await insertDayPrices(tx as Db, programId, 'supplier', kinds, [{ id: made!.id, dayPrices }]);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'supplier_rate', entityId: made!.id, action: 'create', after: { ...businessFields(made!), dayPrices } });
      return made!;
    });
    reply.status(201);
    return { id: row.id, version: row.version };
  });

  app.patch('/programs/:programId/supplier-rates/:rateId', async (req) => {
    const { programId, rateId } = req.params as { programId: string; rateId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { version, rate, share, dayPrices, ...rest } = supplierRateUpdateSchema.parse(req.body);
    const changes = { ...rest, ...(rate !== undefined && { rate: String(rate) }), ...(share !== undefined && { share: String(share) }) };
    return db.transaction(async (tx) => {
      const before = await liveRow(tx as Db, supplierRates, programId, rateId, 'Supplier rate');
      const [stored, kinds] = await Promise.all([readDayPrices(tx as Db, programId), priceKinds(tx as Db, programId)]);
      const daysBefore = stored.supplier.get(rateId) ?? {};
      if (dayPrices !== undefined) {
        const itemId = (before as typeof supplierRates.$inferSelect).itemId;
        const item = (await laborItems(tx as Db, programId, [itemId])).get(itemId);
        checkDayPrices(kinds, dayPrices, { labor: !!item?.labor, item: item?.code ?? 'Item', current: daysBefore });
      }
      const [after] = await tx
        .update(supplierRates)
        .set({ ...changes, version: sql`${supplierRates.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(supplierRates.id, rateId), eq(supplierRates.version, version)))
        .returning();
      if (!after) throw stale('supplier rate');
      if (dayPrices !== undefined) await replaceDayPrices(tx as Db, programId, kinds, rateId, dayPrices);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'supplier_rate', entityId: rateId, action: 'update', before: { ...businessFields(before), dayPrices: daysBefore }, after: { ...businessFields(after), dayPrices: dayPrices ?? daysBefore } });
      return { id: after.id, version: after.version };
    });
  });

  app.delete('/programs/:programId/supplier-rates/:rateId', async (req) => {
    const { programId, rateId } = req.params as { programId: string; rateId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { reason, version } = deleteSchema.parse(req.body);
    await softDelete(db, who, { table: supplierRates, entity: 'supplier_rate', programId, id: rateId, version, reason });
    return { ok: true };
  });

  // ------------------------------------------------------- recipes and mixes

  app.get('/programs/:programId/recipes', async (req) => {
    const { programId } = req.params as { programId: string };
    requireCap(await principalFor(db, req, programId), 'costs.view');
    const { rows } = await resolveProgramRates(db, programId, 'active');
    const code = new Map(rows.items.map((i) => [i.id, i.code]));
    return rows.recipes.map((r) => ({
      id: r.id, clientItemId: r.clientItemId, clientItem: code.get(r.clientItemId), componentItemId: r.componentItemId,
      component: code.get(r.componentItemId), factor: Number(r.factor), version: r.version,
    }));
  });

  app.post('/programs/:programId/recipes', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const body = recipeCreateSchema.parse(req.body);
    if (body.clientItemId === body.componentItemId) throw badRequest('An item cannot be its own component');
    await liveItems(db, programId, [body.clientItemId, body.componentItemId]);
    const row = await createAudited(db, who, programId, 'recipe', recipes, { ...body, factor: String(body.factor) });
    reply.status(201);
    return { id: row.id, version: row.version };
  });

  app.delete('/programs/:programId/recipes/:recipeId', async (req) => {
    const { programId, recipeId } = req.params as { programId: string; recipeId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { reason, version } = deleteSchema.parse(req.body);
    await softDelete(db, who, { table: recipes, entity: 'recipe', programId, id: recipeId, version, reason });
    return { ok: true };
  });

  /** Mix profiles with blended client rates (and costs, for roles that see them). */
  app.get('/programs/:programId/mixes', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const { set } = req.query as { set?: string };
    const { book, rows } = await resolveProgramRates(db, programId, set === 'preview' ? 'preview' : 'active');
    const code = new Map(rows.items.map((i) => [i.id, i.code]));
    const seesCosts = can(who, 'costs.view');
    return rows.mixes
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((m) =>
        mixView(
          m,
          rows.mixComponents.filter((c) => c.mixId === m.id).map((c) => ({ itemId: c.itemId, code: code.get(c.itemId) ?? '', share: Number(c.share) })),
          book.mixes.get(m.code),
          seesCosts,
        ),
      );
  });

  app.post('/programs/:programId/mixes', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { components, ...body } = mixCreateSchema.parse(req.body);
    const created = await db.transaction(async (tx) => {
      const t = tx as Db;
      const items = await liveItems(t, programId, components.map((c) => c.itemId));
      if (items.some((i) => i.side === 'Cost')) throw badRequest('Mix components must be client items');
      const [mix] = await t.insert(mixProfiles).values({ ...body, programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await t.insert(mixComponents).values(components.map((c) => ({ mixId: mix!.id, itemId: c.itemId, share: String(c.share) })));
      await audit(t, { programId, actorId: who.userId, entity: 'mix_profile', entityId: mix!.id, action: 'create', after: { ...businessFields(mix!), components } });
      return mix!;
    });
    reply.status(201);
    return { id: created.id, code: created.code, version: created.version };
  });

  app.delete('/programs/:programId/mixes/:mixId', async (req) => {
    const { programId, mixId } = req.params as { programId: string; mixId: string };
    const who = await principalFor(db, req, programId);
    requireCap(who, 'catalog.manage');
    const { reason, version } = deleteSchema.parse(req.body);
    await softDelete(db, who, { table: mixProfiles, entity: 'mix_profile', programId, id: mixId, version, reason });
    return { ok: true };
  });
}

// ------------------------------------------------------------------ helpers

/**
 * Gives an item a new code. Quantity rows, team positions and variants refer to
 * the item by its code, so their live rows move with it; snapshots keep the old one.
 */
async function recode(db: Db, programId: string, from: string, to: string, userId: string) {
  const [item] = await db.select({ id: catalogItems.id }).from(catalogItems).where(and(eq(catalogItems.programId, programId), eq(catalogItems.code, to), isNull(catalogItems.deletedAt)));
  const [mix] = await db.select({ id: mixProfiles.id }).from(mixProfiles).where(and(eq(mixProfiles.programId, programId), eq(mixProfiles.code, to), isNull(mixProfiles.deletedAt)));
  if (item || mix) throw conflict(`The code ${to} is already used by ${item ? 'another item' : 'a mix'}`);
  const touched = { version: sql`version + 1`, updatedAt: new Date(), updatedBy: userId };
  const rows = await db
    .update(quantityRows)
    .set({ code: to, ...touched })
    .where(and(eq(quantityRows.programId, programId), eq(quantityRows.code, from), isNull(quantityRows.deletedAt)))
    .returning({ id: quantityRows.id });
  const positions = await db
    .update(teamPositions)
    .set({ roleCode: to, ...touched })
    .where(and(eq(teamPositions.programId, programId), eq(teamPositions.roleCode, from), isNull(teamPositions.deletedAt)))
    .returning({ id: teamPositions.id });
  const variants = await db
    .update(catalogItems)
    .set({ parentCode: to, ...touched })
    .where(and(eq(catalogItems.programId, programId), eq(catalogItems.parentCode, from), isNull(catalogItems.deletedAt)))
    .returning({ id: catalogItems.id });
  return { from, to, quantityRows: rows.length, teamPositions: positions.length, variants: variants.length };
}

async function liveItem(db: Db, programId: string, itemId: string) {
  const [row] = await db.select().from(catalogItems).where(and(eq(catalogItems.id, itemId), eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt)));
  if (!row) throw notFound('Item not found');
  return row;
}

/** Loads live items by id; fails if any is missing from this program. */
async function liveItems(db: Db, programId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  const rows = await db.select().from(catalogItems).where(and(inArray(catalogItems.id, unique), eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt)));
  if (rows.length !== unique.length) throw notFound('One or more items were not found');
  return rows;
}

// The tables below share program_id, version and soft-delete columns.
type ProgramTable = typeof suppliers | typeof supplierRates | typeof recipes | typeof mixProfiles | typeof catalogItems;

async function liveRow(db: Db, table: ProgramTable, programId: string, id: string, label: string) {
  const t = table as typeof suppliers;
  const [row] = await db.select().from(t).where(and(eq(t.id, id), eq(t.programId, programId), isNull(t.deletedAt)));
  if (!row) throw notFound(`${label} not found`);
  return row as Record<string, unknown>;
}

async function createAudited(db: Db, who: Principal, programId: string, entity: string, table: ProgramTable, values: Record<string, unknown>) {
  return db.transaction(async (tx) => {
    const [row] = (await tx
      .insert(table as typeof suppliers)
      .values({ ...(values as any), programId, createdBy: who.userId, updatedBy: who.userId })
      .returning()) as Record<string, any>[];
    await audit(tx as Db, { programId, actorId: who.userId, entity, entityId: row!.id, action: 'create', after: businessFields(row!) });
    return row!;
  });
}

async function softDelete(db: Db, who: Principal, o: { table: ProgramTable; entity: string; programId: string; id: string; version: number; reason: string }) {
  const t = o.table as typeof suppliers;
  await db.transaction(async (tx) => {
    const before = await liveRow(tx as Db, o.table, o.programId, o.id, 'Record');
    const [after] = await tx
      .update(t)
      .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: o.reason, version: sql`${t.version} + 1` })
      .where(and(eq(t.id, o.id), eq(t.version, o.version)))
      .returning();
    if (!after) throw stale('record');
    await audit(tx as Db, { programId: o.programId, actorId: who.userId, entity: o.entity, entityId: o.id, action: 'delete', before: businessFields(before), after: { reason: o.reason } });
  });
}

async function recordChange(db: Db, who: Principal, programId: string, kind: string, note: string, itemCount: number, detail: Record<string, unknown> = {}) {
  const [row] = await db.insert(rateChanges).values({ programId, kind, note, itemCount, detail, createdBy: who.userId }).returning();
  return row!;
}

/** Next client-rate version number per item (counting every version ever written). */
async function nextVersions(db: Db, itemIds: string[]) {
  const rows = await db
    .select({ itemId: clientRates.itemId, top: max(clientRates.versionNo) })
    .from(clientRates)
    .where(inArray(clientRates.itemId, itemIds))
    .groupBy(clientRates.itemId);
  const top = new Map(rows.map((r) => [r.itemId, r.top ?? 0]));
  return (itemId: string) => (top.get(itemId) ?? 0) + 1;
}

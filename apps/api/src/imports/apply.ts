// Reads the program's current rates for planning, and writes a planned
// rate-card import as one recorded change.

import { and, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { catalogItems, clientRates, rateChanges, supplierRates, suppliers } from '../db/schema.js';
import { readRateData } from '../rates/book.js';
import { insertDayPrices, priceKinds, priceRefs } from '../rates/day-rates.js';
import type { CurrentRates, RateCardPlan } from './rate-card.js';
import { listKey, type RentalTermsInput } from '@rolling-forecast/domain';
import { liveAssumptionKeys } from '../assumptions.js';
import { audit, businessFields } from '../audit.js';
import { addListValues, readLists } from '../lists.js';

export async function currentRates(db: Db, programId: string): Promise<CurrentRates> {
  const { data, rows, dayPrices } = await readRateData(db, programId);
  const supplierRateMap: CurrentRates['supplierRates'] = new Map();
  const codeOf = new Map(rows.items.map((i) => [i.id, i.code]));
  const nameOf = new Map(rows.suppliers.map((s) => [s.id, s.name]));
  for (const r of rows.supplierRates) {
    if (r.status === 'Expired') continue;
    const key = `${nameOf.get(r.supplierId)}|${codeOf.get(r.itemId)}`;
    const list = supplierRateMap.get(key) ?? [];
    list.push({ id: r.id, rate: Number(r.rate), status: r.status, share: Number(r.share), dayPrices: dayPrices.supplier.get(r.id) ?? {}, rental: (r.rental ?? {}) as RentalTermsInput });
    supplierRateMap.set(key, list);
  }
  return {
    items: new Map(data.catalog.map((i) => [i.code, { side: i.side, pricing: i.pricing }])),
    activeClient: new Map(data.clientRates.filter((r) => r.lifecycle === 'Active').map((r) => [r.itemCode, r.rate])),
    proposedClient: new Map(data.clientRates.filter((r) => r.lifecycle === 'Proposed').map((r) => [r.itemCode, r.rate])),
    supplierRates: supplierRateMap,
    suppliers: new Set(rows.suppliers.map((s) => s.name)),
    activeClientDays: new Map(data.clientRates.filter((r) => r.lifecycle === 'Active').map((r) => [r.itemCode, r.dayPrices ?? {}])),
    proposedClientDays: new Map(data.clientRates.filter((r) => r.lifecycle === 'Proposed').map((r) => [r.itemCode, r.dayPrices ?? {}])),
    activeClientRental: new Map(data.clientRates.filter((r) => r.lifecycle === 'Active').map((r) => [r.itemCode, (r.rental ?? {}) as RentalTermsInput])),
    proposedClientRental: new Map(data.clientRates.filter((r) => r.lifecycle === 'Proposed').map((r) => [r.itemCode, (r.rental ?? {}) as RentalTermsInput])),
    dayTypeCodes: new Set((await priceRefs(db, programId)).map((d) => d.code)),
    units: new Set((await readLists(db, programId, 'unit')).map((r) => listKey(r.value))),
    disciplines: new Set((await readLists(db, programId, 'discipline')).map((r) => listKey(r.value))),
    marginKeys: await liveAssumptionKeys(db, programId, 'Margin'),
  };
}

/** Writes the plan. Run inside a transaction. */
export async function applyPlan(
  tx: Db,
  o: { programId: string; actorId: string; plan: RateCardPlan; agreement: string; note: string; fileName: string },
) {
  const { programId, actorId, plan } = o;
  const by = { createdBy: actorId, updatedBy: actorId };
  const [change] = await tx
    .insert(rateChanges)
    .values({ programId, kind: 'import', note: o.note || `Imported ${o.fileName}`, itemCount: plan.clientRates.length + plan.supplierRates.length, detail: { fileName: o.fileName, summary: plan.summary }, createdBy: actorId })
    .returning();

  // New units and disciplines join the program's lists, so every item's value is one the list has.
  for (const list of ['unit', 'discipline'] as const) {
    const values = plan.newListValues?.[list] ?? [];
    if (!values.length) continue;
    const { added } = await addListValues(tx, programId, list, values, actorId);
    for (const row of added) await audit(tx, { programId, actorId, entity: 'reference_item', entityId: row.id, action: 'create', after: { ...businessFields(row), from: `Import of ${o.fileName}` } });
  }

  if (plan.newItems.length) {
    for (let i = 0; i < plan.newItems.length; i += 500) {
      await tx.insert(catalogItems).values(plan.newItems.slice(i, i + 500).map((n) => ({ ...n, programId, minHireDays: 0, ...by })));
    }
  }
  const codes = [...new Set([...plan.clientRates.map((r) => r.code), ...plan.supplierRates.map((r) => r.code)])];
  const items = codes.length
    ? await tx.select({ id: catalogItems.id, code: catalogItems.code }).from(catalogItems).where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt), inArray(catalogItems.code, codes)))
    : [];
  const idOf = new Map(items.map((i) => [i.code, i.id]));

  if (plan.clientRates.length) {
    const ids = plan.clientRates.map((r) => idOf.get(r.code)!);
    const tops = await tx.select({ itemId: clientRates.itemId, top: max(clientRates.versionNo) }).from(clientRates).where(inArray(clientRates.itemId, ids)).groupBy(clientRates.itemId);
    const top = new Map(tops.map((t) => [t.itemId, t.top ?? 0]));
    const proposedIds = plan.clientRates.filter((r) => r.mode === 'proposed').map((r) => idOf.get(r.code)!);
    if (proposedIds.length) {
      // An import's proposal replaces any open proposal for the same item.
      await tx
        .update(clientRates)
        .set({ lifecycle: 'Superseded', version: sql`${clientRates.version} + 1`, updatedAt: new Date(), updatedBy: actorId })
        .where(and(inArray(clientRates.itemId, proposedIds), eq(clientRates.lifecycle, 'Proposed'), isNull(clientRates.deletedAt)));
    }
    const values = plan.clientRates.map((r) => {
      const itemId = idOf.get(r.code)!;
      return {
        programId, itemId, versionNo: (top.get(itemId) ?? 0) + 1,
        lifecycle: r.mode === 'active' ? 'Active' : 'Proposed',
        agreement: r.mode === 'active' ? o.agreement : 'Draft',
        rate: String(r.rate), rental: r.rental ?? {}, changeId: change!.id, ...by,
      };
    });
    const kinds = await priceKinds(tx, programId);
    for (let i = 0; i < values.length; i += 500) {
      const made = await tx.insert(clientRates).values(values.slice(i, i + 500)).returning({ id: clientRates.id });
      await insertDayPrices(tx, programId, 'client', kinds, made.map((m, j) => ({ id: m.id, dayPrices: plan.clientRates[i + j]!.dayPrices })));
    }
  }

  if (plan.supplierRates.length) {
    const names = [...new Set(plan.supplierRates.map((r) => r.supplier))];
    for (const name of plan.newSuppliers) await tx.insert(suppliers).values({ programId, name, ...by });
    const sups = await tx.select().from(suppliers).where(and(eq(suppliers.programId, programId), isNull(suppliers.deletedAt), inArray(suppliers.name, names)));
    const supplierId = new Map(sups.map((s) => [s.name, s.id]));
    const expire = plan.supplierRates.flatMap((r) => r.replaces);
    if (expire.length) {
      await tx
        .update(supplierRates)
        .set({ status: 'Expired', version: sql`${supplierRates.version} + 1`, updatedAt: new Date(), updatedBy: actorId })
        .where(inArray(supplierRates.id, expire));
    }
    const made = await tx
      .insert(supplierRates)
      .values(plan.supplierRates.map((r) => ({ programId, supplierId: supplierId.get(r.supplier)!, itemId: idOf.get(r.code)!, status: r.status, rate: String(r.rate), share: String(r.share), rental: r.rental ?? {}, ...by })))
      .returning({ id: supplierRates.id });
    await insertDayPrices(tx, programId, 'supplier', await priceKinds(tx, programId), made.map((m, j) => ({ id: m.id, dayPrices: plan.supplierRates[j]!.dayPrices })));
  }
  return change!;
}

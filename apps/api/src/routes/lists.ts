// Program lists (PRG-03): workstreams, revenue and expense categories, units,
// phases, disciplines and clusters. Values can be added one or many at a
// time, renamed, reordered, retired and restored. A value is deleted only
// when nothing uses it.

import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can, deleteSchema, LIST_LABELS, listKey, REFERENCE_LISTS, referenceBulkSchema, referenceCreateSchema, referenceOrderSchema, referenceUpdateSchema, type ReferenceList } from '@rolling-forecast/domain';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { referenceItems } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { addListValues, describeUse, listName, listUsage, readLists, renameEverywhere, type ListRow, type Usage } from '../lists.js';

const isList = (v: unknown): v is ReferenceList => (REFERENCE_LISTS as readonly string[]).includes(v as string);

const serialize = (r: ListRow, usage?: Usage | null) => ({
  id: r.id,
  list: r.list,
  value: r.value,
  sortOrder: r.sortOrder,
  retired: !!r.retiredAt,
  version: r.version,
  ...(usage === undefined ? {} : { uses: usage?.total ?? 0, usedBy: describeUse(usage ?? undefined) }),
});

const STALE = 'This value was changed or removed by someone else. Reload and try again.';

export function listRoutes(app: FastifyInstance, db: Db) {
  /** Every value in list order. `usage=1` adds what uses each one, for the setup screen. */
  app.get('/programs/:programId/reference', async (req) => {
    const { programId } = req.params as { programId: string };
    await principalFor(db, req, programId);
    const { list, usage } = req.query as { list?: string; usage?: string };
    if (list !== undefined && !isList(list)) throw new HttpError(400, `There is no list called "${list}"`);
    const rows = await readLists(db, programId, list);
    if (!usage) return rows.map((r) => serialize(r));
    const used = await listUsage(db, programId, list ? [list] : REFERENCE_LISTS);
    return rows.map((r) => serialize(r, used.get(r.list as ReferenceList)?.get(listKey(r.value)) ?? null));
  });

  app.post('/programs/:programId/reference', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'reference.manage')) throw forbidden();
    const body = referenceCreateSchema.parse(req.body);
    const created = await db.transaction(async (tx) => {
      const { added, skipped } = await addListValues(tx as Db, programId, body.list, [body.value], who.userId);
      if (skipped.length) {
        throw conflict(skipped[0]!.retired ? `"${body.value}" is in ${listName(body.list)} but retired. Restore it instead.` : `"${body.value}" is already in ${listName(body.list)}.`);
      }
      let row = added[0]!;
      if (body.sortOrder !== undefined) [row] = (await tx.update(referenceItems).set({ sortOrder: body.sortOrder }).where(eq(referenceItems.id, row.id)).returning()) as [ListRow];
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'reference_item', entityId: row.id, action: 'create', after: businessFields(row) });
      return row;
    });
    reply.status(201);
    return serialize(created);
  });

  /** Adds several values in one step. Names already in the list are skipped and reported. */
  app.post('/programs/:programId/reference/bulk', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'reference.manage')) throw forbidden();
    const body = referenceBulkSchema.parse(req.body);
    const result = await db.transaction(async (tx) => {
      const r = await addListValues(tx as Db, programId, body.list, body.values, who.userId);
      for (const row of r.added) await audit(tx as Db, { programId, actorId: who.userId, entity: 'reference_item', entityId: row.id, action: 'create', after: businessFields(row) });
      return r;
    });
    reply.status(201);
    return { added: result.added.map((r) => serialize(r)), skipped: result.skipped.map((s) => s.value) };
  });

  /** Sets a list's order: every live value of the list, in the order wanted. */
  app.put('/programs/:programId/reference/order', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'reference.manage')) throw forbidden();
    const body = referenceOrderSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const rows = await readLists(tx as Db, programId, body.list);
      const known = new Set(rows.map((r) => r.id));
      if (body.ids.length !== rows.length || new Set(body.ids).size !== rows.length || body.ids.some((id) => !known.has(id))) {
        throw conflict(`${LIST_LABELS[body.list].name} changed since you opened it. Reload and try again.`);
      }
      const before = rows.map((r) => r.value);
      for (const [i, id] of body.ids.entries()) await tx.update(referenceItems).set({ sortOrder: i }).where(eq(referenceItems.id, id));
      const valueOf = new Map(rows.map((r) => [r.id, r.value]));
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'reference_list', entityId: body.list, action: 'update', before: { order: before }, after: { order: body.ids.map((id) => valueOf.get(id)) } });
    });
    return (await readLists(db, programId, body.list)).map((r) => serialize(r));
  });

  /** Rename, retire or restore. A rename reaches every record that holds the old name. */
  app.patch('/programs/:programId/reference/:itemId', async (req) => {
    const { programId, itemId } = req.params as { programId: string; itemId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'reference.manage')) throw forbidden();
    const body = referenceUpdateSchema.parse(req.body);
    const after = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(referenceItems).where(and(eq(referenceItems.id, itemId), eq(referenceItems.programId, programId), isNull(referenceItems.deletedAt)));
      if (!before || !isList(before.list)) throw notFound('That value is not in the list any more.');
      if (before.version !== body.version) throw conflict(STALE);
      const list = before.list;
      const renamed = body.value !== undefined && body.value !== before.value;
      if (renamed && listKey(body.value!) !== listKey(before.value)) {
        const clash = (await readLists(tx as Db, programId, list)).find((r) => r.id !== itemId && listKey(r.value) === listKey(body.value!));
        if (clash) throw conflict(`"${clash.value}" is already in ${listName(list)}${clash.retiredAt ? ', retired' : ''}.`);
      }
      const [row] = await tx
        .update(referenceItems)
        .set({
          ...(renamed ? { value: body.value! } : {}),
          ...(body.retired === undefined ? {} : { retiredAt: body.retired ? (before.retiredAt ?? new Date()) : null }),
          version: sql`${referenceItems.version} + 1`,
          updatedAt: new Date(),
          updatedBy: who.userId,
        })
        .where(and(eq(referenceItems.id, itemId), eq(referenceItems.version, body.version)))
        .returning();
      if (!row) throw conflict(STALE);
      if (renamed) await renameEverywhere(tx as Db, programId, list, before.value, body.value!);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'reference_item', entityId: itemId, action: 'update', before: businessFields(before), after: businessFields(row) });
      return row;
    });
    return serialize(after);
  });

  /** Deletes a value nothing uses. One in use is refused: retire it instead. */
  app.delete('/programs/:programId/reference/:itemId', async (req) => {
    const { programId, itemId } = req.params as { programId: string; itemId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'reference.manage')) throw forbidden();
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(referenceItems).where(and(eq(referenceItems.id, itemId), eq(referenceItems.programId, programId), isNull(referenceItems.deletedAt)));
      if (!before || before.version !== version || !isList(before.list)) throw conflict(STALE);
      const used = (await listUsage(tx as Db, programId, [before.list])).get(before.list)?.get(listKey(before.value));
      if (used?.total) throw conflict(`"${before.value}" is used by ${describeUse(used)}, so it can't be deleted. Retire it instead: it leaves the pickers and stays on the records that have it.`);
      const [after] = await tx
        .update(referenceItems)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${referenceItems.version} + 1` })
        .where(and(eq(referenceItems.id, itemId), eq(referenceItems.version, version), isNull(referenceItems.deletedAt)))
        .returning();
      if (!after) throw conflict(STALE);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'reference_item', entityId: itemId, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });
}

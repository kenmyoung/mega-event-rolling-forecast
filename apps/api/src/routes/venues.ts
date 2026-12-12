import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can, canEditVenueDetails, deleteSchema, isVenueScoped, referenceCreateSchema, venueCreateSchema, venueDetailsSchema, venueUpdateSchema, venueWindowsSchema, type VenueWindow } from '@rolling-forecast/domain';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { forecastLines, programMembers, referenceItems, venues } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { venueScope } from './lines.js';

type VenueRow = typeof venues.$inferSelect;

export const serializeVenue = (v: VenueRow) => ({
  id: v.id,
  code: v.code,
  name: v.name,
  cluster: v.cluster,
  ownerId: v.ownerId,
  installManagerId: v.installManagerId,
  addressLine1: v.addressLine1,
  addressLine2: v.addressLine2,
  city: v.city,
  region: v.region,
  postalCode: v.postalCode,
  country: v.country,
  contactName: v.contactName,
  contactPhone: v.contactPhone,
  contactEmail: v.contactEmail,
  windows: v.windows as VenueWindow[],
  windowsUpdatedAt: v.windowsUpdatedAt,
  isShared: v.isShared,
  planStatus: v.planStatus,
  planVersion: v.planVersion,
  planStatusAt: v.planStatusAt,
  version: v.version,
});

/** People named on a venue must be members of its program. */
async function requireMembers(db: Db, programId: string, ids: (string | null | undefined)[]) {
  for (const id of ids) {
    if (!id) continue;
    const [m] = await db.select({ userId: programMembers.userId }).from(programMembers).where(and(eq(programMembers.programId, programId), eq(programMembers.userId, id))).limit(1);
    if (!m) throw new HttpError(400, 'Pick someone on the program team.');
  }
}

export function venueRoutes(app: FastifyInstance, db: Db) {
  // Venue roles see only the venues they are assigned to (NFR-02).
  app.get('/programs/:programId/venues', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    const base = and(eq(venues.programId, programId), isNull(venues.deletedAt));
    const where = isVenueScoped(who)
      ? and(base, or(eq(venues.ownerId, who.userId), eq(venues.installManagerId, who.userId)))
      : base;
    const rows = await db.select().from(venues).where(where).orderBy(asc(venues.code));
    return rows.map(serializeVenue);
  });

  app.post('/programs/:programId/venues', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'venues.manage')) throw forbidden();
    const body = venueCreateSchema.parse(req.body);
    await requireMembers(db, programId, [body.ownerId]);
    const created = await db.transaction(async (tx) => {
      const [v] = await tx.insert(venues).values({ ...body, programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: v!.id, action: 'create', after: businessFields(v!) });
      return v!;
    });
    reply.status(201);
    return serializeVenue(created);
  });

  app.patch('/programs/:programId/venues/:venueId', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'venues.manage')) throw forbidden();
    const { version, ...changes } = venueUpdateSchema.parse(req.body);
    await requireMembers(db, programId, [changes.ownerId]);
    const updated = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
      if (!before) throw notFound('Venue not found');
      const [after] = await tx
        .update(venues)
        .set({ ...changes, version: sql`${venues.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(venues.id, venueId), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict('This venue was changed by someone else. Reload and try again.');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: venueId, action: 'update', before: businessFields(before), after: businessFields(after) });
      return after;
    });
    return serializeVenue(updated);
  });

  // The venue's own details and windows, kept on its Venue plan page by the
  // Venue Owner (or anyone who manages venues).
  async function ownedVenue(programId: string, venueId: string, req: Parameters<typeof principalFor>[1]) {
    const who = await principalFor(db, req, programId);
    const [venue] = await db.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
    const scope = await venueScope(db, who, programId);
    if (!venue || (scope && !scope.has(venue.id))) throw notFound('Venue not found');
    if (!canEditVenueDetails(who, venue)) throw forbidden();
    return { who, venue };
  }

  async function saveVenue(programId: string, before: VenueRow, actorId: string, set: Partial<typeof venues.$inferInsert>, version: number) {
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(venues)
        .set({ ...set, version: sql`${venues.version} + 1`, updatedAt: new Date(), updatedBy: actorId })
        .where(and(eq(venues.id, before.id), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict('This venue was changed by someone else. Reload and try again.');
      await audit(tx as Db, { programId, actorId, entity: 'venue', entityId: before.id, action: 'update', before: businessFields(before), after: businessFields(after) });
      return after;
    });
  }

  app.put('/programs/:programId/venues/:venueId/details', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const { who, venue } = await ownedVenue(programId, venueId, req);
    const { version, ...details } = venueDetailsSchema.parse(req.body);
    await requireMembers(db, programId, [details.installManagerId]);
    return serializeVenue(await saveVenue(programId, venue, who.userId, details, version));
  });

  app.put('/programs/:programId/venues/:venueId/windows', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const { who, venue } = await ownedVenue(programId, venueId, req);
    const { version, windows } = venueWindowsSchema.parse(req.body);
    const list: VenueWindow[] = windows.map((w) => ({ id: w.id ?? randomUUID(), label: w.label, start: w.start, end: w.end }));
    return serializeVenue(await saveVenue(programId, venue, who.userId, { windows: list, windowsUpdatedAt: new Date() }, version));
  });

  // Soft delete with a reason; nothing commercial is ever hard-deleted (NFR-04).
  app.delete('/programs/:programId/venues/:venueId', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'venues.manage')) throw forbidden();
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
      if (!before) throw notFound('Venue not found');
      const [inUse] = await tx.select({ n: sql<number>`count(*)::int` }).from(forecastLines).where(and(eq(forecastLines.venueId, venueId), isNull(forecastLines.deletedAt)));
      if (inUse && inUse.n > 0) throw conflict(`This venue has ${inUse.n} forecast ${inUse.n === 1 ? 'line' : 'lines'}. Move or delete them first.`);
      const [after] = await tx
        .update(venues)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${venues.version} + 1` })
        .where(and(eq(venues.id, venueId), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict('This venue was changed by someone else. Reload and try again.');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: venueId, action: 'delete', before: businessFields(before), after: { reason } });
    });
    return { ok: true };
  });

  // Reference lists: workstreams, categories, subcategories, units, labor phases (PRG-03).
  app.get('/programs/:programId/reference', async (req) => {
    const { programId } = req.params as { programId: string };
    await principalFor(db, req, programId);
    const { list } = req.query as { list?: string };
    const where = and(eq(referenceItems.programId, programId), isNull(referenceItems.deletedAt), list ? eq(referenceItems.list, list) : undefined);
    const rows = await db.select().from(referenceItems).where(where).orderBy(asc(referenceItems.list), asc(referenceItems.sortOrder), asc(referenceItems.value));
    return rows.map((r) => ({ id: r.id, list: r.list, value: r.value, sortOrder: r.sortOrder, version: r.version }));
  });

  app.post('/programs/:programId/reference', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'reference.manage')) throw forbidden();
    const body = referenceCreateSchema.parse(req.body);
    const created = await db.transaction(async (tx) => {
      const [r] = await tx.insert(referenceItems).values({ ...body, programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'reference_item', entityId: r!.id, action: 'create', after: businessFields(r!) });
      return r!;
    });
    reply.status(201);
    return { id: created.id, list: created.list, value: created.value, sortOrder: created.sortOrder, version: created.version };
  });

  app.delete('/programs/:programId/reference/:itemId', async (req) => {
    const { programId, itemId } = req.params as { programId: string; itemId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'reference.manage')) throw forbidden();
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [after] = await tx
        .update(referenceItems)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${referenceItems.version} + 1` })
        .where(and(eq(referenceItems.id, itemId), eq(referenceItems.programId, programId), eq(referenceItems.version, version), isNull(referenceItems.deletedAt)))
        .returning();
      if (!after) throw conflict('This item was changed or removed by someone else. Reload and try again.');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'reference_item', entityId: itemId, action: 'delete', after: { reason } });
    });
    return { ok: true };
  });
}

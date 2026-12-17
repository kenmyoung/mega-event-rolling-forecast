import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import {
  assumedDaily, can, canEditVenueDetails, deleteSchema, isVenueScoped, parsePastedVenues, timelineWindows, venueCreateSchema, venueDetailsSchema, venueKey, venuePasteSchema,
  venueRetireSchema, venueUpdateSchema, venueWindowsSchema, type Daily,
} from '@rolling-forecast/domain';
import { dayTypeResolver } from '@rolling-forecast/engine';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { forecastLines, programMembers, quantityRows, referenceItems, venueWindows, venues } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { checkListPick } from '../rates/catalog.js';
import { readDayRates } from '../rates/day-rates.js';
import { readWindows, windowRowCounts } from '../venue-windows.js';
import { removeAssignmentsAt } from '../rates/assignments.js';
import { venueScope } from './lines.js';

type VenueRow = typeof venues.$inferSelect;
type WindowRow = typeof venueWindows.$inferSelect;
type WindowInput = z.infer<typeof venueWindowsSchema>['windows'][number];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const badRequest = (msg: string) => new HttpError(400, msg);
const STALE = 'This venue was changed by someone else. Reload and try again.';

/** Venues as the screens read them: each with its cluster's name, its windows and how many forecast lines it has. */
export async function serializeVenues(db: Db, programId: string, rows: VenueRow[]) {
  if (!rows.length) return [];
  const only = rows.length === 1 ? rows[0]!.id : undefined;
  const [windows, onWindow, clusters, lineCounts] = await Promise.all([
    readWindows(db, programId, only),
    windowRowCounts(db, programId, only),
    db.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'cluster'))),
    db
      .select({ venueId: forecastLines.venueId, n: sql<number>`count(*)::int` })
      .from(forecastLines)
      .where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt), only ? eq(forecastLines.venueId, only) : undefined))
      .groupBy(forecastLines.venueId),
  ]);
  const clusterName = new Map(clusters.map((c) => [c.id, c.value]));
  const lines = new Map(lineCounts.map((l) => [l.venueId, l.n]));
  return rows.map((v) => ({
    id: v.id,
    code: v.code,
    name: v.name,
    clusterId: v.clusterId,
    cluster: v.clusterId ? (clusterName.get(v.clusterId) ?? '') : '',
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
    /** Each window with how many labor rows are placed on it. */
    windows: (windows.get(v.id) ?? []).map((w) => ({ ...w, rows: onWindow.get(w.id) ?? 0 })),
    windowsUpdatedAt: v.windowsUpdatedAt,
    isShared: v.isShared,
    retired: !!v.retiredAt,
    /** Forecast lines at the venue. A venue with lines is retired, not removed. */
    lines: lines.get(v.id) ?? 0,
    planStatus: v.planStatus,
    planVersion: v.planVersion,
    planStatusAt: v.planStatusAt,
    version: v.version,
  }));
}
export const serializeVenue = async (db: Db, v: VenueRow) => (await serializeVenues(db, v.programId, [v]))[0]!;

/** People named on a venue must be members of its program. */
async function requireMembers(db: Db, programId: string, ids: (string | null | undefined)[]) {
  for (const id of ids) {
    if (!id) continue;
    const [m] = await db.select({ userId: programMembers.userId }).from(programMembers).where(and(eq(programMembers.programId, programId), eq(programMembers.userId, id))).limit(1);
    if (!m) throw new HttpError(400, 'Pick someone on the program team.');
  }
}

const liveVenues = (db: Db, programId: string) => db.select().from(venues).where(and(eq(venues.programId, programId), isNull(venues.deletedAt)));

/** A venue's code and its name are each its own within the program, ignoring capitals and spaces at the ends. */
async function checkVenueFree(db: Db, programId: string, v: { code?: string; name?: string }, selfId?: string) {
  const others = (await liveVenues(db, programId)).filter((o) => o.id !== selfId);
  if (v.code !== undefined && others.some((o) => venueKey(o.code) === venueKey(v.code!))) throw conflict(`Another venue already has the code ${v.code}.`);
  if (v.name !== undefined && others.some((o) => venueKey(o.name) === venueKey(v.name!))) throw conflict(`Another venue is already called ${v.name}.`);
}

/** A program has one program-wide venue at most. */
async function checkOneProgramWide(db: Db, programId: string, selfId?: string) {
  const [other] = await db
    .select({ code: venues.code, name: venues.name })
    .from(venues)
    .where(and(eq(venues.programId, programId), eq(venues.isShared, true), isNull(venues.deletedAt), selfId ? ne(venues.id, selfId) : undefined));
  if (other) throw conflict(`This program already has a program-wide venue (${other.code}, ${other.name}). A program has one.`);
}

/** The people a program cannot lose from its team: those named as Venue Owner or Install Manager, with their venues. */
export async function venuesNaming(db: Db, programId: string, userId: string) {
  return db
    .select({ code: venues.code, name: venues.name })
    .from(venues)
    .where(and(eq(venues.programId, programId), isNull(venues.deletedAt), or(eq(venues.ownerId, userId), eq(venues.installManagerId, userId))))
    .orderBy(asc(venues.code));
}

// ---------------------------------------------------------------- windows

/** Checks a venue's windows as sent against the ones it has, and the rows placed on them. */
async function checkWindows(db: Db, programId: string, venue: VenueRow, incoming: WindowInput[]) {
  const [existing, onWindow] = await Promise.all([
    db.select().from(venueWindows).where(and(eq(venueWindows.venueId, venue.id), isNull(venueWindows.deletedAt))),
    windowRowCounts(db, programId, venue.id),
  ]);
  const byId = new Map(existing.map((w) => [w.id, w]));
  for (const w of incoming) if (w.id && !byId.has(w.id)) throw conflict(`The ${w.label} window was removed by someone else. Reload and try again.`);
  const kept = new Set(incoming.map((w) => w.id).filter(Boolean));
  const removed = existing.filter((w) => !kept.has(w.id));
  for (const w of removed) {
    const n = onWindow.get(w.id) ?? 0;
    if (n) throw conflict(`${plural(n, 'labor row is', 'labor rows are')} on the ${w.label} window. Move ${n === 1 ? 'it' : 'them'} to another window before removing this one.`);
  }
  for (const w of incoming) {
    const before = w.id ? byId.get(w.id) : undefined;
    await checkListPick(db, programId, 'phase', w.phaseId, before?.phaseId);
    const n = before ? (onWindow.get(before.id) ?? 0) : 0;
    // A row takes its phase from its window, so the phase holds while rows are on it.
    if (before?.phaseId && before.phaseId !== w.phaseId && n) {
      throw conflict(`${plural(n, 'labor row is', 'labor rows are')} on the ${before.label} window, so its phase stays as it is. Move ${n === 1 ? 'it' : 'them'} to another window first.`);
    }
  }
  return { existing, byId, removed, onWindow };
}

/**
 * Labor rows a new set of windows would price differently. A row with no days
 * entered starts on its window's first day, and with day types the days decide
 * its price, so moving a window's start can move a row between day types.
 * Rows of a line the client has approved are counted apart.
 */
async function windowsEffect(db: Db, programId: string, venue: VenueRow, incoming: WindowInput[]): Promise<{ rows: number; signedOff: number }> {
  const [current, dayRates, rows] = await Promise.all([
    readWindows(db, programId, venue.id),
    readDayRates(db, programId),
    db
      .select({ row: quantityRows, tier: forecastLines.tier, revision: forecastLines.revision })
      .from(quantityRows)
      .innerJoin(forecastLines, eq(forecastLines.id, quantityRows.lineId))
      .where(
        and(
          eq(quantityRows.programId, programId), isNull(quantityRows.deletedAt), isNull(forecastLines.deletedAt), eq(forecastLines.venueId, venue.id),
          // The copies kept while a line is revised are not rows of their own.
          sql`${quantityRows.windowId} is not null`, eq(quantityRows.held, false),
        ),
      ),
  ]);
  const was = timelineWindows(current.get(venue.id) ?? []);
  const now = timelineWindows(incoming.filter((w) => w.id).map((w) => ({ id: w.id!, label: w.label, phaseId: w.phaseId, phase: '', start: w.start, end: w.end })));
  const dayType = dayTypeResolver(dayRates);
  const split = (d: Daily | null) => {
    const by = new Map<string, number>();
    for (const [day, qty] of Object.entries(d ?? {})) by.set(dayType(day), (by.get(dayType(day)) ?? 0) + qty);
    return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([k, q]) => `${k}:${q.toFixed(4)}`).join('|');
  };
  let moved = 0;
  let signedOff = 0;
  for (const { row: r, tier, revision } of rows) {
    if (r.daily) continue; // Days entered by hand do not follow the window.
    const size = { shape: 'labor' as const, count: Number(r.count ?? 0), days: Number(r.days ?? 0), windowId: r.windowId };
    if (split(assumedDaily(size, was)) === split(assumedDaily(size, now))) continue;
    moved += 1;
    if (tier === 'Approved' && !revision && r.billable) signedOff += 1;
  }
  return { rows: moved, signedOff };
}

/** Saves a venue's windows once checked: removes the ones left out, changes the ones that differ and adds the new ones, each with its own audit entry. Run inside a transaction. */
async function saveWindows(tx: Db, programId: string, venue: VenueRow, actorId: string, incoming: WindowInput[], { byId, removed, onWindow }: Awaited<ReturnType<typeof checkWindows>>) {
  const stamp = { updatedAt: new Date(), updatedBy: actorId };
  const record = (action: 'create' | 'update' | 'delete', id: string, before?: WindowRow, after?: WindowRow) =>
    audit(tx, { programId, actorId, entity: 'venue_window', entityId: id, action, ...(before ? { before: businessFields(before) } : {}), ...(after ? { after: businessFields(after) } : {}) });

  for (const w of removed) {
    const [gone] = await tx
      .update(venueWindows)
      .set({ deletedAt: new Date(), deletedBy: actorId, deleteReason: "Removed from the venue's windows", version: sql`${venueWindows.version} + 1` })
      .where(eq(venueWindows.id, w.id))
      .returning();
    await record('delete', w.id, w, gone);
  }

  const changes = incoming.flatMap((w, sortOrder) => {
    const before = w.id ? byId.get(w.id) : undefined;
    return before ? [{ before, next: { label: w.label, phaseId: w.phaseId, start: w.start, end: w.end, sortOrder } }] : [];
  });
  const changed = changes.filter(({ before, next }) => (Object.keys(next) as (keyof typeof next)[]).some((k) => before[k] !== next[k]));
  // Two windows can trade names in one save: step the renamed ones aside first so the names never collide part-way.
  const renamed = changed.filter(({ before, next }) => venueKey(before.label) !== venueKey(next.label));
  for (const { before } of renamed) await tx.update(venueWindows).set({ label: before.id }).where(eq(venueWindows.id, before.id));
  for (const { before, next } of changed) {
    const [after] = await tx.update(venueWindows).set({ ...next, ...stamp, version: sql`${venueWindows.version} + 1` }).where(eq(venueWindows.id, before.id)).returning();
    await record('update', before.id, before, after);
    // A row placed on the window shows the window's phase, so a window that gets a phase gives it to its rows with nothing to write.
  }

  for (const [sortOrder, w] of incoming.entries()) {
    if (w.id) continue;
    const [made] = await tx
      .insert(venueWindows)
      .values({ programId, venueId: venue.id, label: w.label, phaseId: w.phaseId, start: w.start, end: w.end, sortOrder, createdBy: actorId, updatedBy: actorId })
      .returning();
    await record('create', made!.id, undefined, made);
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
    return serializeVenues(db, programId, rows);
  });

  app.post('/programs/:programId/venues', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'venues.manage')) throw forbidden();
    const body = venueCreateSchema.parse(req.body);
    await requireMembers(db, programId, [body.ownerId]);
    await checkVenueFree(db, programId, body);
    if (body.isShared) await checkOneProgramWide(db, programId);
    const created = await db.transaction(async (tx) => {
      const [v] = await tx.insert(venues).values({ ...body, programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: v!.id, action: 'create', after: businessFields(v!) });
      return v!;
    });
    reply.status(201);
    return serializeVenue(db, created);
  });

  // Several venues at once: code, name and, if wanted, cluster. Every row must be right, or none is added.
  app.post('/programs/:programId/venues/paste', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'venues.manage')) throw forbidden();
    const body = venuePasteSchema.parse(req.body);
    const cell = (v: string) => v.replace(/[\t\r\n]+/g, ' ');
    const created = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [have, clusters] = await Promise.all([
        liveVenues(t, programId),
        tx.select().from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'cluster'), isNull(referenceItems.deletedAt), isNull(referenceItems.retiredAt))),
      ]);
      const rows = parsePastedVenues(body.venues.map((v) => [cell(v.code), cell(v.name), cell(v.cluster)].join('\t')).join('\n'), {
        codes: have.map((v) => v.code),
        names: have.map((v) => v.name),
        clusters: clusters.map((c) => c.value),
      });
      const bad = rows.find((r) => r.problem);
      if (bad) throw badRequest(`Row ${bad.line}: ${bad.problem}. Nothing was added.`);
      const clusterId = new Map(clusters.map((c) => [venueKey(c.value), c.id]));
      const made: VenueRow[] = [];
      for (const r of rows) {
        const [v] = await tx
          .insert(venues)
          .values({ programId, code: r.code, name: r.name, clusterId: r.cluster ? (clusterId.get(venueKey(r.cluster)) ?? null) : null, createdBy: who.userId, updatedBy: who.userId })
          .returning();
        await audit(t, { programId, actorId: who.userId, entity: 'venue', entityId: v!.id, action: 'create', after: businessFields(v!) });
        made.push(v!);
      }
      return made;
    });
    reply.status(201);
    const all = await serializeVenues(db, programId, created);
    return { added: all };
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
      await checkVenueFree(tx as Db, programId, { code: changes.code, name: changes.name }, venueId);
      if (changes.isShared !== undefined && changes.isShared !== before.isShared) {
        // The kind decides how the venue's rate-card lines reach the client: with its plan, or one by one.
        const [withClient] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(forecastLines)
          .where(and(eq(forecastLines.venueId, venueId), eq(forecastLines.model, 'Rate card'), isNull(forecastLines.deletedAt), inArray(forecastLines.tier, ['Submitted', 'Approved'])));
        if (before.planStatus !== 'draft' || (withClient?.n ?? 0) > 0) {
          throw conflict('This venue has lines the client has been sent or has approved, so its kind stays as it is.');
        }
      }
      if (changes.isShared && !before.isShared) {
        await checkOneProgramWide(tx as Db, programId, venueId);
        if (before.retiredAt) throw conflict('A retired venue cannot be the program-wide venue. Restore it first.');
      }
      const [after] = await tx
        .update(venues)
        .set({ ...changes, version: sql`${venues.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(venues.id, venueId), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict(STALE);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: venueId, action: 'update', before: businessFields(before), after: businessFields(after) });
      return after;
    });
    return serializeVenue(db, updated);
  });

  // A venue that has forecast lines is retired, not removed: it keeps its lines, plan and history and is not offered for new lines.
  app.post('/programs/:programId/venues/:venueId/retire', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'venues.manage')) throw forbidden();
    const { retired, version } = venueRetireSchema.parse(req.body);
    const updated = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
      if (!before) throw notFound('Venue not found');
      if (retired && before.isShared) throw conflict('The program-wide venue holds the lines that belong to no one venue, so it stays in use.');
      const [after] = await tx
        .update(venues)
        .set({ retiredAt: retired ? (before.retiredAt ?? new Date()) : null, version: sql`${venues.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(venues.id, venueId), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict(STALE);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: venueId, action: 'update', before: businessFields(before), after: businessFields(after) });
      return after;
    });
    return serializeVenue(db, updated);
  });

  // The venue's own details and windows, kept on its Venue plan page by the
  // Venue Owner (or anyone who manages venues).
  async function ownedVenue(programId: string, venueId: string, req: FastifyRequest) {
    const who = await principalFor(db, req, programId);
    const [venue] = await db.select().from(venues).where(and(eq(venues.id, venueId), eq(venues.programId, programId), isNull(venues.deletedAt)));
    const scope = await venueScope(db, who, programId);
    if (!venue || (scope && !scope.has(venue.id))) throw notFound('Venue not found');
    if (!canEditVenueDetails(who, venue)) throw forbidden();
    return { who, venue };
  }

  app.put('/programs/:programId/venues/:venueId/details', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const { who, venue } = await ownedVenue(programId, venueId, req);
    const { version, ...details } = venueDetailsSchema.parse(req.body);
    await requireMembers(db, programId, [details.installManagerId]);
    // A retired cluster stays on a venue that has it and is not picked for another.
    await checkListPick(db, programId, 'cluster', details.clusterId, venue.clusterId);
    const updated = await db.transaction(async (tx) => {
      const [after] = await tx
        .update(venues)
        .set({ ...details, version: sql`${venues.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(venues.id, venue.id), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict(STALE);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: venue.id, action: 'update', before: businessFields(venue), after: businessFields(after) });
      return after;
    });
    return serializeVenue(db, updated);
  });

  /** How many labor rows a set of windows would price differently, before it is saved. */
  app.post('/programs/:programId/venues/:venueId/windows/preview', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const { venue } = await ownedVenue(programId, venueId, req);
    const { windows } = venueWindowsSchema.pick({ windows: true }).parse(req.body);
    await checkWindows(db, programId, venue, windows);
    return windowsEffect(db, programId, venue, windows);
  });

  /** Saves the venue's whole set of windows. The venue's version guards against two people saving over each other. */
  app.put('/programs/:programId/venues/:venueId/windows', async (req) => {
    const { programId, venueId } = req.params as { programId: string; venueId: string };
    const { who, venue } = await ownedVenue(programId, venueId, req);
    const { version, windows } = venueWindowsSchema.parse(req.body);
    const updated = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [after] = await tx
        .update(venues)
        .set({ windowsUpdatedAt: new Date(), version: sql`${venues.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(venues.id, venue.id), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict(STALE);
      const checked = await checkWindows(t, programId, venue, windows);
      // The client signed off a charge for each labor row on a signed-off plan: a change that reprices one waits until the plan is reopened.
      const moved = await windowsEffect(t, programId, venue, windows);
      if (moved.signedOff) {
        throw conflict(
          venue.isShared
            ? `This would reprice ${plural(moved.signedOff, 'labor row', 'labor rows')} on lines the client has approved. Start a revision of ${moved.signedOff === 1 ? 'that line' : 'those lines'} first, or leave the start of ${moved.signedOff === 1 ? "that row's window" : "those rows' windows"} as it is.`
            : `This would reprice ${plural(moved.signedOff, 'labor row', 'labor rows')} on this venue's plan, which the client has signed off. Reopen the plan first, or leave the start of ${moved.signedOff === 1 ? "that row's window" : "those rows' windows"} as it is.`,
        );
      }
      await saveWindows(t, programId, venue, who.userId, windows, checked);
      return after;
    });
    return serializeVenue(db, updated);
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
      if (inUse && inUse.n > 0) throw conflict(`This venue has ${plural(inUse.n, 'forecast line', 'forecast lines')}, so it stays. Retire it instead: it keeps its lines and is not offered for new ones.`);
      const [after] = await tx
        .update(venues)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${venues.version} + 1` })
        .where(and(eq(venues.id, venueId), eq(venues.version, version)))
        .returning();
      if (!after) throw conflict(STALE);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'venue', entityId: venueId, action: 'delete', before: businessFields(before), after: { reason } });
      // The supplier assignments made for the venue go with it.
      await removeAssignmentsAt(tx as Db, programId, { venueId }, who.userId, 'Venue deleted');
      // Its windows go with it, so their names are free again.
      const gone = await tx.select({ id: venueWindows.id }).from(venueWindows).where(and(eq(venueWindows.venueId, venueId), isNull(venueWindows.deletedAt)));
      if (gone.length) {
        await tx
          .update(venueWindows)
          .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: 'Venue deleted', version: sql`${venueWindows.version} + 1` })
          .where(inArray(venueWindows.id, gone.map((w) => w.id)));
      }
    });
    return { ok: true };
  });
}

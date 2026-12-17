// Line maturity in the database: where a line is on its path, the copies of
// approved rows kept while a line is revised, and what holds a figure in place.
// The rules themselves are in the domain package (maturity.ts).

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { figureLocked, onVenuePlan, type MaturityState } from '@rolling-forecast/domain';
import type { Db } from '../db/client.js';
import { quantityRows, venues } from '../db/schema.js';
import { conflict } from '../http.js';
import type { LineView } from './line-records.js';

type VenueState = { isShared: boolean; planStatus: string };

/** Where a line is on its path, with what the rules need to say which steps it can take. */
export async function lineState(db: Db, line: LineView, venue?: VenueState): Promise<MaturityState> {
  const v = venue ?? (await db.select({ isShared: venues.isShared, planStatus: venues.planStatus }).from(venues).where(eq(venues.id, line.venueId)))[0];
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(quantityRows)
    .where(and(eq(quantityRows.lineId, line.id), isNull(quantityRows.deletedAt), eq(quantityRows.held, false)));
  const onPlan = onVenuePlan(line.model, v?.isShared ?? false);
  return {
    model: line.model, tier: line.tier, revision: line.revision, onPlan, ...(onPlan ? { planStatus: v?.planStatus ?? 'draft' } : {}),
    rows: count?.n ?? 0, amount: line.amount === null ? null : Number(line.amount),
  };
}

/** Refuses a change to a line's quantity rows or amount while the client's approval holds them. */
export async function assertFigureOpen(db: Db, line: LineView) {
  const locked = figureLocked(await lineState(db, line));
  if (locked) throw conflict(locked);
}

/**
 * Starts a revision's safety copy: each live row of the lines is copied as a
 * held row, which the forecast keeps counting while the originals are changed.
 * Returns how many rows were copied.
 */
export async function holdRows(tx: Db, lineIds: string[], actorId: string): Promise<number> {
  if (!lineIds.length) return 0;
  const rows = await tx.select().from(quantityRows).where(and(inArray(quantityRows.lineId, lineIds), isNull(quantityRows.deletedAt), eq(quantityRows.held, false)));
  for (let i = 0; i < rows.length; i += 500) {
    await tx.insert(quantityRows).values(
      rows.slice(i, i + 500).map(({ id, createdAt: _c, updatedAt: _u, version: _v, deletedAt: _d, deletedBy: _db, deleteReason: _dr, ...r }) => ({
        ...r, held: true, heldFrom: id, createdBy: actorId, updatedBy: actorId,
      })),
    );
  }
  return rows.length;
}

/** Ends a revision: the held copies go, and the rows that were being revised are what counts. */
export async function releaseHeldRows(tx: Db, lineIds: string[], actorId: string, reason: string): Promise<number> {
  if (!lineIds.length) return 0;
  const gone = await tx
    .update(quantityRows)
    .set({ deletedAt: new Date(), deletedBy: actorId, deleteReason: reason, version: sql`${quantityRows.version} + 1` })
    .where(and(inArray(quantityRows.lineId, lineIds), isNull(quantityRows.deletedAt), eq(quantityRows.held, true)))
    .returning({ id: quantityRows.id });
  return gone.length;
}

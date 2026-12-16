// A venue's windows: named date ranges kept as records of their own, each
// linked to its venue and, when it has one, to a phase in the program's
// Phases list. A labor row is placed on one window by a link to it.

import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { timelineWindows, type PhaseWindow, type VenueWindow } from '@rolling-forecast/domain';
import type { Db } from './db/client.js';
import { forecastLines, quantityRows, referenceItems, venueWindows } from './db/schema.js';

/** Live windows by venue, in the team's order, each with its phase's name as the list has it now. */
export async function readWindows(db: Db, programId: string, venueId?: string): Promise<Map<string, VenueWindow[]>> {
  const rows = await db
    .select({ id: venueWindows.id, venueId: venueWindows.venueId, label: venueWindows.label, phaseId: venueWindows.phaseId, phase: referenceItems.value, start: venueWindows.start, end: venueWindows.end })
    .from(venueWindows)
    .leftJoin(referenceItems, eq(referenceItems.id, venueWindows.phaseId))
    .where(and(eq(venueWindows.programId, programId), isNull(venueWindows.deletedAt), venueId ? eq(venueWindows.venueId, venueId) : undefined))
    .orderBy(asc(venueWindows.sortOrder), asc(venueWindows.start), asc(venueWindows.id));
  const out = new Map<string, VenueWindow[]>();
  for (const r of rows) {
    const list = out.get(r.venueId) ?? out.set(r.venueId, []).get(r.venueId)!;
    list.push({ id: r.id, label: r.label, phaseId: r.phaseId, phase: r.phase ?? '', start: r.start, end: r.end });
  }
  return out;
}

/** Each venue's windows as the timeline rows are placed on. */
export async function readTimelines(db: Db, programId: string): Promise<Map<string, PhaseWindow[]>> {
  return new Map([...(await readWindows(db, programId))].map(([venueId, windows]) => [venueId, timelineWindows(windows)]));
}

/** How many live labor rows are placed on each window, for the venues asked for. */
export async function windowRowCounts(db: Db, programId: string, venueId?: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ windowId: quantityRows.windowId, n: sql<number>`count(*)::int` })
    .from(quantityRows)
    .innerJoin(forecastLines, eq(forecastLines.id, quantityRows.lineId))
    .where(
      and(
        eq(quantityRows.programId, programId),
        isNull(quantityRows.deletedAt),
        isNull(forecastLines.deletedAt),
        sql`${quantityRows.windowId} is not null`,
        venueId ? eq(forecastLines.venueId, venueId) : undefined,
      ),
    )
    .groupBy(quantityRows.windowId);
  return new Map(rows.map((r) => [r.windowId!, r.n]));
}

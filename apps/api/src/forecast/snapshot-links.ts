// A snapshot keeps each line's workstream and venue as links (ids), so a
// comparison and the gross-profit bridge match them by id and show the names
// they have today: a workstream renamed since the snapshot is still the same
// workstream. Snapshots taken before links were kept match by name.

import { and, eq, isNull } from 'drizzle-orm';
import { listKey } from '@rolling-forecast/domain';
import type { ComparableLine } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { forecastLines, referenceItems, venues } from '../db/schema.js';

/** By the id the forecast gives a line (its code; a team line is team:<workstream name>). */
export type LineLinks = Record<string, { workstreamId: string | null; venueId: string | null }>;

const TEAM = 'team:';

/** The links of the forecast's lines as the program has them now. */
export async function lineLinks(db: Db, programId: string, lines: readonly Pick<ComparableLine, 'id' | 'workstream'>[]): Promise<LineLinks> {
  const [rows, workstreams] = await Promise.all([
    db.select({ code: forecastLines.code, workstreamId: forecastLines.workstreamId, venueId: forecastLines.venueId }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
    db.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'workstream'), isNull(referenceItems.deletedAt))),
  ]);
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const workstreamByName = new Map(workstreams.map((w) => [listKey(w.value), w.id]));
  const out: LineLinks = {};
  for (const l of lines) {
    const row = byCode.get(l.id);
    if (row) out[l.id] = { workstreamId: row.workstreamId, venueId: row.venueId };
    // A team line has no venue; its workstream is the team's.
    else if (l.id.startsWith(TEAM)) out[l.id] = { workstreamId: workstreamByName.get(listKey(l.workstream)) ?? null, venueId: null };
  }
  return out;
}

/** Today's names of the program's workstreams and venues, removed ones included. */
export async function namesToday(db: Db, programId: string) {
  const [ws, vs] = await Promise.all([
    db.select({ id: referenceItems.id, name: referenceItems.value, deletedAt: referenceItems.deletedAt }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'workstream'))),
    db.select({ id: venues.id, name: venues.name, deletedAt: venues.deletedAt }).from(venues).where(eq(venues.programId, programId)),
  ]);
  const map = (rows: { id: string; name: string; deletedAt: Date | null }[]) => new Map(rows.map((r) => [r.id, { name: r.name, removed: !!r.deletedAt }]));
  return { workstream: map(ws), venue: map(vs) };
}
export type NamesToday = Awaited<ReturnType<typeof namesToday>>;

/**
 * Both sides of a comparison with their workstream and venue as keys: the link
 * where both sides have links, else the name as stored. `label` turns a key
 * back into what to show: today's name for a link.
 */
export function keyLines<L extends ComparableLine>(sides: { lines: readonly L[]; links: LineLinks | null }[], names: NamesToday | null) {
  const byId = !!names && sides.every((s) => s.links);
  const labels = new Map<string, string>();
  const key = (kind: 'workstream' | 'venue', id: string | null | undefined, stored: string) => {
    if (!byId || !id) return stored;
    const k = `${kind}:${id}`;
    const today = names![kind].get(id);
    if (!labels.has(k)) labels.set(k, today ? `${today.name}${today.removed ? ' (removed)' : ''}` : stored);
    return k;
  };
  const keyed = sides.map((s) =>
    s.lines.map((l) => {
      const link = s.links?.[l.id];
      const workstream = key('workstream', link?.workstreamId, l.workstream);
      // A team line is named after its workstream, so it follows a rename as its workstream does.
      const id = byId && l.id.startsWith(TEAM) && link?.workstreamId ? `${TEAM}${workstream}` : l.id;
      return { ...l, id, workstream, venue: key('venue', link?.venueId, l.venue) };
    }),
  );
  const label = (k: string) => labels.get(k) ?? (k.startsWith(TEAM) ? `${TEAM}${labels.get(k.slice(TEAM.length)) ?? k.slice(TEAM.length)}` : k);
  return { byId, keyed, label };
}

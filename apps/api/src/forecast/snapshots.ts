// Snapshots (SNP-01, SNP-02): freeze the forecast's engine input and result,
// and compare any two forecasts (snapshot or live).
//
// A snapshot keeps the full input, so it can be recalculated, and the full
// result (minus the rate book, which is rebuilt from the input), including
// every priced row with its quantity and rates for a later price / volume
// split (SNP-03).

import { and, desc, eq, isNull, lt } from 'drizzle-orm';
import { calculateProgram, type ComparableLine, type ProgramInput, type ProgramResult } from '@rolling-forecast/engine';
import type { SnapshotKind } from '@rolling-forecast/domain';
import type { Db } from '../db/client.js';
import { programs, snapshots } from '../db/schema.js';
import { loadProgramInput } from './input.js';
import { lineLinks, type LineLinks } from './snapshot-links.js';

export type StoredResult = Omit<ProgramResult, 'rates'>;
type SnapshotRow = typeof snapshots.$inferSelect;

export function summary(s: SnapshotRow, takenByName: string | null = null) {
  return {
    id: s.id,
    label: s.label,
    kind: s.kind,
    period: s.period,
    takenAt: s.takenAt,
    takenByName,
    revenueEac: Number(s.revenueEac),
    costEac: Number(s.costEac),
    grossProfit: Number(s.grossProfit),
  };
}

export async function takeSnapshot(db: Db, programId: string, opts: { label: string; kind: SnapshotKind; period?: string; takenBy: string | null }) {
  const input: ProgramInput = await loadProgramInput(db, programId, 'active');
  const { rates: _rates, ...result } = calculateProgram(input);
  // Each line's workstream and venue as links, so a later comparison follows a rename.
  const links = await lineLinks(db, programId, result.lines);
  const [row] = await db
    .insert(snapshots)
    .values({
      programId,
      label: opts.label,
      kind: opts.kind,
      period: opts.period ?? null,
      takenBy: opts.takenBy,
      revenueEac: String(result.kpis.revenueEac),
      costEac: String(result.kpis.costEac),
      grossProfit: String(result.kpis.grossProfit),
      input,
      result,
      links,
    })
    .returning();
  return row!;
}

/** The lines of a forecast, for comparing: a stored snapshot or the live forecast. */
export async function comparableLines(db: Db, programId: string, which: string): Promise<{ label: string; takenAt: Date | null; lines: ComparableLine[]; links: LineLinks | null } | null> {
  if (which === 'live') {
    const result = calculateProgram(await loadProgramInput(db, programId, 'active'));
    return { label: 'Live forecast', takenAt: null, lines: result.lines, links: await lineLinks(db, programId, result.lines) };
  }
  const [s] = await db.select().from(snapshots).where(and(eq(snapshots.id, which), eq(snapshots.programId, programId)));
  if (!s) return null;
  // A snapshot from before links were kept has none: it is matched by name.
  return { label: s.label, takenAt: s.takenAt, lines: (s.result as StoredResult).lines, links: (s.links as LineLinks | null) ?? null };
}

export async function latestSnapshot(db: Db, programId: string) {
  const [s] = await db.select().from(snapshots).where(eq(snapshots.programId, programId)).orderBy(desc(snapshots.takenAt)).limit(1);
  return s ?? null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The month that ended most recently before `now`, as YYYY-MM. */
export function closedMonth(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * Month-end snapshots: one per program per closed month, taken by the first
 * run after the month ends. Programs created after the month began are skipped.
 * Safe to run repeatedly; returns the programs it snapshotted.
 */
export async function takeMonthEndSnapshots(db: Db, now = new Date()): Promise<string[]> {
  const period = closedMonth(now);
  const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const live = await db.select({ id: programs.id }).from(programs).where(and(isNull(programs.deletedAt), lt(programs.createdAt, firstOfThisMonth)));
  const taken: string[] = [];
  for (const p of live) {
    const [exists] = await db.select({ id: snapshots.id }).from(snapshots).where(and(eq(snapshots.programId, p.id), eq(snapshots.kind, 'month_end'), eq(snapshots.period, period)));
    if (exists) continue;
    const [y, m] = period.split('-');
    try {
      await takeSnapshot(db, p.id, { label: `Month end ${MONTHS[Number(m) - 1]} ${y}`, kind: 'month_end', period, takenBy: null });
      taken.push(p.id);
    } catch (err) {
      // A concurrent run may have taken it first (unique index); anything else is re-thrown.
      if (!String((err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string }).code).includes('23505')) throw err;
    }
  }
  return taken;
}

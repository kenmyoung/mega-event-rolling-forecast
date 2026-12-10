// Assembles the engine's ProgramInput from the database. Risks and drawdowns
// join in a later milestone; until then they are empty.

import { desc, eq } from 'drizzle-orm';
import { bandsToEngine, type BandLists } from '@rolling-forecast/domain';
import type { AssumptionSet, ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { programs, snapshots } from '../db/schema.js';
import { notFound } from '../http.js';
import { readRateData } from '../rates/book.js';
import { readCommitmentData } from './commitments-data.js';
import { readForecastData } from './lines-data.js';

export async function loadProgramInput(db: Db, programId: string, set: AssumptionSet): Promise<ProgramInput> {
  const [p] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!p) throw notFound('Program not found');
  const [{ data }, { data: forecast }, { data: committed }, [prior]] = await Promise.all([
    readRateData(db, programId),
    readForecastData(db, programId),
    readCommitmentData(db, programId),
    // The latest snapshot is the base for the cockpit's gross-profit bridge (RPT-06).
    db.select({ result: snapshots.result }).from(snapshots).where(eq(snapshots.programId, programId)).orderBy(desc(snapshots.takenAt)).limit(1),
  ]);
  return {
    settings: {
      name: p.name,
      client: p.client,
      currency: p.currency,
      asOfDate: p.asOfDate,
      assumptionSet: set,
      contingencyBudget: Number(p.contingencyBudget),
      managementReservePct: Number(p.managementReservePct),
      phasingStart: p.phasingStart.slice(0, 7),
      phasingMonths: p.phasingMonths,
    },
    bands: bandsToEngine(p.bands as BandLists),
    ...data,
    ...forecast,
    ...committed,
    risks: [],
    drawdowns: [],
    ...(prior
      ? { priorSnapshot: { lines: (prior.result as { lines: { id: string; workstream: string; revenueEac: number; costEac: number }[] }).lines.map((l) => ({ lineId: l.id, workstream: l.workstream, revenueEac: l.revenueEac, costEac: l.costEac })) } }
      : {}),
  };
}

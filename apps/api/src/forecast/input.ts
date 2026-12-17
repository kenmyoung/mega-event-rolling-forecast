// Assembles the engine's ProgramInput from the database.

import { desc, eq } from 'drizzle-orm';
import { bandsToEngine } from '@rolling-forecast/domain';
import type { AssumptionSet, ProgramInput } from '@rolling-forecast/engine';
import { readBands } from '../access.js';
import type { Db } from '../db/client.js';
import { programs, snapshots } from '../db/schema.js';
import { notFound } from '../http.js';
import { readRateData } from '../rates/book.js';
import { readDayRates } from '../rates/day-rates.js';
import { readCommitmentData } from './commitments-data.js';
import { readForecastData } from './lines-data.js';
import { readRiskData } from './risks-data.js';
import { namesToday, type LineLinks } from './snapshot-links.js';
import { readTeamData } from './team-data.js';

export async function loadProgramInput(db: Db, programId: string, set: AssumptionSet): Promise<ProgramInput> {
  const [p] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!p) throw notFound('Program not found');
  const [bands, { data }, { data: forecast }, { data: committed }, { data: risk }, { team }, dayRates, [prior]] = await Promise.all([
    readBands(db, programId),
    readRateData(db, programId),
    readForecastData(db, programId),
    readCommitmentData(db, programId),
    readRiskData(db, programId),
    readTeamData(db, programId),
    readDayRates(db, programId),
    // The latest snapshot is the base for the cockpit's gross-profit bridge (RPT-06).
    db.select({ result: snapshots.result, links: snapshots.links }).from(snapshots).where(eq(snapshots.programId, programId)).orderBy(desc(snapshots.takenAt)).limit(1),
  ]);
  // A snapshot that keeps links bridges each workstream under the name it has today, so a rename is no movement.
  const priorLinks = (prior?.links ?? null) as LineLinks | null;
  const today = priorLinks ? (await namesToday(db, programId)).workstream : null;
  const workstreamNow = (lineId: string, stored: string) => {
    const id = priorLinks?.[lineId]?.workstreamId;
    return (id && today?.get(id)?.name) || stored;
  };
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
    bands: bandsToEngine(bands),
    ...data,
    ...forecast,
    dayRates,
    ...committed,
    ...risk,
    ...(team.positions.length ? { team } : {}),
    ...(prior
      ? { priorSnapshot: { lines: (prior.result as { lines: { id: string; workstream: string; revenueEac: number; costEac: number; expense?: boolean; oneTimeCost?: number }[] }).lines.map((l) => ({
          lineId: l.id, workstream: workstreamNow(l.id, l.workstream), revenueEac: l.revenueEac, costEac: l.costEac,
          ...(l.expense ? { expense: true } : {}), ...(l.oneTimeCost ? { oneTimeCost: l.oneTimeCost } : {}),
        })) } }
      : {}),
  };
}

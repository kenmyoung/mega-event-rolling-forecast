// Assembles the engine's ProgramInput from the database.

import { desc, eq } from 'drizzle-orm';
import { bandsToEngine } from '@rolling-forecast/domain';
import type { AssumptionSet, ProgramInput } from '@rolling-forecast/engine';
import { readBands } from '../access.js';
import type { Db } from '../db/client.js';
import { programs, snapshots } from '../db/schema.js';
import { notFound } from '../http.js';
import { readRateData } from '../rates/book.js';
import { engineDayRates } from '../rates/day-rates.js';
import { readCommitmentData } from './commitments-data.js';
import { readForecastData } from './lines-data.js';
import { readRiskData } from './risks-data.js';
import { readTeamData } from './team-data.js';

export async function loadProgramInput(db: Db, programId: string, set: AssumptionSet): Promise<ProgramInput> {
  const [p] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!p) throw notFound('Program not found');
  const [bands, { data }, { data: forecast }, { data: committed }, { data: risk }, { team }, [prior]] = await Promise.all([
    readBands(db, programId),
    readRateData(db, programId),
    readForecastData(db, programId),
    readCommitmentData(db, programId),
    readRiskData(db, programId),
    readTeamData(db, programId),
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
    bands: bandsToEngine(bands),
    ...data,
    ...forecast,
    ...(engineDayRates(p.dayRates) ? { dayRates: engineDayRates(p.dayRates) } : {}),
    ...committed,
    ...risk,
    ...(team.positions.length ? { team } : {}),
    ...(prior
      ? { priorSnapshot: { lines: (prior.result as { lines: { id: string; workstream: string; revenueEac: number; costEac: number; expense?: boolean; oneTimeCost?: number }[] }).lines.map((l) => ({
          lineId: l.id, workstream: l.workstream, revenueEac: l.revenueEac, costEac: l.costEac,
          ...(l.expense ? { expense: true } : {}), ...(l.oneTimeCost ? { oneTimeCost: l.oneTimeCost } : {}),
        })) } }
      : {}),
  };
}

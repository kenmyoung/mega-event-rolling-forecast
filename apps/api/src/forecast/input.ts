// Assembles the engine's ProgramInput from the database. Risks and drawdowns
// join in a later milestone; until then they are empty.

import { eq } from 'drizzle-orm';
import { bandsToEngine, type BandLists } from '@rolling-forecast/domain';
import type { AssumptionSet, ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { programs } from '../db/schema.js';
import { notFound } from '../http.js';
import { readRateData } from '../rates/book.js';
import { readCommitmentData } from './commitments-data.js';
import { readForecastData } from './lines-data.js';

export async function loadProgramInput(db: Db, programId: string, set: AssumptionSet): Promise<ProgramInput> {
  const [p] = await db.select().from(programs).where(eq(programs.id, programId));
  if (!p) throw notFound('Program not found');
  const [{ data }, { data: forecast }, { data: committed }] = await Promise.all([readRateData(db, programId), readForecastData(db, programId), readCommitmentData(db, programId)]);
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
  };
}

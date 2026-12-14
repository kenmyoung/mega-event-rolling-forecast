// Reads a program's labor day types, holidays and uplift assumptions.

import { eq } from 'drizzle-orm';
import { dayRatesSchema } from '@rolling-forecast/domain';
import type { DayRateSettings } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { programs } from '../db/schema.js';

/** The stored settings, always in full shape (empty lists when none are set). */
export function parseDayRates(v: unknown): DayRateSettings {
  const parsed = dayRatesSchema.safeParse(v ?? {});
  return parsed.success ? parsed.data : { dayTypes: [], holidays: [], overnight: {} };
}

/** The program's settings for the engine, or undefined when nothing is set up. */
export function engineDayRates(v: unknown): DayRateSettings | undefined {
  const s = parseDayRates(v);
  const overnight = !!(s.overnight?.clientUpliftId || s.overnight?.supplierUpliftId);
  return s.dayTypes.length || overnight ? s : undefined;
}

export async function readDayRates(db: Db, programId: string): Promise<DayRateSettings | undefined> {
  const [p] = await db.select({ dayRates: programs.dayRates }).from(programs).where(eq(programs.id, programId));
  return engineDayRates(p?.dayRates);
}

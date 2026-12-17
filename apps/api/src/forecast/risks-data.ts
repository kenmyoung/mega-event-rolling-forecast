// Reads the risk register and approved drawdowns into the engine's shapes,
// and loads engine-shaped risks and drawdowns (used by tests and seeds).

import { and, eq, isNull } from 'drizzle-orm';
import type { ContingencyDrawdown, Risk } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { contingencyDrawdowns, forecastLines, risks } from '../db/schema.js';
import { nextDrawdownNumbers, teamNames } from './order-records.js';

export async function readRiskData(db: Db, programId: string) {
  const [lines, riskRows, drawRows] = await Promise.all([
    db.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(eq(forecastLines.programId, programId)),
    db.select().from(risks).where(and(eq(risks.programId, programId), isNull(risks.deletedAt))),
    db.select().from(contingencyDrawdowns).where(and(eq(contingencyDrawdowns.programId, programId), isNull(contingencyDrawdowns.deletedAt))),
  ]);
  const lineCode = new Map(lines.map((l) => [l.id, l.code]));
  const riskCode = new Map(riskRows.map((r) => [r.id, r.code]));
  const data: { risks: Risk[]; drawdowns: ContingencyDrawdown[] } = {
    risks: riskRows.map((r) => ({
      id: r.code, status: r.status as Risk['status'], probability: Number(r.probability), min: Number(r.minImpact), mostLikely: Number(r.likelyImpact), max: Number(r.maxImpact),
    })),
    // Only approved drawdowns are drawn; pending ones are still contingency.
    drawdowns: drawRows
      .filter((d) => d.status === 'Approved')
      .map((d) => ({ riskId: riskCode.get(d.riskId) ?? '', lineId: lineCode.get(d.lineId) ?? '', amount: Number(d.amount) })),
  };
  return { data, risks: riskRows, drawdowns: drawRows, lineCode };
}

/**
 * Loads engine-shaped risks and (approved) drawdowns. A risk keeps the code
 * it comes with. Lines are matched by code, and an owner by the name of
 * someone on the program's team. Run inside a transaction.
 */
export async function loadRiskData(
  tx: Db,
  programId: string,
  actorId: string | null,
  input: { risks: (Risk & { title?: string; owner?: string; lineId?: string })[]; drawdowns: ContingencyDrawdown[]; settings?: { asOfDate?: string } },
) {
  const by = { createdBy: actorId, updatedBy: actorId };
  const lines = await tx.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt)));
  const lineId = new Map(lines.map((l) => [l.code, l.id]));
  const riskId = new Map<string, string>();
  const person = new Map([...(await teamNames(tx, programId))].map(([id, name]) => [name.trim().toLowerCase(), id]));
  for (const r of input.risks) {
    const [row] = await tx
      .insert(risks)
      .values({ programId, code: r.id, title: r.title ?? r.id, ownerId: person.get((r.owner ?? '').trim().toLowerCase()) ?? null, lineId: r.lineId ? (lineId.get(r.lineId) ?? null) : null, status: r.status, probability: String(r.probability), minImpact: String(r.min), likelyImpact: String(r.mostLikely), maxImpact: String(r.max), ...by })
      .returning();
    riskId.set(r.id, row!.id);
  }
  const numbers = await nextDrawdownNumbers(tx, programId, input.drawdowns.length);
  for (const [i, d] of input.drawdowns.entries()) {
    const risk = riskId.get(d.riskId);
    const line = lineId.get(d.lineId);
    if (!risk || !line) throw new Error(`Drawdown refers to unknown risk ${d.riskId} or line ${d.lineId}`);
    await tx.insert(contingencyDrawdowns).values({
      programId, number: numbers[i]!, riskId: risk, lineId: line, amount: String(d.amount), date: input.settings?.asOfDate ?? new Date().toISOString().slice(0, 10), status: 'Approved', decidedBy: actorId, decidedAt: new Date(), ...by,
    });
  }
}

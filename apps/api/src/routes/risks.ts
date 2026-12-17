// Risk register and contingency (RSK-01 to RSK-04). Everything here carries
// internal amounts, so every route needs costs.view.
//
// Drawdowns at or below the program's approval threshold are approved on
// entry. Above it they wait for someone with contingency.approve who did
// not request it. Only approved drawdowns count as drawn.
//
// The app gives a risk its code (R-001 and up) and a drawdown its number
// (D-001 and up). A risk's owner is a person on the program's team.

import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can, deleteSchema, drawdownCreateSchema, drawdownDecisionSchema, impactsOrdered, pastedRiskProblem, riskCreateSchema, riskPasteSchema, riskUpdateSchema, type Principal } from '@rolling-forecast/domain';
import { calculateProgram, pert } from '@rolling-forecast/engine';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { contingencyDrawdowns, forecastLines, programs, risks, users } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { nextDrawdownNumbers, nextRiskCodes, readRisks, teamNames, type RiskView } from '../forecast/order-records.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';

type DrawRow = typeof contingencyDrawdowns.$inferSelect;
const badRequest = (m: string) => new HttpError(400, m);
const stale = (what: string) => conflict(`This ${what} was changed by someone else. Reload and try again.`);
const NOT_ON_TEAM = "The owner must be someone on the program's team.";

function riskView(r: RiskView, lineCode: Map<string, string>, draws: DrawRow[]) {
  const impacts = { min: Number(r.minImpact), mostLikely: Number(r.likelyImpact), max: Number(r.maxImpact) };
  const probability = Number(r.probability);
  const p = pert({ id: r.code, status: 'Open', probability, ...impacts });
  const mine = draws.filter((d) => d.riskId === r.id);
  return {
    id: r.id, code: r.code, title: r.title, status: r.status, probability, ...impacts,
    // The owner's name stays on the risk after they leave the team; ownerLeft says so.
    ownerId: r.ownerId, owner: r.ownerName, ownerLeft: !!r.ownerId && !r.ownerOnTeam,
    lineId: r.lineId, lineCode: r.lineId ? (lineCode.get(r.lineId) ?? null) : null, trigger: r.trigger, response: r.response, version: r.version,
    pert: p,
    /** Probability × PERT, counted in exposure while Open. */
    expected: probability * p,
    drawn: mine.filter((d) => d.status === 'Approved').reduce((s, d) => s + Number(d.amount), 0),
    pending: mine.filter((d) => d.status === 'Pending').reduce((s, d) => s + Number(d.amount), 0),
  };
}

export function riskRoutes(app: FastifyInstance, db: Db) {
  async function viewer(req: Parameters<typeof principalFor>[1], programId: string) {
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view')) throw forbidden();
    return who;
  }

  async function lineCodes(programId: string) {
    const rows = await db.select({ id: forecastLines.id, code: forecastLines.code, deletedAt: forecastLines.deletedAt }).from(forecastLines).where(eq(forecastLines.programId, programId));
    return { code: new Map(rows.map((l) => [l.id, l.code])), live: new Set(rows.filter((l) => !l.deletedAt).map((l) => l.id)) };
  }

  async function liveDraws(programId: string) {
    return db.select().from(contingencyDrawdowns).where(and(eq(contingencyDrawdowns.programId, programId), isNull(contingencyDrawdowns.deletedAt)));
  }

  // ------------------------------------------------------------------ risks

  app.get('/programs/:programId/risks', async (req) => {
    const { programId } = req.params as { programId: string };
    await viewer(req, programId);
    const [rows, lines, draws] = await Promise.all([
      readRisks(db, programId),
      lineCodes(programId),
      liveDraws(programId),
    ]);
    return rows.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })).map((r) => riskView(r, lines.code, draws));
  });

  app.post('/programs/:programId/risks', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'risks.manage')) throw forbidden();
    const b = riskCreateSchema.parse(req.body);
    const [lines, team] = await Promise.all([lineCodes(programId), teamNames(db, programId)]);
    if (b.lineId && !lines.live.has(b.lineId)) throw badRequest('Unknown line');
    if (b.ownerId && !team.has(b.ownerId)) throw badRequest(NOT_ON_TEAM);
    // Left out, the owner is whoever adds the risk, when they are on the team.
    const ownerId = b.ownerId === undefined ? (team.has(who.userId) ? who.userId : null) : b.ownerId;
    const created = await db.transaction(async (tx) => {
      // The app gives the risk its code.
      const [code] = await nextRiskCodes(tx as Db, programId, 1);
      const [r] = await tx
        .insert(risks)
        .values({
          programId, code: code!, title: b.title, status: b.status, probability: String(b.probability), minImpact: String(b.min), likelyImpact: String(b.mostLikely), maxImpact: String(b.max),
          ownerId, lineId: b.lineId, trigger: b.trigger, response: b.response, createdBy: who.userId, updatedBy: who.userId,
        })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'risk', entityId: r!.id, action: 'create', after: businessFields(r!) });
      return r!;
    });
    reply.status(201);
    return riskView((await readRisks(db, programId, eq(risks.id, created.id)))[0]!, lines.code, []);
  });

  // Several risks at once, each given the next code. Every row must be right, or none is added.
  app.post('/programs/:programId/risks/paste', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'risks.manage')) throw forbidden();
    const body = riskPasteSchema.parse(req.body);
    const created = await db.transaction(async (tx) => {
      const t = tx as Db;
      const [lineRows, team] = await Promise.all([
        tx.select({ id: forecastLines.id, code: forecastLines.code }).from(forecastLines).where(and(eq(forecastLines.programId, programId), isNull(forecastLines.deletedAt))),
        teamNames(t, programId),
      ]);
      const key = (v: string) => v.trim().toLowerCase();
      const have = { lines: lineRows.map((l) => l.code), people: [...team.values()] };
      for (const [i, r] of body.risks.entries()) {
        const problem = pastedRiskProblem(r, have);
        if (problem) throw badRequest(`Row ${i + 1}: ${problem}. Nothing was added.`);
      }
      const lineId = new Map(lineRows.map((l) => [key(l.code), l.id]));
      const personId = new Map([...team].map(([id, name]) => [key(name), id]));
      // A row with no owner is owned by whoever pastes, when they are on the team.
      const mine = team.has(who.userId) ? who.userId : null;
      const codes = await nextRiskCodes(t, programId, body.risks.length);
      const made: { id: string; code: string }[] = [];
      for (const [i, r] of body.risks.entries()) {
        const [row] = await tx
          .insert(risks)
          .values({
            programId, code: codes[i]!, title: r.title, status: 'Open', probability: String(r.probability), minImpact: String(r.min), likelyImpact: String(r.mostLikely), maxImpact: String(r.max),
            ownerId: r.owner ? personId.get(key(r.owner))! : mine, lineId: r.lineCode ? lineId.get(key(r.lineCode))! : null, createdBy: who.userId, updatedBy: who.userId,
          })
          .returning();
        await audit(t, { programId, actorId: who.userId, entity: 'risk', entityId: row!.id, action: 'create', after: businessFields(row!) });
        made.push({ id: row!.id, code: row!.code });
      }
      return made;
    });
    reply.status(201);
    return { added: created };
  });

  app.patch('/programs/:programId/risks/:riskId', async (req) => {
    const { programId, riskId } = req.params as { programId: string; riskId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'risks.manage')) throw forbidden();
    const { version, min, mostLikely, max, probability, ...rest } = riskUpdateSchema.parse(req.body);
    const [before] = await db.select().from(risks).where(and(eq(risks.id, riskId), eq(risks.programId, programId), isNull(risks.deletedAt)));
    if (!before) throw notFound('Risk not found');
    const merged = { min: min ?? Number(before.minImpact), mostLikely: mostLikely ?? Number(before.likelyImpact), max: max ?? Number(before.maxImpact) };
    if (!impactsOrdered(merged)) throw badRequest('Impacts must run minimum ≤ most likely ≤ maximum');
    const lines = await lineCodes(programId);
    if (rest.lineId && !lines.live.has(rest.lineId)) throw badRequest('Unknown line');
    // A new owner is someone on the team. An owner who has left stays until the risk is given another.
    if (rest.ownerId && rest.ownerId !== before.ownerId && !(await teamNames(db, programId)).has(rest.ownerId)) throw badRequest(NOT_ON_TEAM);
    const changes: Partial<typeof risks.$inferInsert> = { ...rest };
    if (min !== undefined) changes.minImpact = String(min);
    if (mostLikely !== undefined) changes.likelyImpact = String(mostLikely);
    if (max !== undefined) changes.maxImpact = String(max);
    if (probability !== undefined) changes.probability = String(probability);
    const after = await db.transaction(async (tx) => {
      const [a] = await tx
        .update(risks)
        .set({ ...changes, version: sql`${risks.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(risks.id, riskId), eq(risks.version, version)))
        .returning();
      if (!a) throw stale('risk');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'risk', entityId: riskId, action: 'update', before: businessFields(before), after: businessFields(a) });
      return a;
    });
    return riskView((await readRisks(db, programId, eq(risks.id, after.id)))[0]!, lines.code, await liveDraws(programId));
  });

  app.delete('/programs/:programId/risks/:riskId', async (req) => {
    const { programId, riskId } = req.params as { programId: string; riskId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'risks.manage')) throw forbidden();
    const { reason, version } = deleteSchema.parse(req.body);
    const draws = (await liveDraws(programId)).filter((d) => d.riskId === riskId && d.status !== 'Rejected');
    if (draws.length) throw conflict('This risk has contingency drawn against it. Close it instead of deleting it.');
    await db.transaction(async (tx) => {
      const [a] = await tx
        .update(risks)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${risks.version} + 1` })
        .where(and(eq(risks.id, riskId), eq(risks.programId, programId), eq(risks.version, version), isNull(risks.deletedAt)))
        .returning();
      if (!a) throw stale('risk');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'risk', entityId: riskId, action: 'delete', after: { reason } });
    });
    return { ok: true };
  });

  // -------------------------------------------------------------- drawdowns

  app.get('/programs/:programId/drawdowns', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await viewer(req, programId);
    const [rows, lines, riskRows] = await Promise.all([
      db.select().from(contingencyDrawdowns).where(and(eq(contingencyDrawdowns.programId, programId), isNull(contingencyDrawdowns.deletedAt))).orderBy(desc(contingencyDrawdowns.date), desc(contingencyDrawdowns.createdAt)),
      lineCodes(programId),
      db.select({ id: risks.id, code: risks.code, title: risks.title }).from(risks).where(eq(risks.programId, programId)),
    ]);
    const people = [...new Set(rows.flatMap((d) => [d.createdBy, d.decidedBy]).filter((x): x is string => !!x))];
    const names = people.length ? await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, people)) : [];
    const nameOf = new Map(names.map((u) => [u.id, u.name]));
    const riskOf = new Map(riskRows.map((r) => [r.id, r]));
    return rows.map((d) => drawView(d, who, { lineCode: lines.code.get(d.lineId) ?? '', risk: riskOf.get(d.riskId), nameOf }));
  });

  function drawView(d: DrawRow, who: Principal, ctx: { lineCode: string; risk?: { code: string; title: string }; nameOf: Map<string, string> }) {
    return {
      id: d.id, number: d.number, riskId: d.riskId, riskCode: ctx.risk?.code ?? '', riskTitle: ctx.risk?.title ?? '', lineId: d.lineId, lineCode: ctx.lineCode,
      amount: Number(d.amount), date: d.date, note: d.note, status: d.status, version: d.version,
      requestedByName: d.createdBy ? (ctx.nameOf.get(d.createdBy) ?? '') : '', decidedByName: d.decidedBy ? (ctx.nameOf.get(d.decidedBy) ?? '') : '',
      decidedAt: d.decidedAt, decisionNote: d.decisionNote,
      canDecide: d.status === 'Pending' && can(who, 'contingency.approve') && d.createdBy !== who.userId,
    };
  }

  app.post('/programs/:programId/drawdowns', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'contingency.draw')) throw forbidden();
    const b = drawdownCreateSchema.parse(req.body);
    const [[risk], lines, [program]] = await Promise.all([
      db.select().from(risks).where(and(eq(risks.id, b.riskId), eq(risks.programId, programId), isNull(risks.deletedAt))),
      lineCodes(programId),
      db.select({ threshold: programs.drawdownApprovalThreshold }).from(programs).where(eq(programs.id, programId)),
    ]);
    if (!risk) throw badRequest('Unknown risk');
    if (risk.status === 'Closed') throw badRequest('This risk is closed');
    if (!lines.live.has(b.lineId)) throw badRequest('Unknown line');
    const threshold = Number(program?.threshold ?? 0);
    const auto = b.amount <= threshold;
    const created = await db.transaction(async (tx) => {
      // The app gives the drawdown its number.
      const [number] = await nextDrawdownNumbers(tx as Db, programId, 1);
      const [d] = await tx
        .insert(contingencyDrawdowns)
        .values({
          programId, number: number!, riskId: b.riskId, lineId: b.lineId, amount: String(b.amount), date: b.date, note: b.note,
          status: auto ? 'Approved' : 'Pending', decidedBy: auto ? who.userId : null, decidedAt: auto ? new Date() : null,
          decisionNote: auto ? 'Within the approval threshold' : '', createdBy: who.userId, updatedBy: who.userId,
        })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'drawdown', entityId: d!.id, action: 'create', after: businessFields(d!) });
      return d!;
    });
    reply.status(201);
    const [me] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, who.userId));
    return drawView(created, who, { lineCode: lines.code.get(b.lineId) ?? '', risk, nameOf: new Map([[who.userId, me?.name ?? '']]) });
  });

  for (const [step, status] of [['approve', 'Approved'], ['reject', 'Rejected']] as const) {
    app.post(`/programs/:programId/drawdowns/:drawdownId/${step}`, async (req) => {
      const { programId, drawdownId } = req.params as { programId: string; drawdownId: string };
      const who = await principalFor(db, req, programId);
      if (!can(who, 'contingency.approve')) throw forbidden();
      const { version, note } = drawdownDecisionSchema.parse(req.body);
      const [before] = await db.select().from(contingencyDrawdowns).where(and(eq(contingencyDrawdowns.id, drawdownId), eq(contingencyDrawdowns.programId, programId), isNull(contingencyDrawdowns.deletedAt)));
      if (!before) throw notFound('Drawdown not found');
      if (before.status !== 'Pending') throw conflict(`This drawdown is already ${before.status.toLowerCase()}.`);
      if (before.createdBy === who.userId) throw forbidden('You cannot decide on a drawdown you requested');
      return db.transaction(async (tx) => {
        const [a] = await tx
          .update(contingencyDrawdowns)
          .set({ status, decidedBy: who.userId, decidedAt: new Date(), decisionNote: note, version: sql`${contingencyDrawdowns.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
          .where(and(eq(contingencyDrawdowns.id, drawdownId), eq(contingencyDrawdowns.version, version)))
          .returning();
        if (!a) throw stale('drawdown');
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'drawdown', entityId: drawdownId, action: 'update', before: businessFields(before), after: businessFields(a) });
        return { id: a.id, status: a.status, version: a.version };
      });
    });
  }

  // ----------------------------------------------------------- contingency

  /** The contingency panel (RSK-03) and open-risk exposure, from the engine. */
  app.get('/programs/:programId/contingency', async (req) => {
    const { programId } = req.params as { programId: string };
    await viewer(req, programId);
    const [input, draws, [program]] = await Promise.all([
      loadProgramInput(db, programId, 'active'),
      liveDraws(programId),
      db.select({ threshold: programs.drawdownApprovalThreshold }).from(programs).where(eq(programs.id, programId)),
    ]);
    const r = calculateProgram(input);
    const pending = draws.filter((d) => d.status === 'Pending');
    return {
      currency: input.settings.currency,
      ...r.contingency,
      approvalThreshold: Number(program?.threshold ?? 0),
      pendingAmount: pending.reduce((s, d) => s + Number(d.amount), 0),
      pendingCount: pending.length,
      exposure: { expected: r.atCompletion.expected.openRisk, downside: r.atCompletion.downside.openRisk, upside: r.atCompletion.upside.openRisk },
      managementReserve: r.atCompletion.expected.managementReserve,
      grossProfit: r.kpis.grossProfit,
      riskAdjustedGp: r.atCompletion.expected.riskAdjustedGp,
      riskAdjustedGpPct: r.atCompletion.expected.riskAdjustedGpPct,
    };
  });
}

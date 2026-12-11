// The program team plan: positions with a weekly headcount, a pay basis and
// a charge rule, priced by the engine into one line per workstream.
//
// Reading needs costs.view. Individual pay (salary, day cost, bonus and any
// per-position or per-workstream cost) needs pay.view; without it the plan
// shows headcount, days, charge rules and revenue, plus the team's total cost.

import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { bandsToEngine, can, deleteSchema, teamActualSchema, teamPositionBulkSchema, teamPositionCreateSchema, teamPositionUpdateSchema, teamSettingsSchema, type BandLists } from '@rolling-forecast/domain';
import { calculateProgram, type TeamPositionResult } from '@rolling-forecast/engine';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { assumptions, catalogItems, programs, teamActuals, teamPositions } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { readCsv } from '../imports/csv.js';
import { readTeamSheet } from '../imports/team-sheet.js';
import { readWorkbook } from '../imports/workbook.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';

type PositionRow = typeof teamPositions.$inferSelect;
const badRequest = (m: string) => new HttpError(400, m);
const stale = (what: string) => conflict(`This ${what} was changed by someone else. Reload and try again.`);

type PositionInput = Partial<ReturnType<typeof teamPositionCreateSchema.parse>>;

function toColumns(b: PositionInput): Partial<typeof teamPositions.$inferInsert> {
  const { annualSalary, dayCost, chargedShare, ...rest } = b;
  const out: Partial<typeof teamPositions.$inferInsert> = { ...rest };
  if (annualSalary !== undefined) out.annualSalary = String(annualSalary);
  if (dayCost !== undefined) out.dayCost = String(dayCost);
  if (chargedShare !== undefined) out.chargedShare = String(chargedShare);
  return out;
}

export function teamRoutes(app: FastifyInstance, db: Db) {
  /** Checks references a position makes: its tier, charge-out role and assumptions. */
  async function checkRefs(programId: string, b: PositionInput) {
    const [[p], items, keys] = await Promise.all([
      db.select({ bands: programs.bands }).from(programs).where(eq(programs.id, programId)),
      b.roleCode ? db.select({ code: catalogItems.code }).from(catalogItems).where(and(eq(catalogItems.programId, programId), eq(catalogItems.code, b.roleCode), isNull(catalogItems.deletedAt))) : Promise.resolve([{ code: '' }]),
      db.select({ key: assumptions.key }).from(assumptions).where(and(eq(assumptions.programId, programId), isNull(assumptions.deletedAt))),
    ]);
    if (b.tier !== undefined && !(b.tier in bandsToEngine(p!.bands as BandLists).quantity)) throw badRequest(`Unknown quantity tier "${b.tier}"`);
    if (b.roleCode && !items.length) throw badRequest(`Unknown catalog item "${b.roleCode}"`);
    const known = new Set(keys.map((k) => k.key));
    for (const k of [b.benefitsAssumptionKey, b.bonusAssumptionKey]) if (k && !known.has(k)) throw badRequest(`Unknown assumption "${k}"`);
  }

  app.get('/programs/:programId/team', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view')) throw forbidden();
    const seesPay = can(who, 'pay.view');
    const set = (req.query as { set?: string }).set === 'preview' ? 'preview' : 'active';
    const [input, rows, [program]] = await Promise.all([
      loadProgramInput(db, programId, set),
      db.select().from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt))).orderBy(asc(teamPositions.sortOrder), asc(teamPositions.code)),
      db.select({ version: programs.version, daysPerWeek: programs.teamDaysPerWeek, workingDaysPerYear: programs.teamWorkingDaysPerYear }).from(programs).where(eq(programs.id, programId)),
    ]);
    const r = calculateProgram(input);
    const resultOf = new Map(r.team.positions.map((p) => [p.id, p]));

    const positions = rows.map((row) => positionView(row, resultOf.get(row.code), seesPay));
    const areas = [...new Set(rows.map((p) => p.area))].map((area) => {
      const line = r.team.lines.find((l) => l.workstream === area);
      const ps = r.team.positions.filter((p) => p.area === area);
      return {
        area,
        positions: ps.length,
        days: ps.reduce((s, p) => s + p.days, 0),
        chargedDays: ps.reduce((s, p) => s + p.chargedDays, 0),
        revenue: line?.revenueEac ?? 0,
        ...(seesPay ? { cost: line?.costEac ?? 0, grossProfit: line?.grossProfit ?? 0 } : {}),
      };
    });
    const revenue = r.team.lines.reduce((s, l) => s + l.revenueEac, 0);
    const cost = r.team.lines.reduce((s, l) => s + l.costEac, 0);
    return {
      set,
      currency: input.settings.currency,
      settings: { daysPerWeek: Number(program!.daysPerWeek), workingDaysPerYear: Number(program!.workingDaysPerYear), version: program!.version },
      canManage: can(who, 'team.manage'),
      canSeePay: seesPay,
      positions,
      areas,
      totals: {
        positions: rows.length,
        days: r.team.positions.reduce((s, p) => s + p.days, 0),
        chargedDays: r.team.positions.reduce((s, p) => s + p.chargedDays, 0),
        revenue,
        cost,
        grossProfit: revenue - cost,
        /** Planned cost estimated from rate-card margins for positions with no pay figures. */
        estimatedCost: r.health.teamEstimatedCost,
        withoutPay: r.health.teamWithoutPay,
        /** Cost of days not charged to the client, at each position's day cost. */
        ...(seesPay ? { uncharged: r.team.positions.reduce((s, p) => s + (p.days - p.chargedDays) * p.dayCost, 0) } : {}),
      },
    };
  });

  function positionView(row: PositionRow, res: TeamPositionResult | undefined, seesPay: boolean) {
    const base = {
      id: row.id, code: row.code, area: row.area, title: row.title, employment: row.employment, roleCode: row.roleCode, tier: row.tier,
      benefitsAssumptionKey: row.benefitsAssumptionKey, bonusAssumptionKey: row.bonusAssumptionKey, bonusMonth: row.bonusMonth,
      chargedShare: Number(row.chargedShare), unchargedWindows: row.unchargedWindows, weeks: row.weeks, note: row.note, version: row.version,
      days: res?.days ?? 0, chargedDays: res?.chargedDays ?? 0, clientRate: res?.clientRate ?? 0, clientStatus: res?.clientStatus ?? '',
      revenue: res?.revenue ?? 0, firstDay: res?.firstDay ?? null, lastDay: res?.lastDay ?? null, check: res?.check ?? 'OK',
      costEstimated: res?.costEstimated ?? false, estimateMargin: res?.estimateMargin ?? 0,
      months: Object.fromEntries(Object.entries(res?.months ?? {}).map(([m, x]) => [m, seesPay ? x : { days: x.days, chargedDays: x.chargedDays, revenue: x.revenue }])),
    };
    if (!seesPay) return base;
    return {
      ...base,
      annualSalary: Number(row.annualSalary), dayCost: Number(row.dayCost),
      loadedDayCost: res?.dayCost ?? 0, bonus: res?.bonus ?? 0, paidBonusMonth: res?.bonusMonth ?? null, cost: res?.cost ?? 0, actualCost: res?.actualCost ?? 0,
    };
  }

  async function manager(req: Parameters<typeof principalFor>[1], programId: string) {
    const who = await principalFor(db, req, programId);
    if (!can(who, 'team.manage')) throw forbidden();
    return who;
  }

  app.patch('/programs/:programId/team/settings', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const { version, daysPerWeek, workingDaysPerYear } = teamSettingsSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const [before] = await tx.select().from(programs).where(eq(programs.id, programId));
      const [after] = await tx
        .update(programs)
        .set({ teamDaysPerWeek: String(daysPerWeek), teamWorkingDaysPerYear: String(workingDaysPerYear), version: sql`${programs.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(programs.id, programId), eq(programs.version, version), isNull(programs.deletedAt)))
        .returning();
      if (!after) throw stale('program');
      await audit(tx as Db, {
        programId, actorId: who.userId, entity: 'program', entityId: programId, action: 'update',
        before: { teamDaysPerWeek: before?.teamDaysPerWeek, teamWorkingDaysPerYear: before?.teamWorkingDaysPerYear },
        after: { teamDaysPerWeek: after.teamDaysPerWeek, teamWorkingDaysPerYear: after.teamWorkingDaysPerYear },
      });
      return { daysPerWeek: Number(after.teamDaysPerWeek), workingDaysPerYear: Number(after.teamWorkingDaysPerYear), version: after.version };
    });
  });

  app.post('/programs/:programId/team/positions', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const b = teamPositionCreateSchema.parse(req.body);
    await checkRefs(programId, b);
    const [dup] = await db.select({ id: teamPositions.id }).from(teamPositions).where(and(eq(teamPositions.programId, programId), eq(teamPositions.code, b.code), isNull(teamPositions.deletedAt)));
    if (dup) throw conflict(`A position with code ${b.code} already exists`);
    const [{ n }] = (await db.select({ n: sql<number>`coalesce(max(${teamPositions.sortOrder}), 0)::int` }).from(teamPositions).where(eq(teamPositions.programId, programId))) as [{ n: number }];
    const created = await db.transaction(async (tx) => {
      const [p] = await tx.insert(teamPositions).values({ ...(toColumns(b) as typeof teamPositions.$inferInsert), programId, sortOrder: n + 1, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_position', entityId: p!.id, action: 'create', after: businessFields(p!) });
      return p!;
    });
    reply.status(201);
    return { id: created.id, code: created.code, version: created.version };
  });

  /**
   * Reads a staffing sheet laid out as a weekly headcount grid. Nothing is
   * saved: the screen shows what was found and posts the positions to keep.
   * Body: the .xlsx or .csv file. Query: fileName.
   */
  app.post('/programs/:programId/team/import/preview', { bodyLimit: 25 * 1024 * 1024 }, async (req) => {
    const { programId } = req.params as { programId: string };
    await manager(req, programId);
    const body = req.body;
    const fileName = String((req.query as { fileName?: string }).fileName ?? 'team.xlsx').slice(0, 255);
    if (!Buffer.isBuffer(body) || body.length === 0) throw badRequest('Send the file as the request body');
    const csv = req.headers['content-type']?.startsWith('text/csv') || /\.csv$/i.test(fileName);
    const sheets = csv ? readCsv(body, fileName) : await readWorkbook(body, fileName);
    return { fileName, sheets: sheets.map(readTeamSheet) };
  });

  /** Adds several positions in one step, all or nothing. */
  app.post('/programs/:programId/team/positions/bulk', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const { positions } = teamPositionBulkSchema.parse(req.body);
    const codes = positions.map((p) => p.code);
    if (new Set(codes).size !== codes.length) throw badRequest('Position codes must be unique');
    for (const p of positions) await checkRefs(programId, p);
    const existing = await db.select({ code: teamPositions.code }).from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    const taken = codes.filter((c) => existing.some((e) => e.code === c));
    if (taken.length) throw conflict(`These codes already exist: ${taken.join(', ')}`);
    const [{ n }] = (await db.select({ n: sql<number>`coalesce(max(${teamPositions.sortOrder}), 0)::int` }).from(teamPositions).where(eq(teamPositions.programId, programId))) as [{ n: number }];
    const created = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(teamPositions)
        .values(positions.map((p, i) => ({ ...(toColumns(p) as typeof teamPositions.$inferInsert), programId, sortOrder: n + 1 + i, createdBy: who.userId, updatedBy: who.userId })))
        .returning();
      for (const r of rows) await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_position', entityId: r.id, action: 'create', after: businessFields(r) });
      return rows;
    });
    reply.status(201);
    return { created: created.length };
  });

  app.patch('/programs/:programId/team/positions/:positionId', async (req) => {
    const { programId, positionId } = req.params as { programId: string; positionId: string };
    const who = await manager(req, programId);
    const { version, ...changes } = teamPositionUpdateSchema.parse(req.body);
    await checkRefs(programId, changes);
    const [before] = await db.select().from(teamPositions).where(and(eq(teamPositions.id, positionId), eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    if (!before) throw notFound('Position not found');
    if (changes.code && changes.code !== before.code) {
      const [dup] = await db.select({ id: teamPositions.id }).from(teamPositions).where(and(eq(teamPositions.programId, programId), eq(teamPositions.code, changes.code), isNull(teamPositions.deletedAt)));
      if (dup) throw conflict(`A position with code ${changes.code} already exists`);
    }
    return db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPositions)
        .set({ ...toColumns(changes), version: sql`${teamPositions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(teamPositions.id, positionId), eq(teamPositions.version, version)))
        .returning();
      if (!a) throw stale('position');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_position', entityId: positionId, action: 'update', before: businessFields(before), after: businessFields(a) });
      return { id: a.id, code: a.code, version: a.version };
    });
  });

  app.delete('/programs/:programId/team/positions/:positionId', async (req) => {
    const { programId, positionId } = req.params as { programId: string; positionId: string };
    const who = await manager(req, programId);
    const { reason, version } = deleteSchema.parse(req.body);
    const [actual] = await db.select({ id: teamActuals.id }).from(teamActuals).where(and(eq(teamActuals.positionId, positionId), isNull(teamActuals.deletedAt))).limit(1);
    if (actual) throw conflict('This position has actuals recorded. Remove them first, or set its future headcount to zero.');
    await db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPositions)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${teamPositions.version} + 1` })
        .where(and(eq(teamPositions.id, positionId), eq(teamPositions.programId, programId), eq(teamPositions.version, version), isNull(teamPositions.deletedAt)))
        .returning();
      if (!a) throw stale('position');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_position', entityId: positionId, action: 'delete', after: { reason } });
    });
    return { ok: true };
  });

  // --------------------------------------------------------------- actuals

  app.get('/programs/:programId/team/actuals', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'pay.view')) throw forbidden();
    const rows = await db
      .select({ id: teamActuals.id, positionId: teamActuals.positionId, code: teamPositions.code, title: teamPositions.title, month: teamActuals.month, days: teamActuals.days, cost: teamActuals.cost, source: teamActuals.source, version: teamActuals.version })
      .from(teamActuals)
      .innerJoin(teamPositions, eq(teamPositions.id, teamActuals.positionId))
      .where(and(eq(teamActuals.programId, programId), isNull(teamActuals.deletedAt)))
      .orderBy(asc(teamActuals.month), asc(teamPositions.code));
    return rows.map((a) => ({ ...a, days: Number(a.days), cost: Number(a.cost) }));
  });

  /** Records a month's actual for a position, replacing any earlier figure for that month. */
  app.post('/programs/:programId/team/actuals', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    if (!can(who, 'pay.view')) throw forbidden();
    const b = teamActualSchema.parse(req.body);
    const [pos] = await db.select({ id: teamPositions.id }).from(teamPositions).where(and(eq(teamPositions.id, b.positionId), eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    if (!pos) throw badRequest('Unknown position');
    return db.transaction(async (tx) => {
      const [before] = await tx.select().from(teamActuals).where(and(eq(teamActuals.positionId, b.positionId), eq(teamActuals.month, b.month), isNull(teamActuals.deletedAt)));
      if (before) {
        const [a] = await tx
          .update(teamActuals)
          .set({ days: String(b.days), cost: String(b.cost), source: b.source, version: sql`${teamActuals.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
          .where(eq(teamActuals.id, before.id))
          .returning();
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_actual', entityId: a!.id, action: 'update', before: businessFields(before), after: businessFields(a!) });
        return { id: a!.id, version: a!.version };
      }
      const [a] = await tx
        .insert(teamActuals)
        .values({ programId, positionId: b.positionId, month: b.month, days: String(b.days), cost: String(b.cost), source: b.source, createdBy: who.userId, updatedBy: who.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_actual', entityId: a!.id, action: 'create', after: businessFields(a!) });
      return { id: a!.id, version: a!.version };
    });
  });

  app.delete('/programs/:programId/team/actuals/:actualId', async (req) => {
    const { programId, actualId } = req.params as { programId: string; actualId: string };
    const who = await manager(req, programId);
    const { reason, version } = deleteSchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamActuals)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${teamActuals.version} + 1` })
        .where(and(eq(teamActuals.id, actualId), eq(teamActuals.programId, programId), eq(teamActuals.version, version), isNull(teamActuals.deletedAt)))
        .returning();
      if (!a) throw stale('actual');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_actual', entityId: actualId, action: 'delete', after: { reason } });
    });
    return { ok: true };
  });
}

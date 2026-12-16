// The program team plan: positions with a weekly headcount, a pay basis and
// a charge rule, priced by the engine into one line per workstream.
//
// Reading needs costs.view. Individual pay (salary, day cost, bonus and any
// per-position or per-workstream cost) needs pay.view; without it the plan
// shows headcount, days, charge rules and revenue, plus the team's total cost.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { can, deleteSchema, teamActualSchema, teamOneTimeEntrySchema, teamOneTimeRuleCreateSchema, teamOneTimeRuleUpdateSchema, teamDepartureSchema, teamPersonCreateSchema, teamPersonUpdateSchema, teamPositionBulkSchema, teamPositionCreateSchema, teamPositionUpdateSchema, teamSettingsSchema } from '@rolling-forecast/domain';
import { addMissingWeeks, calculateProgram, matchPlanToPeople, type TeamOneTimeCost, type TeamPersonResult, type TeamPositionResult, type TeamResult } from '@rolling-forecast/engine';
import { z } from 'zod';
import { checkAssumptionPick, checkAssumptionPicks, oneTimeUse } from '../assumptions.js';
import { audit, businessFields } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { catalogItems, programs, teamActuals, teamOneTimeEntries, teamOneTimeRules, teamPeople, teamPositions } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { readCsv } from '../imports/csv.js';
import { readTeamSheet } from '../imports/team-sheet.js';
import { readWorkbook } from '../imports/workbook.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';

type PositionRow = typeof teamPositions.$inferSelect;
type PersonRow = typeof teamPeople.$inferSelect;
type RuleRow = typeof teamOneTimeRules.$inferSelect;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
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
  /** Checks references a position makes: its charge-out role, and benefits and bonus assumptions whose purpose is Team cost rate. */
  async function checkRefs(programId: string, b: PositionInput, current?: { roleCode: string; benefitsAssumptionKey: string; bonusAssumptionKey: string }) {
    // A retired item stays on the positions that have it and is not picked for others.
    if (b.roleCode && b.roleCode !== current?.roleCode) {
      const items = await db.select({ code: catalogItems.code, retiredAt: catalogItems.retiredAt }).from(catalogItems).where(and(eq(catalogItems.programId, programId), eq(catalogItems.code, b.roleCode), isNull(catalogItems.deletedAt)));
      if (!items.length) throw badRequest(`Unknown catalog item "${b.roleCode}"`);
      if (items[0]!.retiredAt) throw badRequest(`${b.roleCode} is a retired item. Restore it on the Rate cards screen to use it on a position.`);
    }
    await checkAssumptionPicks(db, programId, [
      { key: b.benefitsAssumptionKey, use: 'teamRate', current: current?.benefitsAssumptionKey },
      { key: b.bonusAssumptionKey, use: 'teamRate', current: current?.bonusAssumptionKey },
    ]);
  }

  app.get('/programs/:programId/team', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view')) throw forbidden();
    const seesPay = can(who, 'pay.view');
    const set = (req.query as { set?: string }).set === 'preview' ? 'preview' : 'active';
    const [input, rows, [program], peopleRows, ruleRows] = await Promise.all([
      loadProgramInput(db, programId, set),
      db.select().from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt))).orderBy(asc(teamPositions.sortOrder), asc(teamPositions.code)),
      db.select({ version: programs.version, daysPerWeek: programs.teamDaysPerWeek, workingDaysPerYear: programs.teamWorkingDaysPerYear, timeToFillWeeks: programs.teamTimeToFillWeeks, asOfDate: programs.asOfDate }).from(programs).where(eq(programs.id, programId)),
      livePeople(programId),
      liveRules(programId),
    ]);
    const r = calculateProgram(input);
    const resultOf = new Map(r.team.positions.map((p) => [p.id, p]));
    const seesPeople = can(who, 'team.people.view');

    const positions = rows.map((row) => ({
      ...positionView(row, resultOf.get(row.code), seesPay),
      ...(seesPeople ? { people: peopleView(peopleRows.filter((x) => x.positionId === row.id), resultOf.get(row.code), seesPay) } : {}),
    }));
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
      settings: { daysPerWeek: Number(program!.daysPerWeek), workingDaysPerYear: Number(program!.workingDaysPerYear), timeToFillWeeks: Number(program!.timeToFillWeeks), version: program!.version },
      asOfDate: program!.asOfDate,
      canManage: can(who, 'team.manage'),
      canStaff: can(who, 'team.staff'),
      canSeePeople: seesPeople,
      canSeePay: seesPay,
      positions,
      areas,
      oneTime: oneTimeView(ruleRows, r.team),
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
        earnedRevenue: r.team.positions.reduce((s, p) => s + p.earnedRevenue, 0),
        firmRevenue: r.team.positions.reduce((s, p) => s + p.firmRevenue, 0),
        unfilledRevenue: r.team.positions.reduce((s, p) => s + p.unfilledRevenue, 0),
        /** Revenue the plan would have earned in seats left empty. */
        gapRevenue: r.team.positions.reduce((s, p) => s + p.gapRevenue, 0),
        seatsLate: r.health.teamSeatsLate,
        offPlan: r.health.teamOffPlan,
        /** Cost of days not charged to the client, at each position's day cost. */
        ...(seesPay ? { uncharged: r.team.positions.reduce((s, p) => s + (p.days - p.chargedDays) * p.dayCost, 0) } : {}),
        oneTimeCost: r.team.oneTime.reduce((s, o) => s + o.amount, 0),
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
      earnedRevenue: res?.earnedRevenue ?? 0, firmRevenue: res?.firmRevenue ?? 0, unfilledRevenue: res?.unfilledRevenue ?? 0,
      gapDays: res?.gapDays ?? 0, gapRevenue: res?.gapRevenue ?? 0, unbilledDays: res?.unbilledDays ?? 0, unbilledSpans: res?.unbilledSpans ?? [], openSeatsFrom: row.openSeatsFrom,
      seats: res?.seats ?? null, opening: res?.opening ?? null,
      costEstimated: res?.costEstimated ?? false, estimateMargin: res?.estimateMargin ?? 0,
      months: Object.fromEntries(Object.entries(res?.months ?? {}).map(([m, x]) => [m, seesPay ? x : { days: x.days, chargedDays: x.chargedDays, unfilledChargedDays: x.unfilledChargedDays, revenue: x.revenue }])),
    };
    if (!seesPay) return base;
    return {
      ...base,
      annualSalary: Number(row.annualSalary), dayCost: Number(row.dayCost),
      loadedDayCost: res?.dayCost ?? 0, bonus: res?.bonus ?? 0, paidBonusMonth: res?.bonusMonth ?? null, cost: res?.cost ?? 0, actualCost: res?.actualCost ?? 0,
      oneTimeCost: res?.oneTimeCost ?? 0, openSeatHires: res?.openSeatHires ?? [],
    };
  }

  function liveRules(programId: string) {
    return db.select().from(teamOneTimeRules).where(and(eq(teamOneTimeRules.programId, programId), isNull(teamOneTimeRules.deletedAt))).orderBy(asc(teamOneTimeRules.sortOrder), asc(teamOneTimeRules.name));
  }

  /**
   * The program's one-time cost rules, with totals by rule, area and month.
   * Totals hold no individual pay, so cost roles see them as they see team cost.
   */
  function oneTimeView(rules: RuleRow[], team: TeamResult) {
    return {
      rules: rules.map((r) => {
        const rows = team.oneTime.filter((o) => o.ruleId === r.id);
        return {
          id: r.id, name: r.name, basis: r.basis, assumptionKey: r.assumptionKey, offsetMonths: r.offsetMonths, spreadMonths: r.spreadMonths,
          appliesTo: r.appliesTo, positionIds: r.positionIds as string[], everyNewPerson: r.everyNewPerson, note: r.note, version: r.version,
          total: rows.reduce((s, o) => s + o.amount, 0),
          people: team.positions.reduce((n, p) => n + p.people.filter((x) => x.oneTime.some((o) => o.ruleId === r.id)).length, 0),
          openSeats: team.positions.reduce((n, p) => n + p.openSeatHires.filter((h) => h.oneTime.some((o) => o.ruleId === r.id)).length, 0),
        };
      }),
      /** area → month → rule id → amount */
      byArea: team.oneTime.reduce<Record<string, Record<string, Record<string, number>>>>((acc, o) => {
        const m = ((acc[o.area] ??= {})[o.month] ??= {});
        m[o.ruleId] = (m[o.ruleId] ?? 0) + o.amount;
        return acc;
      }, {}),
      actual: team.oneTime.filter((o) => o.actual).reduce((s, o) => s + o.amount, 0),
    };
  }

  const oneTimeOut = (list: TeamOneTimeCost[]) => list.map((o) => ({ ruleId: o.ruleId, name: o.name, forecast: o.forecast, override: o.override, actual: o.actual, amount: o.amount, months: o.months, budget: o.budget }));

  function livePeople(programId: string) {
    return db.select().from(teamPeople).where(and(eq(teamPeople.programId, programId), isNull(teamPeople.deletedAt))).orderBy(asc(teamPeople.startDate), asc(teamPeople.name));
  }

  /** People on a position: names and dates for team.people.view; pay and cost only with pay.view. */
  function peopleView(rows: PersonRow[], res: TeamPositionResult | undefined, seesPay: boolean) {
    const resultOf = new Map((res?.people ?? []).map((x) => [x.id, x]));
    return rows.map((row) => {
      const x = resultOf.get(row.id) as TeamPersonResult | undefined;
      const base = {
        id: row.id, positionId: row.positionId, name: row.name, status: row.status, startDate: row.startDate, endDate: row.endDate,
        lastDay: x?.end ?? row.endDate, endReason: row.endReason, replacesId: row.replacesId, note: row.note, version: row.version,
        days: x?.days ?? 0, chargedDays: x?.chargedDays ?? 0, unbilledDays: x?.unbilledDays ?? 0, fte: Number(row.fte), movedIn: row.movedIn,
      };
      if (!seesPay) return base;
      return {
        ...base, annualSalary: Number(row.annualSalary), dayCost: Number(row.dayCost), benefits: row.benefits === null ? null : Number(row.benefits),
        keepBonus: row.keepBonus, payKnown: x?.payKnown ?? false, loadedDayCost: x?.dayCost ?? 0, bonus: x?.bonus ?? 0, cost: x?.cost ?? 0, actualCost: x?.actualCost ?? 0,
        oneTime: oneTimeOut(x?.oneTime ?? []), oneTimeCost: x?.oneTimeCost ?? 0,
      };
    });
  }

  async function manager(req: Parameters<typeof principalFor>[1], programId: string) {
    const who = await principalFor(db, req, programId);
    if (!can(who, 'team.manage')) throw forbidden();
    return who;
  }

  app.patch('/programs/:programId/team/settings', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const { version, daysPerWeek, workingDaysPerYear, timeToFillWeeks } = teamSettingsSchema.parse(req.body);
    return db.transaction(async (tx) => {
      const [before] = await tx.select().from(programs).where(eq(programs.id, programId));
      const [after] = await tx
        .update(programs)
        .set({
          teamDaysPerWeek: String(daysPerWeek), teamWorkingDaysPerYear: String(workingDaysPerYear),
          ...(timeToFillWeeks !== undefined ? { teamTimeToFillWeeks: String(timeToFillWeeks) } : {}),
          version: sql`${programs.version} + 1`, updatedAt: new Date(), updatedBy: who.userId,
        })
        .where(and(eq(programs.id, programId), eq(programs.version, version), isNull(programs.deletedAt)))
        .returning();
      if (!after) throw stale('program');
      await audit(tx as Db, {
        programId, actorId: who.userId, entity: 'program', entityId: programId, action: 'update',
        before: { teamDaysPerWeek: before?.teamDaysPerWeek, teamWorkingDaysPerYear: before?.teamWorkingDaysPerYear, teamTimeToFillWeeks: before?.teamTimeToFillWeeks },
        after: { teamDaysPerWeek: after.teamDaysPerWeek, teamWorkingDaysPerYear: after.teamWorkingDaysPerYear, teamTimeToFillWeeks: after.teamTimeToFillWeeks },
      });
      return { daysPerWeek: Number(after.teamDaysPerWeek), workingDaysPerYear: Number(after.teamWorkingDaysPerYear), timeToFillWeeks: Number(after.teamTimeToFillWeeks), version: after.version };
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
    const [before] = await db.select().from(teamPositions).where(and(eq(teamPositions.id, positionId), eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    if (!before) throw notFound('Position not found');
    await checkRefs(programId, changes, before);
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
    const [someone] = await db.select({ id: teamPeople.id }).from(teamPeople).where(and(eq(teamPeople.positionId, positionId), isNull(teamPeople.deletedAt))).limit(1);
    if (someone) throw conflict('This position has people on it. Remove them first, or set its future headcount to zero.');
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
      .select({
        id: teamActuals.id, positionId: teamActuals.positionId, personId: teamActuals.personId, person: teamPeople.name, code: teamPositions.code, title: teamPositions.title,
        month: teamActuals.month, days: teamActuals.days, cost: teamActuals.cost, source: teamActuals.source, version: teamActuals.version,
      })
      .from(teamActuals)
      .innerJoin(teamPositions, eq(teamPositions.id, teamActuals.positionId))
      .leftJoin(teamPeople, eq(teamPeople.id, teamActuals.personId))
      .where(and(eq(teamActuals.programId, programId), isNull(teamActuals.deletedAt)))
      .orderBy(asc(teamActuals.month), asc(teamPositions.code));
    return rows.map((a) => ({ ...a, days: Number(a.days), cost: Number(a.cost) }));
  });

  /**
   * Records a month's actual for a person (payroll) or a whole position,
   * replacing any earlier figure for the same person or position and month.
   */
  app.post('/programs/:programId/team/actuals', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await staffer(req, programId);
    if (!can(who, 'pay.view')) throw forbidden();
    const b = teamActualSchema.parse(req.body);
    const [pos] = await db.select({ id: teamPositions.id }).from(teamPositions).where(and(eq(teamPositions.id, b.positionId), eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    if (!pos) throw badRequest('Unknown position');
    if (b.personId) {
      const [person] = await db.select({ id: teamPeople.id }).from(teamPeople).where(and(eq(teamPeople.id, b.personId), eq(teamPeople.positionId, b.positionId), isNull(teamPeople.deletedAt)));
      if (!person) throw badRequest('That person is not on this position');
    }
    return db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(teamActuals)
        .where(and(eq(teamActuals.positionId, b.positionId), eq(teamActuals.month, b.month), b.personId ? eq(teamActuals.personId, b.personId) : isNull(teamActuals.personId), isNull(teamActuals.deletedAt)));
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
        .values({ programId, positionId: b.positionId, personId: b.personId, month: b.month, days: String(b.days), cost: String(b.cost), source: b.source, createdBy: who.userId, updatedBy: who.userId })
        .returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_actual', entityId: a!.id, action: 'create', after: businessFields(a!) });
      return { id: a!.id, version: a!.version };
    });
  });

  app.delete('/programs/:programId/team/actuals/:actualId', async (req) => {
    const { programId, actualId } = req.params as { programId: string; actualId: string };
    const who = await staffer(req, programId);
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

  async function staffer(req: Parameters<typeof principalFor>[1], programId: string) {
    const who = await principalFor(db, req, programId);
    if (!can(who, 'team.staff')) throw forbidden();
    return who;
  }

  // ---------------------------------------------------------------- people

  /**
   * The staffing view: positions, seats, people and open seats, with no client
   * rates, revenue or margin. For HR and anyone who may see who is in each seat.
   */
  app.get('/programs/:programId/team/staffing', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'team.people.view') && !can(who, 'team.staff')) throw forbidden();
    const seesPay = can(who, 'pay.view');
    const seesRevenue = can(who, 'costs.view');
    const [input, rows, peopleRows, [program], ruleRows] = await Promise.all([
      loadProgramInput(db, programId, 'active'),
      db.select().from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt))).orderBy(asc(teamPositions.sortOrder), asc(teamPositions.code)),
      livePeople(programId),
      db.select({ asOfDate: programs.asOfDate, timeToFillWeeks: programs.teamTimeToFillWeeks, currency: programs.currency }).from(programs).where(eq(programs.id, programId)),
      liveRules(programId),
    ]);
    const r = calculateProgram(input);
    const resultOf = new Map(r.team.positions.map((p) => [p.id, p]));
    const positions = rows.map((row) => {
      const res = resultOf.get(row.code);
      const opening = res?.opening ? { ...res.opening, weeklyRevenuePerSeat: seesRevenue ? res.opening.weeklyRevenuePerSeat : undefined } : null;
      return {
        id: row.id, code: row.code, area: row.area, title: row.title, employment: row.employment, weeks: row.weeks, openSeatsFrom: row.openSeatsFrom,
        version: row.version, seats: res?.seats ?? null, opening, gapDays: res?.gapDays ?? 0, unbilledDays: res?.unbilledDays ?? 0, unbilledSpans: res?.unbilledSpans ?? [],
        firstDay: res?.firstDay ?? null, lastDay: res?.lastDay ?? null,
        ...(seesPay
          ? {
              annualSalary: Number(row.annualSalary), dayCost: Number(row.dayCost), loadedDayCost: res?.dayCost ?? 0, costEstimated: res?.costEstimated ?? false,
              openSeatHires: (res?.openSeatHires ?? []).map((h) => ({ ...h, oneTime: oneTimeOut(h.oneTime) })),
            }
          : {}),
        people: peopleView(peopleRows.filter((x) => x.positionId === row.id), res, seesPay),
      };
    });
    const openings = positions
      .filter((p) => p.opening)
      .map((p) => ({ positionId: p.id, code: p.code, title: p.title, area: p.area, ...p.opening!, ...(seesPay ? { annualSalary: p.annualSalary, dayCost: p.dayCost, employment: p.employment } : {}) }))
      .sort((a, b) => (a.expectedFrom ?? a.neededFrom).localeCompare(b.expectedFrom ?? b.neededFrom));
    return {
      asOfDate: program!.asOfDate,
      currency: program!.currency,
      timeToFillWeeks: Number(program!.timeToFillWeeks),
      canStaff: can(who, 'team.staff'),
      canManage: can(who, 'team.manage'),
      canSeePay: seesPay,
      oneTimeRules: ruleRows.map((r) => ({ id: r.id, name: r.name, basis: r.basis })),
      positions,
      openings,
    };
  });

  async function positionOf(programId: string, positionId: string) {
    const [pos] = await db.select().from(teamPositions).where(and(eq(teamPositions.id, positionId), eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    if (!pos) throw badRequest('Unknown position');
    return pos;
  }

  async function personOf(programId: string, personId: string) {
    const [person] = await db.select().from(teamPeople).where(and(eq(teamPeople.id, personId), eq(teamPeople.programId, programId), isNull(teamPeople.deletedAt)));
    if (!person) throw notFound('Person not found');
    return person;
  }

  type PersonInput = Partial<ReturnType<typeof teamPersonCreateSchema.parse>>;
  function personColumns(b: PersonInput): Partial<typeof teamPeople.$inferInsert> {
    const { annualSalary, dayCost, benefits, fte, ...rest } = b;
    const out: Partial<typeof teamPeople.$inferInsert> = { ...rest };
    if (fte !== undefined) out.fte = String(fte);
    if (annualSalary !== undefined) out.annualSalary = String(annualSalary);
    if (dayCost !== undefined) out.dayCost = String(dayCost);
    if (benefits !== undefined) out.benefits = benefits === null ? null : String(benefits);
    return out;
  }

  /** Fills a seat: adds a person to a position. */
  app.post('/programs/:programId/team/people', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await staffer(req, programId);
    const b = teamPersonCreateSchema.parse(req.body);
    await positionOf(programId, b.positionId);
    if (b.replacesId) await personOf(programId, b.replacesId);
    const created = await db.transaction(async (tx) => {
      const [x] = await tx.insert(teamPeople).values({ ...(personColumns(b) as typeof teamPeople.$inferInsert), programId, createdBy: who.userId, updatedBy: who.userId }).returning();
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_person', entityId: x!.id, action: 'create', after: businessFields(x!) });
      return x!;
    });
    reply.status(201);
    return { id: created.id, version: created.version };
  });

  async function updatePerson(programId: string, personId: string, userId: string, version: number, changes: Partial<typeof teamPeople.$inferInsert>) {
    const before = await personOf(programId, personId);
    const start = changes.startDate ?? before.startDate;
    const end = changes.endDate === undefined ? before.endDate : changes.endDate;
    if (end && end < start) throw badRequest('The end date must be on or after the start date');
    return db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPeople)
        .set({ ...changes, version: sql`${teamPeople.version} + 1`, updatedAt: new Date(), updatedBy: userId })
        .where(and(eq(teamPeople.id, personId), eq(teamPeople.version, version), isNull(teamPeople.deletedAt)))
        .returning();
      if (!a) throw stale('person');
      await audit(tx as Db, { programId, actorId: userId, entity: 'team_person', entityId: personId, action: 'update', before: businessFields(before), after: businessFields(a) });
      return { id: a.id, version: a.version };
    });
  }

  app.patch('/programs/:programId/team/people/:personId', async (req) => {
    const { programId, personId } = req.params as { programId: string; personId: string };
    const who = await staffer(req, programId);
    const { version, ...changes } = teamPersonUpdateSchema.parse(req.body);
    if (changes.positionId) await positionOf(programId, changes.positionId);
    if (changes.replacesId) await personOf(programId, changes.replacesId);
    return updatePerson(programId, personId, who.userId, version, personColumns(changes));
  });

  /** Records that a person left: their last day and why. The seat reopens from the next day. */
  app.post('/programs/:programId/team/people/:personId/departure', async (req) => {
    const { programId, personId } = req.params as { programId: string; personId: string };
    const who = await staffer(req, programId);
    const { version, ...b } = teamDepartureSchema.parse(req.body);
    return updatePerson(programId, personId, who.userId, version, b);
  });

  app.delete('/programs/:programId/team/people/:personId', async (req) => {
    const { programId, personId } = req.params as { programId: string; personId: string };
    const who = await staffer(req, programId);
    const { reason, version } = deleteSchema.parse(req.body);
    const [actual] = await db.select({ id: teamActuals.id }).from(teamActuals).where(and(eq(teamActuals.personId, personId), isNull(teamActuals.deletedAt))).limit(1);
    if (actual) throw conflict('This person has payroll actuals recorded. Record a departure instead.');
    const [paid] = await db.select({ id: teamOneTimeEntries.id }).from(teamOneTimeEntries).where(and(eq(teamOneTimeEntries.personId, personId), isNull(teamOneTimeEntries.deletedAt), sql`${teamOneTimeEntries.actual} is not null`)).limit(1);
    if (paid) throw conflict('This person has one-time costs recorded as paid. Record a departure instead.');
    await db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPeople)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${teamPeople.version} + 1` })
        .where(and(eq(teamPeople.id, personId), eq(teamPeople.programId, programId), eq(teamPeople.version, version), isNull(teamPeople.deletedAt)))
        .returning();
      if (!a) throw stale('person');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_person', entityId: personId, action: 'delete', after: { reason } });
    });
    return { ok: true };
  });

  /** Sets when a position's open seats are expected to be filled. Staffing, not the plan. */
  app.patch('/programs/:programId/team/positions/:positionId/open-seats', async (req) => {
    const { programId, positionId } = req.params as { programId: string; positionId: string };
    const who = await staffer(req, programId);
    const { version, openSeatsFrom } = z.object({ openSeatsFrom: isoDate.nullable(), version: z.number().int() }).parse(req.body);
    const before = await positionOf(programId, positionId);
    return db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPositions)
        .set({ openSeatsFrom, version: sql`${teamPositions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(teamPositions.id, positionId), eq(teamPositions.version, version)))
        .returning();
      if (!a) throw stale('position');
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_position', entityId: positionId, action: 'update', before: { openSeatsFrom: before.openSeatsFrom }, after: { openSeatsFrom } });
      return { id: a.id, version: a.version };
    });
  });

  /**
   * Brings the plan up to the people working. Never lowers a week.
   * - charge: true (default) raises every week to the people working, so those days are billed.
   * - charge: false records days in weeks the plan left empty as deliberately not charged: it adds
   *   those weeks at the people working and an uncharged window over each run of such days, so
   *   they cost money but earn nothing and are no longer flagged. Weeks already planned are kept.
   */
  app.post('/programs/:programId/team/positions/:positionId/match-people', async (req) => {
    const { programId, positionId } = req.params as { programId: string; positionId: string };
    const who = await manager(req, programId);
    const { version, charge } = z.object({ version: z.number().int(), charge: z.boolean().default(true) }).parse(req.body);
    const [before, [program], people] = await Promise.all([
      positionOf(programId, positionId),
      db.select({ daysPerWeek: programs.teamDaysPerWeek }).from(programs).where(eq(programs.id, programId)),
      db.select().from(teamPeople).where(and(eq(teamPeople.positionId, positionId), isNull(teamPeople.deletedAt))),
    ]);
    const spans = people.map((x) => ({ start: x.startDate, end: x.endDate }));
    const daysPerWeek = Number(program!.daysPerWeek);
    let weeks: Record<string, number>;
    let unchargedWindows = before.unchargedWindows as { from: string; to: string }[];
    if (charge) weeks = matchPlanToPeople(before.weeks as Record<string, number>, spans, daysPerWeek);
    else {
      const r = calculateProgram(await loadProgramInput(db, programId, 'active'));
      const unplanned = (r.team.positions.find((p) => p.id === before.code)?.unbilledSpans ?? []).filter((x) => x.kind === 'unplanned');
      if (!unplanned.length) throw badRequest('No days fall in weeks the plan leaves empty.');
      weeks = addMissingWeeks(before.weeks as Record<string, number>, spans, daysPerWeek);
      unchargedWindows = [...unchargedWindows, ...unplanned.map((x) => ({ from: x.from, to: x.to }))].sort((a, b) => a.from.localeCompare(b.from));
      if (unchargedWindows.length > 50) throw badRequest('This would give the position more than 50 uncharged windows. Merge some first.');
    }
    return db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPositions)
        .set({ weeks, unchargedWindows, version: sql`${teamPositions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(teamPositions.id, positionId), eq(teamPositions.version, version), isNull(teamPositions.deletedAt)))
        .returning();
      if (!a) throw stale('position');
      await audit(tx as Db, {
        programId, actorId: who.userId, entity: 'team_position', entityId: positionId, action: 'update',
        before: { weeks: before.weeks, unchargedWindows: before.unchargedWindows }, after: { weeks, unchargedWindows },
      });
      return { id: a.id, version: a.version, weeks, unchargedWindows };
    });
  });

  // ---------------------------------------------------------------- one-time costs

  /**
   * A one-time cost names a live assumption: a Team cost rate when it is a
   * share of salary, a Unit cost when it is an amount per person.
   */
  async function checkRule(programId: string, b: { basis?: string; assumptionKey?: string; positionIds?: string[] }, current?: { basis: string; assumptionKey: string }) {
    const basis = b.basis ?? current?.basis;
    const key = b.assumptionKey ?? current?.assumptionKey;
    // Changing the basis changes what the assumption has to be, so the one in place is checked again.
    if (basis && key) await checkAssumptionPick(db, programId, key, oneTimeUse(basis), current && basis === current.basis ? current.assumptionKey : undefined);
    if (b.positionIds?.length) {
      const found = await db.select({ id: teamPositions.id }).from(teamPositions).where(and(eq(teamPositions.programId, programId), inArray(teamPositions.id, b.positionIds), isNull(teamPositions.deletedAt)));
      if (found.length !== new Set(b.positionIds).size) throw badRequest('Unknown position');
    }
  }

  async function ruleOf(programId: string, ruleId: string) {
    const [r] = await db.select().from(teamOneTimeRules).where(and(eq(teamOneTimeRules.id, ruleId), eq(teamOneTimeRules.programId, programId), isNull(teamOneTimeRules.deletedAt)));
    if (!r) throw notFound('One-time cost not found');
    return r;
  }

  const nameTaken = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code === '23505' || (e as { cause?: { code?: string } })?.cause?.code === '23505';

  app.post('/programs/:programId/team/one-time-rules', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const b = teamOneTimeRuleCreateSchema.parse(req.body);
    await checkRule(programId, b);
    const created = await db
      .transaction(async (tx) => {
        const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(teamOneTimeRules).where(eq(teamOneTimeRules.programId, programId))) as [{ n: number }];
        const [r] = await tx.insert(teamOneTimeRules).values({ ...b, programId, sortOrder: n, createdBy: who.userId, updatedBy: who.userId }).returning();
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_one_time_rule', entityId: r!.id, action: 'create', after: businessFields(r!) });
        return r!;
      })
      .catch((e) => {
        if (nameTaken(e)) throw conflict(`A one-time cost named "${b.name}" already exists.`);
        throw e;
      });
    reply.status(201);
    return { id: created.id, version: created.version };
  });

  app.patch('/programs/:programId/team/one-time-rules/:ruleId', async (req) => {
    const { programId, ruleId } = req.params as { programId: string; ruleId: string };
    const who = await manager(req, programId);
    const { version, ...changes } = teamOneTimeRuleUpdateSchema.parse(req.body);
    const before = await ruleOf(programId, ruleId);
    await checkRule(programId, changes, before);
    if ((changes.appliesTo ?? before.appliesTo) === 'Positions' && !(changes.positionIds ?? (before.positionIds as string[])).length) throw badRequest('Pick at least one position');
    return db
      .transaction(async (tx) => {
        const [a] = await tx
          .update(teamOneTimeRules)
          .set({ ...changes, version: sql`${teamOneTimeRules.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
          .where(and(eq(teamOneTimeRules.id, ruleId), eq(teamOneTimeRules.version, version), isNull(teamOneTimeRules.deletedAt)))
          .returning();
        if (!a) throw stale('one-time cost');
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_one_time_rule', entityId: ruleId, action: 'update', before: businessFields(before), after: businessFields(a) });
        return { id: a.id, version: a.version };
      })
      .catch((e) => {
        if (nameTaken(e)) throw conflict(`A one-time cost named "${changes.name}" already exists.`);
        throw e;
      });
  });

  app.delete('/programs/:programId/team/one-time-rules/:ruleId', async (req) => {
    const { programId, ruleId } = req.params as { programId: string; ruleId: string };
    const who = await manager(req, programId);
    const { reason, version } = deleteSchema.parse(req.body);
    await ruleOf(programId, ruleId);
    const [paid] = await db.select({ id: teamOneTimeEntries.id }).from(teamOneTimeEntries).where(and(eq(teamOneTimeEntries.ruleId, ruleId), isNull(teamOneTimeEntries.deletedAt), sql`${teamOneTimeEntries.actual} is not null`)).limit(1);
    if (paid) throw conflict('Amounts have been recorded as paid against this cost, so it can’t be removed. Set it to apply to picked positions instead.');
    await db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamOneTimeRules)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${teamOneTimeRules.version} + 1` })
        .where(and(eq(teamOneTimeRules.id, ruleId), eq(teamOneTimeRules.version, version), isNull(teamOneTimeRules.deletedAt)))
        .returning();
      if (!a) throw stale('one-time cost');
      await tx.update(teamOneTimeEntries).set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason }).where(and(eq(teamOneTimeEntries.ruleId, ruleId), isNull(teamOneTimeEntries.deletedAt)));
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_one_time_rule', entityId: ruleId, action: 'delete', after: { reason } });
    });
    return { ok: true };
  });

  /**
   * Sets a person's own amount for a one-time cost: an override of the
   * forecast, and the amount actually paid. Both empty = back to the rule.
   */
  app.post('/programs/:programId/team/people/:personId/one-time/:ruleId', async (req) => {
    const { programId, personId, ruleId } = req.params as { programId: string; personId: string; ruleId: string };
    const who = await staffer(req, programId);
    const b = teamOneTimeEntrySchema.parse(req.body);
    await Promise.all([personOf(programId, personId), ruleOf(programId, ruleId)]);
    return db.transaction(async (tx) => {
      const [before] = await tx.select().from(teamOneTimeEntries).where(and(eq(teamOneTimeEntries.personId, personId), eq(teamOneTimeEntries.ruleId, ruleId), isNull(teamOneTimeEntries.deletedAt)));
      const values = { amount: b.amount === null ? null : String(b.amount), actual: b.actual === null ? null : String(b.actual), actualMonth: b.actual === null ? null : b.actualMonth, note: b.note };
      if (b.amount === null && b.actual === null) {
        if (before) {
          await tx.update(teamOneTimeEntries).set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: 'Back to the forecast' }).where(eq(teamOneTimeEntries.id, before.id));
          await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_one_time_entry', entityId: before.id, action: 'delete', before: businessFields(before) });
        }
        return { ok: true };
      }
      if (before) {
        const [a] = await tx.update(teamOneTimeEntries).set({ ...values, version: sql`${teamOneTimeEntries.version} + 1`, updatedAt: new Date(), updatedBy: who.userId }).where(eq(teamOneTimeEntries.id, before.id)).returning();
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_one_time_entry', entityId: before.id, action: 'update', before: businessFields(before), after: businessFields(a!) });
      } else {
        const [a] = await tx.insert(teamOneTimeEntries).values({ ...values, programId, personId, ruleId, createdBy: who.userId, updatedBy: who.userId }).returning();
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_one_time_entry', entityId: a!.id, action: 'create', after: businessFields(a!) });
      }
      return { ok: true };
    });
  });
}

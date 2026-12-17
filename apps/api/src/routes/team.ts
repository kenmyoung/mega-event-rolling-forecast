// The program team plan: positions with a weekly headcount, a pay basis and
// a charge rule, priced by the engine into one line per workstream.
//
// Reading needs costs.view. Individual pay (salary, day cost, bonus and any
// per-position or per-workstream cost) needs pay.view; without it the plan
// shows headcount, days, charge rules and revenue, plus the team's total cost.
//
// A position links to a value of the Workstreams list, to its charge-out role
// (a catalog item priced as Labor) and to its benefits and bonus assumptions.
// Its code is given by the app. Each workstream's team has one tier, moved by
// the same steps a forecast line takes; while it is approved with no revision
// open, what the client approved is locked.

import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  afterTeamStep,
  can,
  deleteSchema,
  LIST_LABELS,
  positionCode,
  positionCodeNumber,
  TEAM_STEP_LABEL,
  TEAM_STEP_RIGHT,
  TEAM_STEPS,
  teamActualSchema,
  teamDepartureSchema,
  teamHeld,
  teamLocked,
  teamMoveSchema,
  teamOneTimeEntrySchema,
  teamOneTimeRuleCreateSchema,
  teamOneTimeRuleUpdateSchema,
  teamPeopleBulkSchema,
  teamPersonCreateSchema,
  teamPersonUpdateSchema,
  teamPositionBulkSchema,
  teamPositionCreateSchema,
  teamPositionUpdateSchema,
  teamSettingsSchema,
  teamStepProblem,
  teamSteps,
  teamStepSchema,
  type Principal,
  type TeamStep,
} from '@rolling-forecast/domain';
import { addMissingWeeks, calculateProgram, matchPlanToPeople, type LineResult, type TeamOneTimeCost, type TeamPersonResult, type TeamPositionResult, type TeamResult } from '@rolling-forecast/engine';
import { z } from 'zod';
import { checkAssumptionPick, checkAssumptionPicks, oneTimeUse } from '../assumptions.js';
import { audit, businessFields, type AuditAction } from '../audit.js';
import { principalFor } from '../auth.js';
import type { Db } from '../db/client.js';
import { assumptionDefs, catalogItems, programs, referenceItems, teamActuals, teamOneTimeEntries, teamOneTimeRulePositions, teamOneTimeRules, teamPeople, teamPositions, teamWorkstreams } from '../db/schema.js';
import { loadProgramInput } from '../forecast/input.js';
import { readTeamData, readTeams, teamState, type ApprovedPosition, type TeamRow } from '../forecast/team-data.js';
import { readCsv } from '../imports/csv.js';
import { readTeamSheet } from '../imports/team-sheet.js';
import { readWorkbook } from '../imports/workbook.js';
import { conflict, forbidden, HttpError, notFound } from '../http.js';
import { assumptionIdFor, checkListPick } from '../rates/catalog.js';

type PositionRow = typeof teamPositions.$inferSelect;
type PersonRow = typeof teamPeople.$inferSelect;
type RuleRow = typeof teamOneTimeRules.$inferSelect;
type TeamData = Awaited<ReturnType<typeof readTeamData>>;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const badRequest = (m: string) => new HttpError(400, m);
const stale = (what: string) => conflict(`This ${what} was changed by someone else. Reload and try again.`);
const duplicate = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code === '23505' || (e as { cause?: { code?: string } })?.cause?.code === '23505';
const listKey = (v: string) => v.trim().toLowerCase();
const STEP_AUDIT: Record<TeamStep, AuditAction> = { ready: 'team_ready', unready: 'team_unready', submit: 'team_submit', approve: 'team_approve', revise: 'team_revise' };

/** Objects compared by their content, keys in any order. */
const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, canonical(x)])) : v;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

type PositionInput = Partial<Omit<ReturnType<typeof teamPositionCreateSchema.parse>, 'benefitsAssumptionKey' | 'bonusAssumptionKey'>>;

function toColumns(b: PositionInput): Partial<typeof teamPositions.$inferInsert> {
  const { annualSalary, dayCost, chargedShare, ...rest } = b;
  const out: Partial<typeof teamPositions.$inferInsert> = { ...rest };
  if (annualSalary !== undefined) out.annualSalary = String(annualSalary);
  if (dayCost !== undefined) out.dayCost = String(dayCost);
  if (chargedShare !== undefined) out.chargedShare = String(chargedShare);
  return out;
}

/** What the client approves on a position, as the forecast keeps it during a revision. */
const approvedOf = (p: PositionRow): ApprovedPosition => ({
  weeks: p.weeks as Record<string, number>,
  roleItemId: p.roleItemId,
  chargedShare: Number(p.chargedShare),
  unchargedWindows: p.unchargedWindows as ApprovedPosition['unchargedWindows'],
});

/** The next codes the app gives a program's positions. Codes are never reused, so deleted positions count too. */
async function nextPositionCodes(tx: Db, programId: string, n: number): Promise<string[]> {
  // One program's positions are numbered one at a time.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`position-codes:${programId}`}))`);
  const taken = await tx.select({ code: teamPositions.code }).from(teamPositions).where(eq(teamPositions.programId, programId));
  const top = taken.reduce((m, r) => Math.max(m, positionCodeNumber(r.code)), 0);
  return Array.from({ length: n }, (_, i) => positionCode(top + 1 + i));
}

/** The workstream's team, added at Allowance the first time a position joins it. Run inside a transaction. */
async function ensureTeam(tx: Db, programId: string, workstreamId: string, userId: string): Promise<TeamRow> {
  const find = () => tx.select().from(teamWorkstreams).where(and(eq(teamWorkstreams.programId, programId), eq(teamWorkstreams.workstreamId, workstreamId), isNull(teamWorkstreams.deletedAt)));
  const [found] = await find();
  if (found) return found;
  await tx.insert(teamWorkstreams).values({ programId, workstreamId, createdBy: userId, updatedBy: userId }).onConflictDoNothing();
  return (await find())[0]!;
}

export function teamRoutes(app: FastifyInstance, db: Db) {
  /**
   * Checks the links a position makes: its workstream, its charge-out role (a
   * live catalog item priced as Labor) and its benefits and bonus assumptions
   * (purpose Team cost rate). What the position already has always passes, so
   * a retired value stays on the positions that have it.
   */
  async function checkRefs(
    programId: string,
    b: { workstreamId?: string; roleItemId?: string | null; benefitsAssumptionKey?: string; bonusAssumptionKey?: string },
    current?: { workstreamId: string; roleItemId: string | null; benefitsAssumptionKey: string; bonusAssumptionKey: string },
  ) {
    await checkListPick(db, programId, 'workstream', b.workstreamId, current?.workstreamId);
    if (b.roleItemId && b.roleItemId !== current?.roleItemId) {
      const [item] = await db
        .select({ code: catalogItems.code, retiredAt: catalogItems.retiredAt, pricing: catalogItems.pricing })
        .from(catalogItems)
        .where(and(eq(catalogItems.programId, programId), eq(catalogItems.id, b.roleItemId), isNull(catalogItems.deletedAt)));
      if (!item) throw badRequest('That charge-out role is not in the catalog');
      if (item.retiredAt) throw badRequest(`${item.code} is a retired item. Restore it on the Rate cards screen to use it on a position.`);
      if (item.pricing !== 'Labor') throw badRequest(`${item.code} is priced per ${item.pricing === 'Rental' ? 'rental' : 'unit'}. A charge-out role is an item priced as Labor.`);
    }
    await checkAssumptionPicks(db, programId, [
      { key: b.benefitsAssumptionKey, use: 'teamRate', current: current?.benefitsAssumptionKey },
      { key: b.bonusAssumptionKey, use: 'teamRate', current: current?.bonusAssumptionKey },
    ]);
  }

  /** A position with the keys of the assumptions it links to, as the wire carries them. */
  async function livePosition(programId: string, positionId: string) {
    const [pos] = await db.select().from(teamPositions).where(and(eq(teamPositions.id, positionId), eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    if (!pos) throw notFound('Position not found');
    const [benefitsKey, bonusKey] = await Promise.all([keyFor(pos.benefitsAssumptionId), keyFor(pos.bonusAssumptionId)]);
    return { ...pos, benefitsAssumptionKey: benefitsKey, bonusAssumptionKey: bonusKey };
  }
  async function keyFor(id: string | null) {
    if (!id) return '';
    const [d] = await db.select({ key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.id, id));
    return d?.key ?? '';
  }

  async function teamOf(programId: string, workstreamId: string) {
    return (await readTeams(db, programId)).get(workstreamId);
  }

  app.get('/programs/:programId/team', async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await principalFor(db, req, programId);
    if (!can(who, 'costs.view')) throw forbidden();
    const seesPay = can(who, 'pay.view');
    const set = (req.query as { set?: string }).set === 'preview' ? 'preview' : 'active';
    const [input, data, [program]] = await Promise.all([
      loadProgramInput(db, programId, set),
      readTeamData(db, programId),
      db.select({ version: programs.version, daysPerWeek: programs.teamDaysPerWeek, workingDaysPerYear: programs.teamWorkingDaysPerYear, timeToFillWeeks: programs.teamTimeToFillWeeks, asOfDate: programs.asOfDate }).from(programs).where(eq(programs.id, programId)),
    ]);
    const rows = data.positions;
    const r = calculateProgram(input);
    const resultOf = new Map(r.team.positions.map((p) => [p.id, p]));
    const seesPeople = can(who, 'team.people.view');

    const positions = rows.map((row) => ({
      ...positionView(row, resultOf.get(row.code), seesPay, data),
      ...(seesPeople ? { people: peopleView(data.people.filter((x) => x.positionId === row.id), resultOf.get(row.code), seesPay) } : {}),
    }));
    // One entry per workstream with positions, or with client invoices on its team.
    const invoicedTeams = new Set(r.team.lines.filter((l) => l.invoiced).map((l) => l.workstream));
    const workstreamIds = [...new Set([...rows.map((p) => p.workstreamId), ...[...data.teams.values()].filter((t) => invoicedTeams.has(data.workstreamOf.get(t.workstreamId) ?? '')).map((t) => t.workstreamId)])];
    const areas = workstreamIds.map((workstreamId) => {
      const area = data.workstreamOf.get(workstreamId) ?? '';
      const line = r.team.lines.find((l) => l.workstream === area);
      const ps = r.team.positions.filter((p) => p.area === area);
      return {
        area,
        ...teamView(data.teams.get(workstreamId), workstreamId, rows.filter((p) => p.workstreamId === workstreamId).length, who, line),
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
      canAddWorkstreams: can(who, 'reference.manage'),
      positions,
      areas,
      oneTime: oneTimeView(data.rules, r.team, data),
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
        invoiced: r.team.lines.reduce((s, l) => s + l.invoiced, 0),
      },
    };
  });

  /** A workstream's team: its tier, the steps the reader may take, and what the client has been invoiced. */
  function teamView(t: TeamRow | undefined, workstreamId: string, positions: number, who: Principal, line: LineResult | undefined) {
    const state = teamState(t);
    return {
      workstreamId,
      teamId: t?.id ?? null,
      tier: state.tier,
      revision: state.revision,
      version: t?.version ?? 0,
      steps: t ? teamSteps({ ...state, positions }).filter((step) => can(who, TEAM_STEP_RIGHT[step])).map((step) => ({ step, label: TEAM_STEP_LABEL[step] })) : [],
      locked: teamLocked(state),
      held: teamHeld(state),
      invoiced: line?.invoiced ?? 0,
      invoicedAboveRevenue: !!line && line.invoiced > line.revenueEac + 0.005,
      revActual: line?.revActual ?? 0,
    };
  }

  function positionView(row: PositionRow, res: TeamPositionResult | undefined, seesPay: boolean, data: TeamData) {
    const t = teamState(data.teams.get(row.workstreamId));
    const roleCode = row.roleItemId ? (data.codeOfItem.get(row.roleItemId) ?? '') : (row.legacyRoleCode ?? '');
    const base = {
      id: row.id, code: row.code, workstreamId: row.workstreamId, area: data.workstreamOf.get(row.workstreamId) ?? '', title: row.title, employment: row.employment,
      roleItemId: row.roleItemId, roleCode,
      // A code from before the role was a link that names no item: shown, and earns nothing.
      roleInCatalog: !row.legacyRoleCode || !!row.roleItemId,
      tier: t.tier,
      // Added while the team's revision is open: it costs money and earns nothing until the client approves.
      pending: !!t.revision && !row.approved,
      benefitsAssumptionKey: row.benefitsAssumptionId ? (data.keyOf.get(row.benefitsAssumptionId) ?? '') : '',
      bonusAssumptionKey: row.bonusAssumptionId ? (data.keyOf.get(row.bonusAssumptionId) ?? '') : '',
      bonusMonth: row.bonusMonth,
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
  function oneTimeView(rules: RuleRow[], team: TeamResult, data: TeamData) {
    return {
      rules: rules.map((r) => {
        const rows = team.oneTime.filter((o) => o.ruleId === r.id);
        return {
          id: r.id, name: r.name, basis: r.basis, assumptionKey: r.assumptionId ? (data.keyOf.get(r.assumptionId) ?? '') : '', offsetMonths: r.offsetMonths, spreadMonths: r.spreadMonths,
          appliesTo: r.appliesTo, positionIds: data.picks.filter((x) => x.ruleId === r.id).map((x) => x.positionId), everyNewPerson: r.everyNewPerson, note: r.note, version: r.version,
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
        lastDay: x?.end ?? row.endDate, endReason: row.endReason, replacesId: row.replacesId, movedFromId: row.movedFromId, note: row.note, version: row.version,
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

  /** A team approved with no revision open takes no new position. */
  function refuseNewPosition(t: TeamRow | undefined, workstream: string) {
    if (teamLocked(teamState(t))) throw conflict(`The ${workstream} team is approved by the client. Start a revision to add a position.`);
  }

  /** Adds positions, each with the next code. Run inside a transaction. */
  async function addPositions(tx: Db, programId: string, userId: string, list: (PositionInput & { workstreamId: string; benefitsAssumptionKey: string; bonusAssumptionKey: string })[]) {
    const codes = await nextPositionCodes(tx, programId, list.length);
    const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(${teamPositions.sortOrder}), 0)::int` }).from(teamPositions).where(eq(teamPositions.programId, programId))) as [{ n: number }];
    const created: PositionRow[] = [];
    for (const [i, b] of list.entries()) {
      const { benefitsAssumptionKey, bonusAssumptionKey, ...rest } = b;
      const [p] = await tx
        .insert(teamPositions)
        .values({
          ...(toColumns(rest) as typeof teamPositions.$inferInsert),
          benefitsAssumptionId: await assumptionIdFor(tx, programId, benefitsAssumptionKey),
          bonusAssumptionId: await assumptionIdFor(tx, programId, bonusAssumptionKey),
          code: codes[i]!, programId, sortOrder: n + 1 + i, createdBy: userId, updatedBy: userId,
        })
        .returning();
      await ensureTeam(tx, programId, p!.workstreamId, userId);
      await audit(tx, { programId, actorId: userId, entity: 'team_position', entityId: p!.id, action: 'create', after: businessFields(p!) });
      created.push(p!);
    }
    return created;
  }

  async function workstreamName(programId: string, id: string) {
    const [w] = await db.select({ value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.id, id), eq(referenceItems.programId, programId)));
    return w?.value ?? 'workstream';
  }

  app.post('/programs/:programId/team/positions', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const b = teamPositionCreateSchema.parse(req.body);
    await checkRefs(programId, b);
    refuseNewPosition(await teamOf(programId, b.workstreamId), await workstreamName(programId, b.workstreamId));
    const [created] = await db.transaction((tx) => addPositions(tx as Db, programId, who.userId, [b]));
    reply.status(201);
    return { id: created!.id, code: created!.code, version: created!.version };
  });

  /**
   * Reads a staffing sheet laid out as a weekly headcount grid. Nothing is
   * saved: the screen shows what was found and posts the positions to keep.
   * Each workstream the sheet names is matched to the Workstreams list,
   * ignoring capitals; one with no match is picked from the list, or added to
   * it by someone who may maintain lists.
   * Body: the .xlsx or .csv file. Query: fileName.
   */
  app.post('/programs/:programId/team/import/preview', { bodyLimit: 25 * 1024 * 1024 }, async (req) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const body = req.body;
    const fileName = String((req.query as { fileName?: string }).fileName ?? 'team.xlsx').slice(0, 255);
    if (!Buffer.isBuffer(body) || body.length === 0) throw badRequest('Send the file as the request body');
    const csv = req.headers['content-type']?.startsWith('text/csv') || /\.csv$/i.test(fileName);
    const sheets = (csv ? readCsv(body, fileName) : await readWorkbook(body, fileName)).map(readTeamSheet);
    const list = await db.select().from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'workstream'), isNull(referenceItems.deletedAt)));
    const named = [...new Map(sheets.flatMap((s) => s.positions.map((p) => p.area.trim())).filter(Boolean).map((n) => [listKey(n), n])).values()];
    const workstreams = named.map((name) => {
      const match = list.find((w) => listKey(w.value) === listKey(name));
      return { name, id: match && !match.retiredAt ? match.id : null, retired: !!match?.retiredAt };
    });
    return { fileName, sheets, workstreams, canAddWorkstreams: can(who, 'reference.manage') };
  });

  /**
   * Adds several positions in one step, all or nothing. Each names its
   * workstream by id, or by name: a name the list lacks is added to the end of
   * the Workstreams list when the loader may maintain lists.
   */
  app.post('/programs/:programId/team/positions/bulk', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const { positions } = teamPositionBulkSchema.parse(req.body);
    const list = await db.select().from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'workstream'), isNull(referenceItems.deletedAt)));
    const byName = new Map(list.map((w) => [listKey(w.value), w]));
    // A name the list lacks is added as it is first spelled.
    const firstSpelling = new Map<string, string>();
    for (const p of positions) if (!p.workstreamId && !byName.has(listKey(p.workstream!)) && !firstSpelling.has(listKey(p.workstream!))) firstSpelling.set(listKey(p.workstream!), p.workstream!.trim());
    const missing = [...firstSpelling.values()];
    const retired = positions.filter((p) => !p.workstreamId && byName.get(listKey(p.workstream!))?.retiredAt).map((p) => byName.get(listKey(p.workstream!))!.value);
    if (retired.length) throw badRequest(`${[...new Set(retired)].join(', ')} ${retired.length === 1 ? 'is' : 'are'} retired in the Workstreams list. Restore ${retired.length === 1 ? 'it' : 'them'} on Program setup, or pick another workstream.`);
    if (missing.length && !can(who, 'reference.manage')) throw badRequest(`The Workstreams list has no ${missing.join(', ')}. Pick ${missing.length === 1 ? 'a workstream' : 'workstreams'} from the list, or ask someone who maintains lists to add ${missing.length === 1 ? 'it' : 'them'}.`);
    for (const p of positions) await checkRefs(programId, { workstreamId: p.workstreamId, roleItemId: p.roleItemId, benefitsAssumptionKey: p.benefitsAssumptionKey, bonusAssumptionKey: p.bonusAssumptionKey });
    const teams = await readTeams(db, programId);
    const nameOf = new Map(list.map((w) => [w.id, w.value]));
    const created = await db.transaction(async (tx) => {
      const t = tx as Db;
      let next = list.reduce((m, w) => Math.max(m, w.sortOrder), -1) + 1;
      for (const value of missing) {
        const [row] = await t.insert(referenceItems).values({ programId, list: 'workstream', value, sortOrder: next++, createdBy: who.userId, updatedBy: who.userId }).returning();
        byName.set(listKey(value), row!);
        await audit(t, { programId, actorId: who.userId, entity: 'reference_item', entityId: row!.id, action: 'create', after: { list: 'workstream', value } });
      }
      const resolved = positions.map(({ workstream, ...p }) => ({ ...p, workstreamId: p.workstreamId ?? byName.get(listKey(workstream!))!.id }));
      for (const p of resolved) refuseNewPosition(teams.get(p.workstreamId), nameOf.get(p.workstreamId) ?? LIST_LABELS.workstream.name);
      return addPositions(t, programId, who.userId, resolved);
    });
    reply.status(201);
    return { created: created.length, codes: created.map((p) => p.code), workstreamsAdded: missing };
  });

  app.patch('/programs/:programId/team/positions/:positionId', async (req) => {
    const { programId, positionId } = req.params as { programId: string; positionId: string };
    const who = await manager(req, programId);
    const { version, benefitsAssumptionKey, bonusAssumptionKey, ...changes } = teamPositionUpdateSchema.parse(req.body);
    const before = await livePosition(programId, positionId);
    await checkRefs(programId, { ...changes, benefitsAssumptionKey, bonusAssumptionKey }, before);
    const teams = await readTeams(db, programId);
    const from = teamState(teams.get(before.workstreamId));
    const fromName = await workstreamName(programId, before.workstreamId);

    // What the client approved is locked while the team is approved with no revision open.
    const locked = teamLocked(from);
    const lockedChange = (['weeks', 'roleItemId', 'chargedShare', 'unchargedWindows'] as const).filter((f) => changes[f] !== undefined && !same(changes[f], f === 'chargedShare' ? Number(before.chargedShare) : before[f]));
    if (locked && lockedChange.length) throw conflict(`The ${fromName} team is approved by the client. Start a revision to change its headcount, charge-out role or charged share.`);

    if (changes.workstreamId && changes.workstreamId !== before.workstreamId) {
      const to = teamState(teams.get(changes.workstreamId));
      const toName = await workstreamName(programId, changes.workstreamId);
      if (teamHeld(from)) throw conflict(`The ${fromName} team is ${from.tier === 'Submitted' ? 'with the client' : 'approved by the client'}, so its positions stay with it. Start a revision first.`);
      if (teamHeld(to)) throw conflict(`The ${toName} team is ${to.tier === 'Submitted' ? 'with the client' : 'approved by the client'}, so it takes no position from another workstream. Start a revision first.`);
      if (before.approved) throw conflict(`This position is part of what the client approved for the ${fromName} team. Set its headcount to zero in the revision and add a position to ${toName} instead.`);
    }

    // A position's employment changes only while it has no people and no payroll actuals.
    if (changes.employment && changes.employment !== before.employment) {
      const [[someone], [paid]] = await Promise.all([
        db.select({ id: teamPeople.id }).from(teamPeople).where(and(eq(teamPeople.positionId, positionId), isNull(teamPeople.deletedAt))).limit(1),
        db.select({ id: teamActuals.id }).from(teamActuals).where(and(eq(teamActuals.positionId, positionId), isNull(teamActuals.deletedAt))).limit(1),
      ]);
      if (someone || paid) throw conflict(`This position has ${someone ? 'people on it' : 'payroll actuals'}, so it stays ${before.employment === 'Employee' ? 'an Employee' : 'a Contractor'} position. Add a new position for the other kind.`);
    }

    const columns: Partial<typeof teamPositions.$inferInsert> = toColumns(changes);
    if (benefitsAssumptionKey !== undefined && benefitsAssumptionKey !== before.benefitsAssumptionKey) columns.benefitsAssumptionId = await assumptionIdFor(db, programId, benefitsAssumptionKey);
    if (bonusAssumptionKey !== undefined && bonusAssumptionKey !== before.bonusAssumptionKey) columns.bonusAssumptionId = await assumptionIdFor(db, programId, bonusAssumptionKey);
    // Picking a charge-out role from the catalog replaces a code that named none.
    if (changes.roleItemId !== undefined && changes.roleItemId !== before.roleItemId) columns.legacyRoleCode = null;
    return db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPositions)
        .set({ ...columns, version: sql`${teamPositions.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(teamPositions.id, positionId), eq(teamPositions.version, version), isNull(teamPositions.deletedAt)))
        .returning();
      if (!a) throw stale('position');
      if (a.workstreamId !== before.workstreamId) await ensureTeam(tx as Db, programId, a.workstreamId, who.userId);
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_position', entityId: positionId, action: 'update', before: businessFields(before), after: businessFields(a) });
      return { id: a.id, code: a.code, version: a.version };
    });
  });

  app.delete('/programs/:programId/team/positions/:positionId', async (req) => {
    const { programId, positionId } = req.params as { programId: string; positionId: string };
    const who = await manager(req, programId);
    const { reason, version } = deleteSchema.parse(req.body);
    const before = await livePosition(programId, positionId);
    const t = teamState(await teamOf(programId, before.workstreamId));
    if (teamLocked(t)) throw conflict(`The ${await workstreamName(programId, before.workstreamId)} team is approved by the client. Start a revision to remove a position.`);
    if (t.revision && before.approved) throw conflict('The client approved this position, and the forecast keeps it until the revision is approved. Set its headcount to zero in the revision instead.');
    const [actual] = await db.select({ id: teamActuals.id }).from(teamActuals).where(and(eq(teamActuals.positionId, positionId), isNull(teamActuals.deletedAt))).limit(1);
    if (actual) throw conflict('This position has actuals recorded. Remove them first, or set its future headcount to zero.');
    const [someone] = await db.select({ id: teamPeople.id }).from(teamPeople).where(and(eq(teamPeople.positionId, positionId), isNull(teamPeople.deletedAt))).limit(1);
    if (someone) throw conflict('This position has people on it. Remove them first, or set its future headcount to zero.');
    // A one-time cost for picked positions keeps at least one.
    const picks = await db
      .select({ ruleId: teamOneTimeRulePositions.ruleId, name: teamOneTimeRules.name, appliesTo: teamOneTimeRules.appliesTo })
      .from(teamOneTimeRulePositions)
      .innerJoin(teamOneTimeRules, eq(teamOneTimeRules.id, teamOneTimeRulePositions.ruleId))
      .where(and(eq(teamOneTimeRulePositions.positionId, positionId), isNull(teamOneTimeRules.deletedAt)));
    for (const p of picks.filter((x) => x.appliesTo === 'Positions')) {
      const [{ n }] = (await db
        .select({ n: sql<number>`count(*)::int` })
        .from(teamOneTimeRulePositions)
        .innerJoin(teamPositions, eq(teamPositions.id, teamOneTimeRulePositions.positionId))
        .where(and(eq(teamOneTimeRulePositions.ruleId, p.ruleId), isNull(teamPositions.deletedAt)))) as [{ n: number }];
      if (n <= 1) throw conflict(`${before.code} is the only position the one-time cost "${p.name}" picks. Pick another position on it, or change who it applies to, first.`);
    }
    await db.transaction(async (tx) => {
      const [a] = await tx
        .update(teamPositions)
        .set({ deletedAt: new Date(), deletedBy: who.userId, deleteReason: reason, version: sql`${teamPositions.version} + 1` })
        .where(and(eq(teamPositions.id, positionId), eq(teamPositions.programId, programId), eq(teamPositions.version, version), isNull(teamPositions.deletedAt)))
        .returning();
      if (!a) throw stale('position');
      // The position comes off the one-time costs that pick it.
      if (picks.length) await tx.delete(teamOneTimeRulePositions).where(eq(teamOneTimeRulePositions.positionId, positionId));
      await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_position', entityId: positionId, action: 'delete', after: { reason, ...(picks.length ? { takenOffOneTimeCosts: picks.map((p) => p.name) } : {}) } });
    });
    return { ok: true };
  });

  // ------------------------------------------------------------- team steps

  /**
   * A workstream team's steps along the tiers. Whoever maintains the team plan
   * marks its estimate ready or takes it back; submitting, approving and
   * revising use the plan rights. Starting a revision keeps what the client
   * approved on each position; approving the revision lets it go.
   */
  app.post('/programs/:programId/team/teams/:teamId/steps/:step', async (req) => {
    const { programId, teamId, step } = req.params as { programId: string; teamId: string; step: TeamStep };
    if (!TEAM_STEPS.includes(step)) throw notFound('Unknown step');
    const who = await principalFor(db, req, programId);
    if (!can(who, TEAM_STEP_RIGHT[step])) throw forbidden();
    const { version } = teamStepSchema.parse(req.body);
    const [before] = await db.select().from(teamWorkstreams).where(and(eq(teamWorkstreams.id, teamId), eq(teamWorkstreams.programId, programId), isNull(teamWorkstreams.deletedAt)));
    if (!before) throw notFound('Team not found');
    const positions = await db.select().from(teamPositions).where(and(eq(teamPositions.programId, programId), eq(teamPositions.workstreamId, before.workstreamId), isNull(teamPositions.deletedAt)));
    const problem = teamStepProblem(step, { tier: before.tier, revision: before.revision, positions: positions.length });
    if (problem) throw conflict(problem);
    const next = afterTeamStep(step, before);
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(teamWorkstreams)
        .set({ tier: next.tier, revision: next.revision, tierAt: new Date(), tierBy: who.userId, version: sql`${teamWorkstreams.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
        .where(and(eq(teamWorkstreams.id, teamId), eq(teamWorkstreams.version, version)))
        .returning();
      if (!after) throw stale('team');
      let kept = 0;
      if (step === 'revise') {
        for (const p of positions) await tx.update(teamPositions).set({ approved: approvedOf(p) }).where(eq(teamPositions.id, p.id));
        kept = positions.length;
      } else if (step === 'approve' && before.revision) {
        await tx.update(teamPositions).set({ approved: null }).where(and(eq(teamPositions.programId, programId), eq(teamPositions.workstreamId, before.workstreamId)));
      }
      await audit(tx as Db, {
        programId, actorId: who.userId, entity: 'team_workstream', entityId: teamId, action: STEP_AUDIT[step],
        before: { tier: before.tier, revision: before.revision },
        after: { tier: after.tier, revision: after.revision, ...(kept ? { approvedPositionsKept: kept } : {}) },
      });
      return { id: after.id, tier: after.tier, revision: after.revision, version: after.version };
    });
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
    const [input, data, [program]] = await Promise.all([
      loadProgramInput(db, programId, 'active'),
      readTeamData(db, programId),
      db.select({ asOfDate: programs.asOfDate, timeToFillWeeks: programs.teamTimeToFillWeeks, currency: programs.currency }).from(programs).where(eq(programs.id, programId)),
    ]);
    const { positions: rows, people: peopleRows, rules: ruleRows } = data;
    const r = calculateProgram(input);
    const resultOf = new Map(r.team.positions.map((p) => [p.id, p]));
    const positions = rows.map((row) => {
      const res = resultOf.get(row.code);
      const opening = res?.opening ? { ...res.opening, weeklyRevenuePerSeat: seesRevenue ? res.opening.weeklyRevenuePerSeat : undefined } : null;
      return {
        id: row.id, code: row.code, workstreamId: row.workstreamId, area: data.workstreamOf.get(row.workstreamId) ?? '', title: row.title, employment: row.employment, weeks: row.weeks, openSeatsFrom: row.openSeatsFrom,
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

  /**
   * Who a person replaces: someone on the same position who has a last day,
   * and whom nobody else replaces.
   */
  async function checkReplaces(programId: string, positionId: string, replacesId: string | null | undefined, selfId?: string) {
    if (!replacesId) return;
    if (replacesId === selfId) throw badRequest('A person cannot replace themselves');
    const left = await personOf(programId, replacesId);
    if (left.positionId !== positionId) throw badRequest(`${left.name} is on another position. A person replaces someone who left the same position.`);
    if (!left.endDate) throw badRequest(`${left.name} has no last day. Record their departure first.`);
    const [other] = await db
      .select({ name: teamPeople.name })
      .from(teamPeople)
      .where(and(eq(teamPeople.replacesId, replacesId), isNull(teamPeople.deletedAt), selfId ? ne(teamPeople.id, selfId) : undefined));
    if (other) throw conflict(`${other.name} already replaces ${left.name}.`);
  }

  /** The database refuses the same name starting the same day twice on one position. */
  const twice = (name: string | undefined, start: string | undefined) => (e: unknown) => {
    if (duplicate(e)) throw conflict(`${name ?? 'This person'} already starts on this position${start ? ` on ${start}` : ''}.`);
    throw e;
  };

  /** Fills a seat: adds a person to a position. */
  app.post('/programs/:programId/team/people', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await staffer(req, programId);
    const b = teamPersonCreateSchema.parse(req.body);
    await positionOf(programId, b.positionId);
    await checkReplaces(programId, b.positionId, b.replacesId);
    const created = await db
      .transaction(async (tx) => {
        const [x] = await tx.insert(teamPeople).values({ ...(personColumns(b) as typeof teamPeople.$inferInsert), programId, createdBy: who.userId, updatedBy: who.userId }).returning();
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_person', entityId: x!.id, action: 'create', after: businessFields(x!) });
        return x!;
      })
      .catch(twice(b.name, b.startDate));
    reply.status(201);
    return { id: created.id, version: created.version };
  });

  /**
   * Adds several people in one step, all or nothing, each on a position named
   * by its code. Pay is taken only from someone who may see pay.
   */
  app.post('/programs/:programId/team/people/bulk', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await staffer(req, programId);
    const { people } = teamPeopleBulkSchema.parse(req.body);
    const seesPay = can(who, 'pay.view');
    const positions = await db.select({ id: teamPositions.id, code: teamPositions.code }).from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt)));
    const idOf = new Map(positions.map((p) => [listKey(p.code), p.id]));
    const unknown = [...new Set(people.filter((x) => !idOf.has(listKey(x.positionCode))).map((x) => x.positionCode))];
    if (unknown.length) throw badRequest(`No position has the code ${unknown.join(', ')}`);
    const created = await db
      .transaction(async (tx) => {
        const rows = [];
        for (const x of people) {
          const [row] = await tx
            .insert(teamPeople)
            .values({
              programId, positionId: idOf.get(listKey(x.positionCode))!, name: x.name, status: x.status, startDate: x.startDate, endDate: x.endDate, fte: String(x.fte),
              annualSalary: seesPay && x.annualSalary !== null ? String(x.annualSalary) : '0', dayCost: seesPay && x.dayCost !== null ? String(x.dayCost) : '0',
              createdBy: who.userId, updatedBy: who.userId,
            })
            .returning()
            .catch(twice(x.name, x.startDate));
          await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_person', entityId: row!.id, action: 'create', after: businessFields(row!) });
          rows.push(row!);
        }
        return rows;
      });
    reply.status(201);
    return { created: created.length };
  });

  /**
   * Moves a person to another position: their record here ends the day before
   * the move (end reason Moved), and a record on the other position starts
   * that day, linked to this one, with the same pay and no one-time costs.
   */
  app.post('/programs/:programId/team/people/:personId/move', async (req, reply) => {
    const { programId, personId } = req.params as { programId: string; personId: string };
    const who = await staffer(req, programId);
    const { positionId, startDate, version } = teamMoveSchema.parse(req.body);
    const before = await personOf(programId, personId);
    if (positionId === before.positionId) throw badRequest(`${before.name} is already on that position.`);
    await positionOf(programId, positionId);
    if (startDate <= before.startDate) throw badRequest(`${before.name} starts on ${before.startDate}. Move them on a later day.`);
    const lastDay = new Date(Date.parse(`${startDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    if (before.endDate && before.endDate < lastDay) throw badRequest(`${before.name}'s last day here is ${before.endDate}, before the move.`);
    const [moved] = await db.select({ id: teamPeople.id }).from(teamPeople).where(and(eq(teamPeople.movedFromId, personId), isNull(teamPeople.deletedAt))).limit(1);
    if (moved) throw conflict(`${before.name} has already been moved from this position.`);
    const created = await db
      .transaction(async (tx) => {
        const [ended] = await tx
          .update(teamPeople)
          .set({ endDate: lastDay, endReason: 'Moved', version: sql`${teamPeople.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
          .where(and(eq(teamPeople.id, personId), eq(teamPeople.version, version), isNull(teamPeople.deletedAt)))
          .returning();
        if (!ended) throw stale('person');
        const [x] = await tx
          .insert(teamPeople)
          .values({
            programId, positionId, name: before.name, status: before.status, startDate, endDate: before.endDate,
            annualSalary: before.annualSalary, dayCost: before.dayCost, benefits: before.benefits, fte: before.fte, keepBonus: before.keepBonus,
            movedIn: true, movedFromId: personId, createdBy: who.userId, updatedBy: who.userId,
          })
          .returning();
        await audit(tx as Db, {
          programId, actorId: who.userId, entity: 'team_person', entityId: personId, action: 'person_move',
          before: { positionId: before.positionId, endDate: before.endDate, endReason: before.endReason },
          after: { endDate: lastDay, endReason: 'Moved', movedTo: x!.id, positionId, startDate },
        });
        return x!;
      })
      .catch(twice(before.name, startDate));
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
    const before = await personOf(programId, personId);
    if (changes.positionId) await positionOf(programId, changes.positionId);
    const positionId = changes.positionId ?? before.positionId;
    const replacesId = changes.replacesId === undefined ? before.replacesId : changes.replacesId;
    if (positionId !== before.positionId || replacesId !== before.replacesId) await checkReplaces(programId, positionId, replacesId, personId);
    return updatePerson(programId, personId, who.userId, version, personColumns(changes)).catch(twice(changes.name ?? before.name, changes.startDate ?? before.startDate));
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
    const [after] = await db.select({ name: teamPeople.name, replaces: teamPeople.replacesId }).from(teamPeople).where(and(isNull(teamPeople.deletedAt), sql`(${teamPeople.replacesId} = ${personId} or ${teamPeople.movedFromId} = ${personId})`)).limit(1);
    if (after) throw conflict(after.replaces === personId ? `${after.name} replaces this person. Change who ${after.name} replaces first.` : `${after.name} was moved from this record. Remove the move first.`);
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
    if (teamLocked(teamState(await teamOf(programId, before.workstreamId)))) throw conflict(`The ${await workstreamName(programId, before.workstreamId)} team is approved by the client. Start a revision to change its headcount.`);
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
  async function checkRule(programId: string, b: { basis?: string; assumptionKey?: string; positionIds?: string[] }, current?: { basis: string; assumptionKey: string; positionIds: string[] }) {
    const basis = b.basis ?? current?.basis;
    const key = b.assumptionKey ?? current?.assumptionKey;
    // Changing the basis changes what the assumption has to be, so the one in place is checked again.
    if (basis && key) await checkAssumptionPick(db, programId, key, oneTimeUse(basis), current && basis === current.basis ? current.assumptionKey : undefined);
    const fresh = (b.positionIds ?? []).filter((id) => !current?.positionIds.includes(id));
    if (fresh.length) {
      const found = await db.select({ id: teamPositions.id }).from(teamPositions).where(and(eq(teamPositions.programId, programId), inArray(teamPositions.id, fresh), isNull(teamPositions.deletedAt)));
      if (found.length !== new Set(fresh).size) throw badRequest('Unknown position');
    }
  }

  /** A one-time cost with its assumption's key and the positions it picks, as the wire carries them. */
  async function ruleOf(programId: string, ruleId: string) {
    const [r] = await db.select().from(teamOneTimeRules).where(and(eq(teamOneTimeRules.id, ruleId), eq(teamOneTimeRules.programId, programId), isNull(teamOneTimeRules.deletedAt)));
    if (!r) throw notFound('One-time cost not found');
    const picks = await db.select({ id: teamOneTimeRulePositions.positionId }).from(teamOneTimeRulePositions).innerJoin(teamPositions, eq(teamPositions.id, teamOneTimeRulePositions.positionId)).where(and(eq(teamOneTimeRulePositions.ruleId, ruleId), isNull(teamPositions.deletedAt)));
    return { ...r, assumptionKey: await keyFor(r.assumptionId), positionIds: picks.map((p) => p.id) };
  }

  /** Sets the positions a one-time cost picks. Run inside a transaction. */
  async function setPicks(tx: Db, ruleId: string, positionIds: string[]) {
    await tx.delete(teamOneTimeRulePositions).where(eq(teamOneTimeRulePositions.ruleId, ruleId));
    const ids = [...new Set(positionIds)];
    if (ids.length) await tx.insert(teamOneTimeRulePositions).values(ids.map((positionId) => ({ ruleId, positionId })));
  }

  const nameTaken = duplicate;

  app.post('/programs/:programId/team/one-time-rules', async (req, reply) => {
    const { programId } = req.params as { programId: string };
    const who = await manager(req, programId);
    const { assumptionKey, positionIds, ...b } = teamOneTimeRuleCreateSchema.parse(req.body);
    await checkRule(programId, { ...b, assumptionKey, positionIds });
    const assumptionId = await assumptionIdFor(db, programId, assumptionKey);
    const created = await db
      .transaction(async (tx) => {
        const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(teamOneTimeRules).where(eq(teamOneTimeRules.programId, programId))) as [{ n: number }];
        const [r] = await tx.insert(teamOneTimeRules).values({ ...b, assumptionId, programId, sortOrder: n, createdBy: who.userId, updatedBy: who.userId }).returning();
        await setPicks(tx as Db, r!.id, b.appliesTo === 'Positions' ? positionIds : []);
        await audit(tx as Db, { programId, actorId: who.userId, entity: 'team_one_time_rule', entityId: r!.id, action: 'create', after: { ...businessFields(r!), assumptionKey, positionIds } });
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
    const { version, assumptionKey, positionIds, ...changes } = teamOneTimeRuleUpdateSchema.parse(req.body);
    const before = await ruleOf(programId, ruleId);
    await checkRule(programId, { ...changes, assumptionKey, positionIds }, before);
    const appliesTo = changes.appliesTo ?? before.appliesTo;
    const picks = appliesTo === 'Positions' ? (positionIds ?? before.positionIds) : [];
    if (appliesTo === 'Positions' && !picks.length) throw badRequest('Pick at least one position');
    const columns: Partial<typeof teamOneTimeRules.$inferInsert> = { ...changes };
    if (assumptionKey !== undefined && assumptionKey !== before.assumptionKey) columns.assumptionId = await assumptionIdFor(db, programId, assumptionKey);
    return db
      .transaction(async (tx) => {
        const [a] = await tx
          .update(teamOneTimeRules)
          .set({ ...columns, version: sql`${teamOneTimeRules.version} + 1`, updatedAt: new Date(), updatedBy: who.userId })
          .where(and(eq(teamOneTimeRules.id, ruleId), eq(teamOneTimeRules.version, version), isNull(teamOneTimeRules.deletedAt)))
          .returning();
        if (!a) throw stale('one-time cost');
        if (!same([...picks].sort(), [...before.positionIds].sort())) await setPicks(tx as Db, ruleId, picks);
        await audit(tx as Db, {
          programId, actorId: who.userId, entity: 'team_one_time_rule', entityId: ruleId, action: 'update',
          before: businessFields(before), after: { ...businessFields(a), assumptionKey: assumptionKey ?? before.assumptionKey, positionIds: picks },
        });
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

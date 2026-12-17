// Reads the program team plan into the engine's shape.
//
// A position links to its workstream, its charge-out role (a catalog item),
// and its benefits and bonus assumptions; the engine takes their names, codes
// and keys as they are now. Every position is at its workstream team's tier.
// While a team's revision is open the forecast keeps what the client approved:
// each position's approved headcount, role, charged share and uncharged
// windows, and nothing charged for a position added in the revision.

import { and, asc, eq, isNull } from 'drizzle-orm';
import type { DateWindow, TeamEndReason, TeamOneTimeBasis, TeamOneTimeScope, TeamPlan } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import {
  assumptionDefs,
  catalogItems,
  clientCommitments,
  programs,
  referenceItems,
  teamActuals,
  teamOneTimeEntries,
  teamOneTimeRulePositions,
  teamOneTimeRules,
  teamPeople,
  teamPositions,
  teamWorkstreams,
} from '../db/schema.js';

export type TeamRow = typeof teamWorkstreams.$inferSelect;

/** What the client approved for a position, kept while its team's revision is open. */
export interface ApprovedPosition {
  weeks: Record<string, number>;
  roleItemId: string | null;
  chargedShare: number;
  unchargedWindows: DateWindow[];
}

/** The live team of each workstream that has one, by workstream id. */
export async function readTeams(db: Db, programId: string): Promise<Map<string, TeamRow>> {
  const rows = await db.select().from(teamWorkstreams).where(and(eq(teamWorkstreams.programId, programId), isNull(teamWorkstreams.deletedAt)));
  return new Map(rows.map((t) => [t.workstreamId, t]));
}

/** A team the plan has no row for yet is at Allowance. */
export const teamState = (t: Pick<TeamRow, 'tier' | 'revision'> | undefined) => ({ tier: t?.tier ?? 'Allowance', revision: t?.revision ?? null });

export async function readTeamData(db: Db, programId: string) {
  const [[program], positions, actuals, people, rules, picks, entries, teams, names, items, defs, invoices] = await Promise.all([
    db.select({ daysPerWeek: programs.teamDaysPerWeek, workingDaysPerYear: programs.teamWorkingDaysPerYear, timeToFillWeeks: programs.teamTimeToFillWeeks }).from(programs).where(eq(programs.id, programId)),
    db.select().from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt))).orderBy(asc(teamPositions.sortOrder), asc(teamPositions.code)),
    db.select().from(teamActuals).where(and(eq(teamActuals.programId, programId), isNull(teamActuals.deletedAt))),
    db.select().from(teamPeople).where(and(eq(teamPeople.programId, programId), isNull(teamPeople.deletedAt))).orderBy(asc(teamPeople.startDate), asc(teamPeople.name)),
    db.select().from(teamOneTimeRules).where(and(eq(teamOneTimeRules.programId, programId), isNull(teamOneTimeRules.deletedAt))).orderBy(asc(teamOneTimeRules.sortOrder), asc(teamOneTimeRules.name)),
    db
      .select({ ruleId: teamOneTimeRulePositions.ruleId, positionId: teamOneTimeRulePositions.positionId })
      .from(teamOneTimeRulePositions)
      .innerJoin(teamOneTimeRules, eq(teamOneTimeRules.id, teamOneTimeRulePositions.ruleId))
      .where(eq(teamOneTimeRules.programId, programId)),
    db.select().from(teamOneTimeEntries).where(and(eq(teamOneTimeEntries.programId, programId), isNull(teamOneTimeEntries.deletedAt))),
    readTeams(db, programId),
    db.select({ id: referenceItems.id, value: referenceItems.value }).from(referenceItems).where(and(eq(referenceItems.programId, programId), eq(referenceItems.list, 'workstream'))),
    db.select({ id: catalogItems.id, code: catalogItems.code }).from(catalogItems).where(and(eq(catalogItems.programId, programId), isNull(catalogItems.deletedAt))),
    db.select({ id: assumptionDefs.id, key: assumptionDefs.key }).from(assumptionDefs).where(eq(assumptionDefs.programId, programId)),
    db.select({ teamId: clientCommitments.teamId, amount: clientCommitments.amount }).from(clientCommitments).where(and(eq(clientCommitments.programId, programId), isNull(clientCommitments.deletedAt))),
  ]);
  const workstreamOf = new Map(names.map((n) => [n.id, n.value]));
  const codeOfItem = new Map(items.map((i) => [i.id, i.code]));
  const keyOf = new Map(defs.map((d) => [d.id, d.key]));
  const codeOf = new Map(positions.map((p) => [p.id, p.code]));
  const area = (workstreamId: string) => workstreamOf.get(workstreamId) ?? '';

  // What the client has been invoiced for each team, by its workstream's name.
  const teamArea = new Map([...teams.values()].map((t) => [t.id, area(t.workstreamId)]));
  const invoiced: Record<string, number> = {};
  for (const i of invoices) {
    const a = i.teamId ? teamArea.get(i.teamId) : undefined;
    if (a !== undefined) invoiced[a] = (invoiced[a] ?? 0) + Number(i.amount);
  }

  const team: TeamPlan = {
    daysPerWeek: Number(program?.daysPerWeek ?? 0),
    workingDaysPerYear: Number(program?.workingDaysPerYear ?? 0),
    timeToFillWeeks: Number(program?.timeToFillWeeks ?? 4),
    positions: positions.map((p) => {
      const t = teamState(teams.get(p.workstreamId));
      // While a revision is open the forecast counts what the client approved.
      const kept = t.revision ? (p.approved as ApprovedPosition | null) : null;
      const pending = !!t.revision && !kept;
      const roleItemId = kept ? kept.roleItemId : p.roleItemId;
      return {
        id: p.code,
        area: area(p.workstreamId),
        title: p.title,
        employment: p.employment === 'Contractor' ? 'Contractor' : 'Employee',
        roleCode: roleItemId ? (codeOfItem.get(roleItemId) ?? '') : '',
        tier: t.tier,
        annualSalary: Number(p.annualSalary),
        dayCost: Number(p.dayCost),
        benefitsAssumptionId: p.benefitsAssumptionId ? (keyOf.get(p.benefitsAssumptionId) ?? '') : '',
        bonusAssumptionId: p.bonusAssumptionId ? (keyOf.get(p.bonusAssumptionId) ?? '') : '',
        bonusMonth: p.bonusMonth,
        // A position added in an open revision costs money and earns nothing until the client approves it.
        chargedShare: pending ? 0 : kept ? kept.chargedShare : Number(p.chargedShare),
        unchargedWindows: kept ? kept.unchargedWindows : (p.unchargedWindows as DateWindow[]),
        weeks: kept ? kept.weeks : (p.weeks as Record<string, number>),
        openSeatsFrom: p.openSeatsFrom,
      };
    }),
    people: people
      .filter((x) => codeOf.has(x.positionId))
      .map((x) => ({
        id: x.id,
        positionId: codeOf.get(x.positionId)!,
        name: x.name,
        status: x.status === 'Offer' ? 'Offer' : 'Confirmed',
        start: x.startDate,
        end: x.endDate,
        annualSalary: Number(x.annualSalary),
        dayCost: Number(x.dayCost),
        benefits: x.benefits === null ? null : Number(x.benefits),
        endReason: x.endReason as TeamEndReason,
        keepBonus: x.keepBonus,
        replacesId: x.replacesId,
        fte: Number(x.fte),
        // Someone moved here from another position was onboarded there.
        movedIn: x.movedIn || !!x.movedFromId,
      })),
    actuals: actuals
      .filter((a) => codeOf.has(a.positionId))
      .map((a) => ({ positionId: codeOf.get(a.positionId)!, personId: a.personId, month: a.month, days: Number(a.days), cost: Number(a.cost) })),
    oneTimeRules: rules.map((r) => ({
      id: r.id,
      name: r.name,
      basis: r.basis as TeamOneTimeBasis,
      assumptionId: r.assumptionId ? (keyOf.get(r.assumptionId) ?? '') : '',
      offsetMonths: r.offsetMonths,
      spreadMonths: r.spreadMonths,
      appliesTo: r.appliesTo as TeamOneTimeScope,
      positionIds: picks.filter((x) => x.ruleId === r.id && codeOf.has(x.positionId)).map((x) => codeOf.get(x.positionId)!),
      everyNewPerson: r.everyNewPerson,
    })),
    oneTimeEntries: entries.map((e) => ({
      personId: e.personId,
      ruleId: e.ruleId,
      amount: e.amount === null ? null : Number(e.amount),
      actual: e.actual === null ? null : Number(e.actual),
      actualMonth: e.actualMonth,
    })),
    ...(Object.keys(invoiced).length ? { invoiced } : {}),
  };
  return { team, positions, actuals, people, rules, picks, entries, teams, workstreamOf, codeOfItem, keyOf };
}

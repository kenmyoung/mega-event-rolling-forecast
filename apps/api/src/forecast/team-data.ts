// Reads the program team plan into the engine's shape.

import { and, asc, eq, isNull } from 'drizzle-orm';
import type { DateWindow, TeamEndReason, TeamPlan } from '@rolling-forecast/engine';
import type { Db } from '../db/client.js';
import { programs, teamActuals, teamPeople, teamPositions } from '../db/schema.js';

export async function readTeamData(db: Db, programId: string) {
  const [[program], positions, actuals, people] = await Promise.all([
    db.select({ daysPerWeek: programs.teamDaysPerWeek, workingDaysPerYear: programs.teamWorkingDaysPerYear, timeToFillWeeks: programs.teamTimeToFillWeeks }).from(programs).where(eq(programs.id, programId)),
    db.select().from(teamPositions).where(and(eq(teamPositions.programId, programId), isNull(teamPositions.deletedAt))).orderBy(asc(teamPositions.sortOrder), asc(teamPositions.code)),
    db.select().from(teamActuals).where(and(eq(teamActuals.programId, programId), isNull(teamActuals.deletedAt))),
    db.select().from(teamPeople).where(and(eq(teamPeople.programId, programId), isNull(teamPeople.deletedAt))).orderBy(asc(teamPeople.startDate), asc(teamPeople.name)),
  ]);
  const codeOf = new Map(positions.map((p) => [p.id, p.code]));
  const team: TeamPlan = {
    daysPerWeek: Number(program?.daysPerWeek ?? 0),
    workingDaysPerYear: Number(program?.workingDaysPerYear ?? 0),
    timeToFillWeeks: Number(program?.timeToFillWeeks ?? 4),
    positions: positions.map((p) => ({
      id: p.code,
      area: p.area,
      title: p.title,
      employment: p.employment === 'Contractor' ? 'Contractor' : 'Employee',
      roleCode: p.roleCode,
      tier: p.tier,
      annualSalary: Number(p.annualSalary),
      dayCost: Number(p.dayCost),
      benefitsAssumptionId: p.benefitsAssumptionKey,
      bonusAssumptionId: p.bonusAssumptionKey,
      bonusMonth: p.bonusMonth,
      chargedShare: Number(p.chargedShare),
      unchargedWindows: p.unchargedWindows as DateWindow[],
      weeks: p.weeks as Record<string, number>,
      openSeatsFrom: p.openSeatsFrom,
    })),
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
      })),
    actuals: actuals
      .filter((a) => codeOf.has(a.positionId))
      .map((a) => ({ positionId: codeOf.get(a.positionId)!, personId: a.personId, month: a.month, days: Number(a.days), cost: Number(a.cost) })),
  };
  return { team, positions, actuals, people };
}

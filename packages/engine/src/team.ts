// The program team plan: positions with a weekly headcount (the plan) and
// the people who fill those seats, each with their own dates and pay.
//
// Every working day a position needs `headcount` seats. Each seat is either
// filled by a person or open:
// - Revenue comes only from people working, capped at the planned headcount,
//   and from future open seats once they are expected to be filled (shown as
//   Unfilled, one quantity tier less firm). Past open seats earn nothing.
// - Cost is every person working at their own pay (or the position's budget
//   until it is known), plus open seats from their expected start at budget
//   (or the fallback estimate). Payroll actuals replace planned cost.
// Each workstream's positions become one line phased from these days.

import type { LineResult } from './lines.js';
import { applyRanges, type PricedRow } from './quantities.js';
import { CLIENT_TIERS, SUPPLIER_TIERS, type RateBook } from './rates.js';
import type { Bands, TeamPerson, TeamPlan, TeamPosition } from './types.js';

export interface TeamMonth {
  /** Days costed: people working plus open seats expected to be filled. */
  days: number;
  chargedDays: number;
  /** Charged days from open seats not yet filled (part of chargedDays). */
  unfilledChargedDays: number;
  revenue: number;
  /** Pay cost for the month: actual where recorded, else planned. Bonus included in its month. */
  cost: number;
  /** True when the month's cost is (or includes) a recorded actual. */
  actual: boolean;
}

export interface TeamPersonResult {
  id: string;
  positionId: string;
  name: string;
  status: string;
  start: string;
  /** Last day used: the person's end, else the end of the position's plan. */
  end: string;
  endReason: string;
  /** Working days on the program. */
  days: number;
  /** Days billed: within the planned headcount and charged. */
  chargedDays: number;
  revenue: number;
  /** Day cost from their own pay, or the position's budget while unknown. */
  dayCost: number;
  /** True when the person's own pay is entered. */
  payKnown: boolean;
  bonus: number;
  cost: number;
  actualCost: number;
  /** Days worked beyond the planned headcount, so not billed. */
  unbilledDays: number;
}

export interface TeamUnbilledSpan {
  from: string;
  to: string;
  /** Person-days not billed in the span. */
  days: number;
  kind: 'unplanned' | 'over';
}

/** Where a position's seats stand on one reference day. */
export interface TeamSeats {
  /** The day described: the as-of date while the plan runs, else the plan's first day ahead. */
  day: string | null;
  planned: number;
  filled: number;
  offers: number;
  /** Planned less filled, never below zero. */
  open: number;
  /** Open seats that are a vacancy gap on that day (not yet expected to be filled). */
  gap: number;
}

/** Open seats ahead of the as-of date, for the recruiting queue. */
export interface TeamOpening {
  /** Most seats open on any future day. */
  seats: number;
  /** First future day with an open seat. */
  neededFrom: string;
  /** First future day an open seat is expected to be filled. Null = not within the plan. */
  expectedFrom: string | null;
  /** True when a seat was already due before the as-of date. */
  late: boolean;
  /** Revenue a full open seat earns in a week, at the charged share. */
  weeklyRevenuePerSeat: number;
}

export interface TeamPositionResult {
  id: string;
  area: string;
  title: string;
  employment: string;
  tier: string;
  days: number;
  chargedDays: number;
  clientRate: number;
  clientStatus: string;
  /** Budget day cost: from the position's budget pay, or estimated. */
  dayCost: number;
  /**
   * True when the position has no budget pay (no salary, or no contractor day
   * cost) and its budget day cost is estimated from the charge-out role's
   * client rate and that item's fallback margin.
   */
  costEstimated: boolean;
  /** The fallback margin used for the estimate, else 0. */
  estimateMargin: number;
  bonus: number;
  bonusMonth: string | null;
  revenue: number;
  /** Revenue split: days before the as-of date, filled days ahead, and open seats ahead. */
  earnedRevenue: number;
  firmRevenue: number;
  unfilledRevenue: number;
  cost: number;
  actualCost: number;
  /** Seat-days with no one in them and no expectation yet of filling them. */
  gapDays: number;
  /** Revenue the plan would have earned in those gap days. */
  gapRevenue: number;
  /** Person-days beyond the planned headcount (early starts, late stays, overlaps). */
  unbilledDays: number;
  /**
   * Where those days fall, as runs of working days. `unplanned` = days with no
   * planned headcount at all (a gap in the plan, or outside it); `over` = more
   * people than planned seats.
   */
  unbilledSpans: TeamUnbilledSpan[];
  seats: TeamSeats;
  opening: TeamOpening | null;
  people: TeamPersonResult[];
  /** First and last day worked, 'YYYY-MM-DD'. */
  firstDay: string | null;
  lastDay: string | null;
  months: Record<string, TeamMonth>;
  check: string;
}

export interface TeamResult {
  positions: TeamPositionResult[];
  rows: PricedRow[];
  lines: LineResult[];
}

/** Line id for a workstream's team line. Never collides with a forecast line code, which has no colon prefix. */
export const teamLineId = (area: string) => `team:${area}`;
export const TEAM_VENUE = 'Program team';
export const DEFAULT_TIME_TO_FILL_WEEKS = 4;

const DAY = 86_400_000;
/** Longest span walked for one person, so a typo in a date can't stall the calculation. */
const MAX_PERSON_DAYS = 366 * 12;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const parse = (d: string) => Date.parse(`${d}T00:00:00Z`);
const addDays = (d: string, n: number) => iso(parse(d) + n * DAY);

function inWindows(day: string, p: TeamPosition) {
  return p.unchargedWindows.some((w) => day >= w.from && day <= w.to);
}

/** Whether a person's bonus is paid, by their own setting or their end reason. */
export function keepsBonus(p: Pick<TeamPerson, 'keepBonus' | 'endReason'>) {
  if (p.keepBonus !== null && p.keepBonus !== undefined) return p.keepBonus;
  return p.endReason !== 'Resigned' && p.endReason !== 'Terminated';
}

/** The quantity tier one step less firm than `tier` (tiers are listed least firm first). */
function lowerTier(bands: Bands, tier: string) {
  const keys = Object.keys(bands.quantity);
  const i = keys.indexOf(tier);
  return i > 0 ? keys[i - 1]! : tier;
}

type Bucket = 'own' | 'budget';

/**
 * Which days are working days for a position. Inside a planned week (its
 * seven days from the week's first day) the plan's own working days count;
 * outside every planned week, Monday onwards for `workingDays` days.
 */
function workCalendar(weeks: Record<string, number>, workingDays: number) {
  const working = new Set<string>();
  const inWeek = new Set<string>();
  for (const week of Object.keys(weeks)) {
    const start = parse(week);
    if (Number.isNaN(start)) continue;
    for (let d = 0; d < 7; d++) {
      const day = iso(start + d * DAY);
      inWeek.add(day);
      if (d < workingDays) working.add(day);
    }
  }
  return (day: string) => working.has(day) || (!inWeek.has(day) && (new Date(parse(day)).getUTCDay() + 6) % 7 < workingDays);
}

export function priceTeam(plan: TeamPlan, book: RateBook, bands: Bands, assumption: (id: string) => number, asOfDate = ''): TeamResult {
  const positionActuals = new Map<string, Map<string, { days: number; cost: number }>>();
  const personActuals = new Map<string, Map<string, number>>();
  for (const a of plan.actuals ?? []) {
    if (a.personId) {
      const m = personActuals.get(a.personId) ?? new Map<string, number>();
      m.set(a.month, (m.get(a.month) ?? 0) + a.cost);
      personActuals.set(a.personId, m);
      continue;
    }
    const m = positionActuals.get(a.positionId) ?? new Map();
    const cur = m.get(a.month) ?? { days: 0, cost: 0 };
    m.set(a.month, { days: cur.days + a.days, cost: cur.cost + a.cost });
    positionActuals.set(a.positionId, m);
  }
  const peopleBy = new Map<string, TeamPerson[]>();
  for (const person of plan.people ?? []) {
    if (Number.isNaN(parse(person.start))) continue;
    const list = peopleBy.get(person.positionId) ?? [];
    list.push(person);
    peopleBy.set(person.positionId, list);
  }
  const ttfDays = Math.max(0, plan.timeToFillWeeks ?? DEFAULT_TIME_TO_FILL_WEEKS) * 7;
  const asOf = asOfDate || '0000-01-01';
  const lateUntil = asOfDate ? addDays(asOfDate, ttfDays) : asOf;
  const workingDays = Math.ceil(plan.daysPerWeek);

  const positions: TeamPositionResult[] = [];
  const rows: PricedRow[] = [];

  for (const p of plan.positions) {
    const item = p.roleCode ? book.items.get(p.roleCode) : undefined;
    const clientRate = item?.clientRate ?? 0;
    const clientStatus = !p.roleCode ? '' : clientRate === 0 ? 'Missing' : CLIENT_TIERS[item?.clientRank ?? 0]!;
    const benefits = p.benefitsAssumptionId ? assumption(p.benefitsAssumptionId) : 0;
    const bonusPct = p.bonusAssumptionId ? assumption(p.bonusAssumptionId) : 0;
    const isEmployee = p.employment === 'Employee';
    const yearly = (salary: number, ben: number) => (plan.workingDaysPerYear > 0 ? (salary * (1 + ben)) / plan.workingDaysPerYear : 0);
    const payDayCost = isEmployee ? yearly(p.annualSalary, benefits) : p.dayCost;
    // No budget pay yet: estimate the day cost from the role's client rate at its fallback margin.
    const costEstimated = !(payDayCost > 0) && clientRate > 0;
    const estimateMargin = costEstimated ? item?.fallbackMargin ?? 0 : 0;
    const dayCost = costEstimated ? clientRate * (1 - estimateMargin) : payDayCost;
    const share = Math.min(1, Math.max(0, p.chargedShare));
    const chargedOn = (day: string) => (inWindows(day, p) ? 0 : share);

    // The plan: headcount per working day, and every day a planned week covers.
    const planned = new Map<string, number>();
    for (const [week, headcount] of Object.entries(p.weeks)) {
      const start = parse(week);
      if (Number.isNaN(start) || !(headcount > 0)) continue;
      for (let d = 0; d < workingDays; d++) {
        const day = iso(start + d * DAY);
        planned.set(day, (planned.get(day) ?? 0) + headcount);
      }
    }
    const planDays = [...planned.keys()].sort();
    const planEnd = planDays.at(-1) ?? null;
    const isWorkDay = workCalendar(p.weeks, workingDays);

    // People and the days each works.
    type Person = TeamPerson & { last: string; pay: number; own: boolean; days: Set<string> };
    const people: Person[] = (peopleBy.get(p.id) ?? []).map((x) => {
      const last = x.end ?? planEnd ?? x.start;
      const own = isEmployee ? x.annualSalary > 0 : x.dayCost > 0;
      const pay = own ? (isEmployee ? yearly(x.annualSalary, x.benefits ?? benefits) : x.dayCost) : dayCost;
      const days = new Set<string>();
      for (let t = parse(x.start), n = 0; t <= parse(last) && n < MAX_PERSON_DAYS; t += DAY, n++) {
        const day = iso(t);
        if (isWorkDay(day)) days.add(day);
      }
      return { ...x, last, pay, own, days };
    });
    people.sort((a, b) => a.start.localeCompare(b.start));
    const working = (day: string) => people.filter((x) => x.days.has(day));
    const departures = people.filter((x) => x.end && x.endReason && x.endReason !== 'End of role').map((x) => ({ from: x.end!, to: addDays(x.end!, ttfDays) }));

    // Seats already due and still open on the last planned day before the as-of date roll forward.
    const lastPast = planDays.filter((d) => d < asOf).at(-1);
    const lateSeats = lastPast ? Math.max(0, planned.get(lastPast)! - working(lastPast).length) : 0;

    const months: Record<string, TeamMonth> = {};
    const monthOf = (day: string) => (months[day.slice(0, 7)] ??= { days: 0, chargedDays: 0, unfilledChargedDays: 0, revenue: 0, cost: 0, actual: false });
    const bucketCost = new Map<string, Record<Bucket, number>>();
    const addCost = (month: string, b: Bucket, v: number) => {
      const c = bucketCost.get(month) ?? { own: 0, budget: 0 };
      c[b] += v;
      bucketCost.set(month, c);
    };
    const perPerson = new Map<string, { days: number; charged: number; months: Map<string, number>; monthDays: Map<string, number>; unbilled: number }>(
      people.map((x) => [x.id, { days: 0, charged: 0, months: new Map(), monthDays: new Map(), unbilled: 0 }]),
    );
    const unfilledDaysBy = new Map<string, number>();
    let firstDay = null as string | null;
    let lastDay = null as string | null;
    let gapDays = 0;
    let gapRevenue = 0;
    let unbilledDays = 0;
    const unbilledSpans: TeamUnbilledSpan[] = [];
    let lastWorkDay: string | null = null;
    let earnedDays = 0;
    let opening: TeamOpening | null = null;

    const allDays = new Set(planDays);
    for (const x of people) for (const d of x.days) allDays.add(d);
    for (const day of [...allDays].sort()) {
      const h = planned.get(day) ?? 0;
      const here = working(day);
      const n = here.length;
      const billable = Math.min(n, h);
      const open = Math.max(0, h - n);
      const charged = chargedOn(day);
      let gap = 0;
      if (day < asOf) gap = open;
      else if (p.openSeatsFrom) gap = day < p.openSeatsFrom ? open : 0;
      else {
        const leavers = departures.filter((g) => day > g.from && day <= g.to).length;
        gap = Math.min(open, leavers + (day < lateUntil ? lateSeats : 0));
      }
      const unfilled = open - gap;
      if (n === 0 && unfilled === 0) {
        gapDays += gap;
        gapRevenue += gap * charged * clientRate;
        lastWorkDay = day;
        continue;
      }
      const m = monthOf(day);
      m.days += n + unfilled;
      m.chargedDays += (billable + unfilled) * charged;
      m.unfilledChargedDays += unfilled * charged;
      if (day < asOf) earnedDays += billable * charged;
      for (const x of here) {
        const pp = perPerson.get(x.id)!;
        pp.days += 1;
        pp.charged += (billable / n) * charged;
        pp.unbilled += 1 - billable / n;
        pp.months.set(day.slice(0, 7), (pp.months.get(day.slice(0, 7)) ?? 0) + x.pay);
        pp.monthDays.set(day.slice(0, 7), (pp.monthDays.get(day.slice(0, 7)) ?? 0) + 1);
        addCost(day.slice(0, 7), x.own ? 'own' : 'budget', x.pay);
        m.cost += x.pay;
      }
      m.cost += unfilled * dayCost;
      addCost(day.slice(0, 7), 'budget', unfilled * dayCost);
      unfilledDaysBy.set(day.slice(0, 7), (unfilledDaysBy.get(day.slice(0, 7)) ?? 0) + unfilled);
      gapDays += gap;
      gapRevenue += gap * charged * clientRate;
      unbilledDays += n - billable;
      if (n > billable) {
        const kind = h > 0 ? 'over' : 'unplanned';
        const prev = unbilledSpans.at(-1);
        // Runs continue across non-working days: a span breaks only at a working day with nothing unbilled.
        if (prev && prev.kind === kind && prev.to === lastWorkDay) {
          prev.to = day;
          prev.days += n - billable;
        } else unbilledSpans.push({ from: day, to: day, days: n - billable, kind });
      }
      lastWorkDay = day;
      firstDay ??= day;
      lastDay = day;
      if (day >= asOf && open > 0) {
        opening ??= { seats: 0, neededFrom: day, expectedFrom: null, late: lateSeats > 0, weeklyRevenuePerSeat: plan.daysPerWeek * share * clientRate };
        opening.seats = Math.max(opening.seats, open);
        if (unfilled > 0) opening.expectedFrom ??= day;
      }
    }

    // A person's payroll actual replaces their planned cost for the month.
    let actualCost = 0;
    const actualPeopleCost = new Map<string, number>();
    for (const x of people) {
      for (const [month, cost] of personActuals.get(x.id) ?? []) {
        const plannedCost = perPerson.get(x.id)!.months.get(month) ?? 0;
        const m = monthOf(`${month}-01`);
        m.cost += cost - plannedCost;
        m.actual = true;
        addCost(month, x.own ? 'own' : 'budget', -plannedCost);
        perPerson.get(x.id)!.months.set(month, cost);
        actualCost += cost;
        actualPeopleCost.set(x.id, (actualPeopleCost.get(x.id) ?? 0) + cost);
      }
    }
    // A position-level actual replaces the whole position's days and cost for its month.
    for (const [month, a] of positionActuals.get(p.id) ?? []) {
      const m = monthOf(`${month}-01`);
      const chargedRatio = m.days > 0 ? m.chargedDays / m.days : share;
      const personDays = [...perPerson.values()].reduce((s, pp) => s + (pp.monthDays.get(month) ?? 0), 0);
      // Any person actuals in this month are superseded.
      for (const x of people) {
        const prior = personActuals.get(x.id)?.get(month);
        if (!prior) continue;
        actualCost -= prior;
        actualPeopleCost.set(x.id, (actualPeopleCost.get(x.id) ?? 0) - prior);
      }
      m.days = a.days;
      m.chargedDays = a.days * chargedRatio;
      m.unfilledChargedDays = 0;
      m.cost = a.cost;
      m.actual = true;
      bucketCost.set(month, { own: 0, budget: 0 });
      unfilledDaysBy.set(month, Math.max(0, a.days - personDays));
      actualCost += a.cost;
    }

    let days = 0;
    let chargedDays = 0;
    let unfilledCharged = 0;
    for (const m of Object.values(months)) {
      m.revenue = m.chargedDays * clientRate;
      days += m.days;
      chargedDays += m.chargedDays;
      unfilledCharged += m.unfilledChargedDays;
    }

    // Bonus: a fraction of the salary earned over the days on the program, paid in one month.
    // Each person on their own salary and days (unless forfeited); open seats at the budget salary.
    const bonusMonth = p.bonusMonth ?? (lastDay ? lastDay.slice(0, 7) : null);
    const personResults: TeamPersonResult[] = [];
    let bonus = 0;
    const payBonus = (month: string | null, amount: number, b: Bucket) => {
      if (!amount || !month) return;
      monthOf(`${month}-01`).cost += amount;
      addCost(month, b, amount);
      bonus += amount;
    };
    for (const x of people) {
      const pp = perPerson.get(x.id)!;
      const salary = x.own ? x.annualSalary : p.annualSalary;
      const own = isEmployee && keepsBonus(x) && plan.workingDaysPerYear > 0 ? (salary * bonusPct * pp.days) / plan.workingDaysPerYear : 0;
      payBonus(p.bonusMonth ?? x.last.slice(0, 7), own, x.own ? 'own' : 'budget');
      const cost = [...pp.months.values()].reduce((s, v) => s + v, 0) + own;
      personResults.push({
        id: x.id, positionId: p.id, name: x.name, status: x.status, start: x.start, end: x.last, endReason: x.endReason,
        days: pp.days, chargedDays: pp.charged, revenue: pp.charged * clientRate, dayCost: x.pay, payKnown: x.own, bonus: own, cost,
        actualCost: actualPeopleCost.get(x.id) ?? 0, unbilledDays: pp.unbilled,
      });
    }
    const unfilledDays = [...unfilledDaysBy.values()].reduce((s, v) => s + v, 0);
    payBonus(bonusMonth, isEmployee && plan.workingDaysPerYear > 0 ? (p.annualSalary * bonusPct * unfilledDays) / plan.workingDaysPerYear : 0, 'budget');

    const revenue = chargedDays * clientRate;
    const cost = Object.values(months).reduce((s, m) => s + m.cost, 0);
    const unfilledRevenue = unfilledCharged * clientRate;
    const earnedRevenue = Math.min(revenue - unfilledRevenue, earnedDays * clientRate);
    const firmRevenue = revenue - unfilledRevenue - earnedRevenue;

    // Seats on the reference day: the as-of date while the plan runs, else the next planned day.
    const refDay = planned.has(asOf) ? asOf : planDays.find((d) => d >= asOf) ?? null;
    const atRef = refDay ? working(refDay) : [];
    const plannedAtRef = refDay ? planned.get(refDay)! : 0;
    const openAtRef = Math.max(0, plannedAtRef - atRef.length);
    const seats: TeamSeats = {
      day: refDay,
      planned: plannedAtRef,
      filled: atRef.length,
      offers: atRef.filter((x) => x.status === 'Offer').length,
      open: openAtRef,
      gap: refDay && opening && (!opening.expectedFrom || opening.expectedFrom > refDay) ? openAtRef : 0,
    };

    let check = 'OK';
    if (planDays.length === 0) check = 'No headcount planned';
    else if (chargedDays > 0 && clientRate === 0) check = 'Charged but no client rate';
    else if (!p.tier) check = 'Missing quantity tier';
    else if (opening?.late) check = 'Seat open past its expected start';
    else if (unbilledDays > 0) check = 'People do not match the plan';
    else if (costEstimated) check = isEmployee ? 'No salary, cost estimated' : 'No day cost, cost estimated';
    else if (dayCost === 0) check = isEmployee ? 'No salary' : 'No day cost';

    positions.push({
      id: p.id, area: p.area, title: p.title, employment: p.employment, tier: String(p.tier), days, chargedDays, clientRate, clientStatus,
      dayCost, costEstimated, estimateMargin, bonus, bonusMonth: bonus ? bonusMonth : null, revenue, earnedRevenue, firmRevenue, unfilledRevenue,
      cost, actualCost, gapDays, gapRevenue, unbilledDays, unbilledSpans, seats, opening, people: personResults, firstDay, lastDay, months, check,
    });

    // Two rows for ranges: people (the position's tier) and open seats (one tier less firm).
    const plannedOwn = [...bucketCost.values()].reduce((s, c) => s + c.own, 0);
    const plannedBudget = [...bucketCost.values()].reduce((s, c) => s + c.budget, 0);
    const tier = String(p.tier);
    const budgetBasis = costEstimated ? SUPPLIER_TIERS[0]! : SUPPLIER_TIERS[1]!;
    const filledRevenue = revenue - unfilledRevenue;
    const base = { discipline: 'team' as const, lineId: teamLineId(p.area), clientRate, check };
    rows.push(
      applyRanges(bands, {
        ...base, code: p.id, quantity: chargedDays - unfilledCharged, tier, costRate: dayCost, revenue: filledRevenue, cost: plannedOwn,
        clientStatus: filledRevenue > 0 ? clientStatus : '',
        // Pay entered for a person is known (a contractor's agreed day cost likewise).
        supplierBasis: plannedOwn > 0 ? SUPPLIER_TIERS[2]! : budgetBasis,
      }),
    );
    if (unfilledRevenue > 0 || plannedBudget > 0)
      rows.push(
        applyRanges(bands, {
          ...base, code: `${p.id}:open`, quantity: unfilledCharged, tier: unfilledRevenue > 0 ? lowerTier(bands, tier) : tier, costRate: dayCost,
          revenue: unfilledRevenue, cost: plannedBudget, clientStatus: unfilledRevenue > 0 ? clientStatus : '',
          // Budget pay is an assumption until a person's own pay replaces it; an estimate is a fallback.
          supplierBasis: !isEmployee && !costEstimated ? SUPPLIER_TIERS[1]! : budgetBasis,
        }),
      );
  }

  const lines: LineResult[] = [];
  const areas = [...new Set(plan.positions.map((p) => p.area))];
  for (const area of areas) {
    const ps = positions.filter((p) => p.area === area);
    const rs = rows.filter((r) => r.lineId === teamLineId(area));
    lines.push(teamLine(area, ps, rs));
  }
  return { positions, rows, lines };
}

function teamLine(area: string, ps: TeamPositionResult[], rs: PricedRow[]): LineResult {
  const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
  const revenue = sum(ps, (p) => p.revenue);
  const plannedCost = sum(rs, (r) => r.cost);
  const actualCost = sum(ps, (p) => p.actualCost);
  const cost = plannedCost + actualCost;
  const agreed = sum(rs.filter((r) => r.clientStatus === 'Agreed'), (r) => r.revenue);
  const signed = sum(rs.filter((r) => r.supplierBasis === 'Signed'), (r) => r.cost);
  const quoted = sum(rs.filter((r) => r.supplierBasis === 'Quoted'), (r) => r.cost);
  const dRev = sum(rs, (r) => r.downsideRevenue);
  const uRev = sum(rs, (r) => r.upsideRevenue);
  const dCost = sum(rs, (r) => r.downsideCost);
  const uCost = sum(rs, (r) => r.upsideCost);

  const profile = new Map<string, { revenue: number; cost: number }>();
  for (const p of ps)
    for (const [month, m] of Object.entries(p.months)) {
      const cur = profile.get(month) ?? { revenue: 0, cost: 0 };
      profile.set(month, { revenue: cur.revenue + m.revenue, cost: cur.cost + m.cost });
    }
  const months = [...profile.keys()].sort();
  const flagged = ps.find((p) => p.check !== 'OK');

  return {
    id: teamLineId(area),
    venue: TEAM_VENUE,
    workstream: area,
    category: TEAM_VENUE,
    subcategory: '',
    startMonth: months[0] ?? null,
    endMonth: months[months.length - 1] ?? null,
    assumedRevenue: 0,
    assumedMargin: 0,
    rcRevenue: revenue,
    rcCost: plannedCost,
    rcDownsideRevenue: dRev,
    rcDownsideCost: dCost,
    rcUpsideRevenue: uRev,
    rcUpsideCost: uCost,
    rcRevenueAgreed: agreed,
    rcCostSigned: signed,
    rcCostQuoted: quoted,
    budgetApproved: 0,
    fixedContract: 0,
    invoiced: 0,
    pendingCOs: 0,
    revenueEac: revenue,
    revenueBasis: 'Rate card',
    marginUncommitted: revenue > 0 ? 1 - cost / revenue : 0,
    marginSource: 'Rate cards',
    committedCost: actualCost,
    supplierInvoiced: actualCost,
    sellValueCovered: 0,
    uncommittedRevenue: revenue,
    etc: plannedCost,
    costEac: cost,
    grossProfit: revenue - cost,
    gpPct: revenue ? (revenue - cost) / revenue : 0,
    revInvoiced: 0,
    revFixedContract: 0,
    revRateCardAgreed: agreed,
    revRateCardNotAgreed: revenue - agreed,
    revBudgetApproved: 0,
    revAssumption: 0,
    costActual: actualCost,
    costOpenPO: 0,
    costSigned: signed,
    costQuoted: quoted,
    costFallback: plannedCost - signed - quoted,
    downsideRevenue: dRev,
    downsideCost: actualCost + dCost,
    upsideRevenue: uRev,
    upsideCost: actualCost + uCost,
    monthsPhased: months.length,
    check: flagged ? `${flagged.title}: ${flagged.check}` : 'OK',
    profile: months.map((month) => ({ month, ...profile.get(month)! })),
  };
}

/**
 * The plan raised to cover the people working: each week's headcount becomes
 * the larger of the plan and the people working that week (person-days over
 * the week's working days). Weeks are never lowered, so open seats stay
 * planned. Days outside any planned week go into weeks starting on Monday.
 */
export function matchPlanToPeople(
  weeks: Record<string, number>,
  people: Pick<TeamPerson, 'start' | 'end'>[],
  daysPerWeek: number,
): Record<string, number> {
  const workingDays = Math.ceil(daysPerWeek);
  const isWorkDay = workCalendar(weeks, workingDays);
  // Each day of a planned week (all seven) belongs to that week.
  const weekOf = new Map<string, string>();
  let planEnd = null as string | null;
  for (const [week, headcount] of Object.entries(weeks)) {
    const start = parse(week);
    if (Number.isNaN(start)) continue;
    for (let d = 0; d < 7; d++) weekOf.set(iso(start + d * DAY), week);
    const last = iso(start + (workingDays - 1) * DAY);
    if (headcount > 0 && (!planEnd || last > planEnd)) planEnd = last;
  }
  const personDays = new Map<string, number>();
  for (const x of people) {
    const last = x.end ?? planEnd ?? x.start;
    for (let t = parse(x.start), n = 0; t <= parse(last) && n < MAX_PERSON_DAYS; t += DAY, n++) {
      const day = iso(t);
      if (!isWorkDay(day)) continue;
      const dow = (new Date(t).getUTCDay() + 6) % 7;
      const week = weekOf.get(day) ?? iso(t - dow * DAY);
      personDays.set(week, (personDays.get(week) ?? 0) + 1);
    }
  }
  const out: Record<string, number> = { ...weeks };
  for (const [week, n] of personDays) {
    const headcount = Math.round((n / workingDays) * 100) / 100;
    if (headcount > (out[week] ?? 0)) out[week] = headcount;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Like `matchPlanToPeople`, but only adds weeks the plan doesn't have (or has
 * at zero), leaving every planned week as it is. Used when people work weeks
 * the plan left empty and those days are to be recorded as not charged.
 */
export function addMissingWeeks(weeks: Record<string, number>, people: Pick<TeamPerson, 'start' | 'end'>[], daysPerWeek: number): Record<string, number> {
  const matched = matchPlanToPeople(weeks, people, daysPerWeek);
  return Object.fromEntries(Object.entries(matched).filter(([w]) => !(weeks[w]! > 0)).concat(Object.entries(weeks).filter(([, n]) => n > 0)).sort(([a], [b]) => a.localeCompare(b)));
}

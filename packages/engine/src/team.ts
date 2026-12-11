// The program team plan: positions with a weekly headcount, costed from pay
// (salary + benefits + end-of-project bonus, or a contractor day cost) and
// charged to the client at the role's client day rate, in full, in part or
// not at all. Each workstream's positions become one line whose phasing comes
// from the headcount profile rather than an even spread.

import type { LineResult } from './lines.js';
import { applyRanges, type PricedRow } from './quantities.js';
import { CLIENT_TIERS, SUPPLIER_TIERS, type RateBook } from './rates.js';
import type { Bands, TeamPlan, TeamPosition } from './types.js';

export interface TeamMonth {
  days: number;
  chargedDays: number;
  revenue: number;
  /** Pay cost for the month: actual where recorded, else planned. Bonus included in its month. */
  cost: number;
  /** True when the month's cost is a recorded actual. */
  actual: boolean;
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
  dayCost: number;
  /**
   * True when the position has no pay figures (no salary, or no contractor day
   * cost) and its day cost is estimated from the charge-out role's client rate
   * and that item's fallback margin. Real pay replaces the estimate once entered.
   */
  costEstimated: boolean;
  /** The fallback margin used for the estimate, else 0. */
  estimateMargin: number;
  bonus: number;
  bonusMonth: string | null;
  revenue: number;
  cost: number;
  actualCost: number;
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

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const parse = (d: string) => Date.parse(`${d}T00:00:00Z`);

function inWindows(day: string, p: TeamPosition) {
  return p.unchargedWindows.some((w) => day >= w.from && day <= w.to);
}

export function priceTeam(plan: TeamPlan, book: RateBook, bands: Bands, assumption: (id: string) => number): TeamResult {
  const actualsBy = new Map<string, Map<string, { days: number; cost: number }>>();
  for (const a of plan.actuals ?? []) {
    const m = actualsBy.get(a.positionId) ?? new Map();
    const cur = m.get(a.month) ?? { days: 0, cost: 0 };
    m.set(a.month, { days: cur.days + a.days, cost: cur.cost + a.cost });
    actualsBy.set(a.positionId, m);
  }

  const positions: TeamPositionResult[] = [];
  const rows: PricedRow[] = [];

  for (const p of plan.positions) {
    const item = p.roleCode ? book.items.get(p.roleCode) : undefined;
    const clientRate = item?.clientRate ?? 0;
    const clientStatus = !p.roleCode ? '' : clientRate === 0 ? 'Missing' : CLIENT_TIERS[item?.clientRank ?? 0]!;
    const benefits = p.benefitsAssumptionId ? assumption(p.benefitsAssumptionId) : 0;
    const bonusPct = p.bonusAssumptionId ? assumption(p.bonusAssumptionId) : 0;
    const isEmployee = p.employment === 'Employee';
    const payDayCost = isEmployee
      ? plan.workingDaysPerYear > 0 ? (p.annualSalary * (1 + benefits)) / plan.workingDaysPerYear : 0
      : p.dayCost;
    // No pay figures yet: estimate the day cost from the role's client rate at its fallback margin.
    const costEstimated = !(payDayCost > 0) && clientRate > 0;
    const estimateMargin = costEstimated ? item?.fallbackMargin ?? 0 : 0;
    const dayCost = costEstimated ? clientRate * (1 - estimateMargin) : payDayCost;
    const share = Math.min(1, Math.max(0, p.chargedShare));

    const months: Record<string, TeamMonth> = {};
    let firstDay = null as string | null;
    let lastDay = null as string | null;
    for (const [week, headcount] of Object.entries(p.weeks).sort(([a], [b]) => a.localeCompare(b))) {
      if (!(headcount > 0)) continue;
      const start = parse(week);
      if (Number.isNaN(start)) continue;
      for (let d = 0; d < plan.daysPerWeek; d++) {
        const day = iso(start + d * DAY);
        const month = day.slice(0, 7);
        const m = (months[month] ??= { days: 0, chargedDays: 0, revenue: 0, cost: 0, actual: false });
        const charged = inWindows(day, p) ? 0 : share;
        m.days += headcount;
        m.chargedDays += headcount * charged;
        m.cost += headcount * dayCost;
        firstDay = firstDay && firstDay < day ? firstDay : day;
        lastDay = lastDay && lastDay > day ? lastDay : day;
      }
    }

    // Recorded actuals replace the plan's cost (and days) for their month.
    let actualCost = 0;
    for (const [month, a] of actualsBy.get(p.id) ?? []) {
      const m = (months[month] ??= { days: 0, chargedDays: 0, revenue: 0, cost: 0, actual: false });
      const chargedRatio = m.days > 0 ? m.chargedDays / m.days : share;
      m.days = a.days;
      m.chargedDays = a.days * chargedRatio;
      m.cost = a.cost;
      m.actual = true;
      actualCost += a.cost;
    }

    let days = 0;
    let chargedDays = 0;
    for (const m of Object.values(months)) {
      m.revenue = m.chargedDays * clientRate;
      days += m.days;
      chargedDays += m.chargedDays;
    }

    // Bonus: a fraction of the salary earned over the days on the program, paid in one month.
    const bonus = isEmployee && plan.workingDaysPerYear > 0 ? (p.annualSalary * bonusPct * days) / plan.workingDaysPerYear : 0;
    const bonusMonth = p.bonusMonth ?? (lastDay ? lastDay.slice(0, 7) : null);
    if (bonus && bonusMonth) {
      const m = (months[bonusMonth] ??= { days: 0, chargedDays: 0, revenue: 0, cost: 0, actual: false });
      m.cost += bonus;
    }

    const revenue = chargedDays * clientRate;
    const cost = Object.values(months).reduce((s, m) => s + m.cost, 0);

    let check = 'OK';
    if (days === 0) check = 'No headcount planned';
    else if (chargedDays > 0 && clientRate === 0) check = 'Charged but no client rate';
    else if (!p.tier) check = 'Missing quantity tier';
    else if (costEstimated) check = isEmployee ? 'No salary, cost estimated' : 'No day cost, cost estimated';
    else if (dayCost === 0) check = isEmployee ? 'No salary' : 'No day cost';

    positions.push({
      id: p.id, area: p.area, title: p.title, employment: p.employment, tier: String(p.tier), days, chargedDays, clientRate, clientStatus,
      dayCost, costEstimated, estimateMargin, bonus, bonusMonth: bonus ? bonusMonth : null, revenue, cost, actualCost, firstDay, lastDay, months, check,
    });
    rows.push(
      applyRanges(bands, {
        discipline: 'team',
        lineId: teamLineId(p.area),
        code: p.id,
        quantity: days,
        tier: String(p.tier),
        clientRate,
        costRate: dayCost,
        revenue,
        cost: cost - actualCost,
        clientStatus: revenue > 0 ? clientStatus : '',
        // Salaried pay is known; a contractor's day cost is treated as quoted; an estimate is a fallback.
        supplierBasis: costEstimated ? SUPPLIER_TIERS[0]! : isEmployee ? SUPPLIER_TIERS[2]! : SUPPLIER_TIERS[1]!,
        check,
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

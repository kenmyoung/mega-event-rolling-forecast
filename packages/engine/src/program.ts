// Program-level calculation: runs every line and builds the reporting views
// (Section 6): KPIs, forecast at completion, confidence ladders, certainty
// grids, breakdowns, contingency, phasing, bridge and model health.

import { gpBridge } from './compare.js';
import { computeExpenseLine, computeLine, priceExpenseRows, type LineResult, type PricedExpenseRow } from './lines.js';
import { priceRows, type PricedRow } from './quantities.js';
import { assumptionResolver, resolveRates, SUPPLY_NO_QUOTE, SUPPLY_UNASSIGNED, type RateBook } from './rates.js';
import { priceTeam, type TeamResult } from './team.js';
import type { ForecastLine, ProgramInput, Risk } from './types.js';

export interface Scenario {
  revenue: number;
  cost: number;
  grossProfit: number;
  gpPct: number;
  openRisk: number;
  managementReserve: number;
  riskAdjustedGp: number;
  riskAdjustedGpPct: number;
}

export interface Breakdown {
  revenueEac: number;
  costEac: number;
  grossProfit: number;
  gpPct: number;
}

export interface ProgramResult {
  rates: RateBook;
  rows: PricedRow[];
  /** Cost rows on Expense lines. */
  expenseRows: PricedExpenseRow[];
  /** Forecast lines, then one line per workstream on the team plan. */
  lines: LineResult[];
  totals: LineResult;
  team: TeamResult;
  kpis: {
    revenueEac: number;
    costEac: number;
    grossProfit: number;
    gpPct: number;
    riskAdjustedGpPct: number;
    downsideGpPct: number;
    pctRevenueRateCard: number;
    pctCostCommitted: number;
  };
  atCompletion: { expected: Scenario; downside: Scenario; upside: Scenario };
  contingency: {
    budget: number;
    drawn: number;
    remaining: number;
    requiredForOpenRisks: number;
    surplus: number;
    openRisks: number;
  };
  /** Revenue by tier, firmest first. Actual is what the client has been invoiced. */
  revenueLadder: { actual: number; approved: number; submitted: number; estimate: number; allowance: number };
  costLadder: { actual: number; openPO: number; signed: number; quoted: number; fallback: number };
  /** Counted rate-card revenue by the line's tier × client-rate status. */
  revenueGrid: Record<string, Record<string, number>>;
  /** Counted rate-card cost by the line's tier × supplier basis. */
  costGrid: Record<string, Record<string, number>>;
  byVenue: Record<string, Breakdown>;
  byWorkstream: Record<string, Breakdown>;
  phasing: PhasingSeries & {
    /** The window widened to cover every month any line touches, for a full-timeline view. */
    timeline: PhasingSeries;
  };
  bridge: {
    priorGrossProfit: number;
    steps: Record<string, { revenue: number; cost: number; gp: number }>;
    currentGrossProfit: number;
  } | null;
  health: {
    proposedChanges: number;
    itemsOnFallback: number;
    /**
     * Rate-card items that forecast quantity rows actually use and that are still costed on a
     * fallback target margin (mix rows count their fallback components). Team positions are left
     * out: their cost comes from pay, and `teamWithoutPay` covers the ones without it.
     */
    fallbackItemsInUse: string[];
    /** Items on quantity rows that have several live quotes and no supplier assignment reaching the row: costed at the dearest quote. */
    suppliersUnassigned: string[];
    /** Items on quantity rows whose assigned supplier has no live quote for them. */
    suppliersWithoutQuote: string[];
    /** The configured phasing window, first and last month. */
    phasingPeriod: { start: string; end: string };
    /** Rate-card lines still at Allowance that have quantity rows: the estimate is not marked ready, so the rows are not counted. */
    estimatesNotReady: number;
    linesFlagged: number;
    rowsFlagged: number;
    unphasedEac: number;
    /** Team positions with revenue but no pay figures, so their cost is estimated (or missing). */
    teamWithoutPay: number;
    /** Planned team cost estimated from rate-card margins rather than pay. */
    teamEstimatedCost: number;
    /** Team positions with a seat still open after it was due. */
    teamSeatsLate: number;
    /** Team positions whose people work outside the planned headcount (not billed). */
    teamOffPlan: number;
    /** People's one-time costs set to more than double the rule's own amount. */
    oneTimeHighOverrides: number;
    /** People's one-time costs with no amount paid recorded 3 months or more after they started. */
    oneTimeUnpaid: number;
    /** Expense lines with no cost rows. */
    expenseNoRows: number;
    /** Expense lines with more committed on POs than their cost rows plan. */
    expenseOverPlan: number;
  };
}

export const pert = (r: Risk) => (r.min + 4 * r.mostLikely + r.max) / 6;

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
}

export interface PhasingSeries {
  months: string[];
  revenue: number[];
  cost: number[];
  /** EAC not placed in any of `months`. */
  unphasedRevenue: number;
  unphasedCost: number;
}

/** One-time team costs that need a look: large overrides, and costs still unpaid 3 months after a start. */
function oneTimeHealth(team: TeamResult, asOfDate: string) {
  const due = addMonths(asOfDate.slice(0, 7), -3);
  let oneTimeHighOverrides = 0;
  let oneTimeUnpaid = 0;
  for (const p of team.positions)
    for (const x of p.people)
      for (const o of x.oneTime) {
        if (o.override !== null && o.forecast > 0 && o.override > 2 * o.forecast) oneTimeHighOverrides++;
        if (o.actual === null && o.amount > 0 && x.start.slice(0, 7) <= due) oneTimeUnpaid++;
      }
  return { oneTimeHighOverrides, oneTimeUnpaid };
}

function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

const NUMERIC_KEYS = [
  'assumedRevenue', 'rcRevenue', 'rcCost', 'rcDownsideRevenue', 'rcDownsideCost', 'rcUpsideRevenue', 'rcUpsideCost',
  'rcRevenueAgreed', 'rcCostSigned', 'rcCostQuoted', 'amount', 'invoiced', 'uncountedRevenue', 'uncountedCost',
  'revenueEac', 'committedCost', 'supplierInvoiced', 'sellValueCovered', 'uncommittedRevenue', 'etc', 'costEac',
  'grossProfit', 'revActual', 'revApproved', 'revSubmitted', 'revEstimate', 'revAllowance', 'revRateCard',
  'costActual', 'costOpenPO', 'costSigned', 'costQuoted', 'costFallback', 'downsideRevenue',
  'downsideCost', 'upsideRevenue', 'upsideCost',
] as const;

function totalOf(lines: LineResult[]): LineResult {
  const t = { id: 'TOTAL', venue: '', workstream: '', category: '', subcategory: '', tier: '' } as Record<string, unknown>;
  for (const k of NUMERIC_KEYS) t[k] = lines.reduce((s, l) => s + l[k], 0);
  const r = t as unknown as LineResult;
  r.gpPct = r.revenueEac === 0 ? 0 : r.grossProfit / r.revenueEac;
  return r;
}

function breakdown(lines: LineResult[], key: (l: LineResult) => string): Record<string, Breakdown> {
  const out: Record<string, Breakdown> = {};
  for (const [k, ls] of groupBy(lines, key)) {
    const revenueEac = ls.reduce((s, l) => s + l.revenueEac, 0);
    const costEac = ls.reduce((s, l) => s + l.costEac, 0);
    out[k] = { revenueEac, costEac, grossProfit: revenueEac - costEac, gpPct: revenueEac ? (revenueEac - costEac) / revenueEac : 0 };
  }
  return out;
}

export function calculateProgram(input: ProgramInput): ProgramResult {
  const set = input.settings.assumptionSet;
  const rates = resolveRates({ ...input, assumptionSet: set });
  const lineIds = new Set(input.lines.map((l) => l.id));
  const rows = priceRows(input, rates, input.bands, input.lines);
  const assumption = assumptionResolver(input.assumptions, set);

  const rowsByLine = groupBy(rows, (r) => r.lineId);
  const commitByLine = groupBy(input.commitments, (c) => c.lineId);
  const poByLine = groupBy(input.purchaseOrders, (p) => p.lineId);

  const expenseRows = priceExpenseRows((input.expenseRows ?? []).filter((r) => lineIds.has(r.lineId)), input.bands, assumption);
  const expenseByLine = groupBy(expenseRows, (r) => r.lineId);
  const forecastLines = input.lines.map((line) =>
    line.model === 'Expense'
      ? computeExpenseLine(line, { rows: expenseByLine.get(line.id) ?? [], pos: poByLine.get(line.id) ?? [], bands: input.bands })
      : computeLine(line, {
      rows: rowsByLine.get(line.id) ?? [],
      commitments: commitByLine.get(line.id) ?? [],
      pos: poByLine.get(line.id) ?? [],
      assumption,
      bands: input.bands,
    }),
  );
  const team: TeamResult = input.team
    ? priceTeam(input.team, rates, input.bands, assumption, input.settings.asOfDate)
    : { positions: [], rows: [], lines: [], oneTime: [] };
  const lines = [...forecastLines, ...team.lines];
  const t = totalOf(lines);

  // Risk and reserve.
  const open = input.risks.filter((r) => r.status === 'Open');
  const riskExpected = open.reduce((s, r) => s + r.probability * pert(r), 0);
  const riskDownside = open.reduce((s, r) => s + r.probability * r.max, 0);
  const riskUpside = open.reduce((s, r) => s + r.probability * r.min, 0);
  const mr = input.settings.managementReservePct;

  const scenario = (revenue: number, cost: number, openRisk: number): Scenario => {
    const grossProfit = revenue - cost;
    const managementReserve = mr * cost;
    const riskAdjustedGp = grossProfit - openRisk - managementReserve;
    return {
      revenue,
      cost,
      grossProfit,
      gpPct: revenue ? grossProfit / revenue : 0,
      openRisk,
      managementReserve,
      riskAdjustedGp,
      riskAdjustedGpPct: revenue ? riskAdjustedGp / revenue : 0,
    };
  };
  const atCompletion = {
    expected: scenario(t.revenueEac, t.costEac, riskExpected),
    downside: scenario(t.downsideRevenue, t.downsideCost, riskDownside),
    upside: scenario(t.upsideRevenue, t.upsideCost, riskUpside),
  };

  const drawn = input.drawdowns.reduce((s, d) => s + d.amount, 0);
  const remaining = input.settings.contingencyBudget - drawn;

  // Certainty grids over the rate-card scope that counts.
  const qTiers = Object.keys(input.bands.quantity);
  const revenueGrid: Record<string, Record<string, number>> = {};
  const costGrid: Record<string, Record<string, number>> = {};
  for (const q of qTiers) {
    revenueGrid[q] = { Agreed: 0, Submitted: 0, Draft: 0 };
    costGrid[q] = { Signed: 0, Quoted: 0, Estimated: 0 };
  }
  for (const r of [...rows, ...team.rows]) {
    if (!r.counted) continue;
    const rg = revenueGrid[r.tier];
    if (rg && r.clientStatus in rg) rg[r.clientStatus]! += r.revenue;
    const cg = costGrid[r.tier];
    if (cg && r.supplierBasis in cg) cg[r.supplierBasis]! += r.cost;
  }

  // Phasing: a line's own profile where it has one, else a straight-line spread across its months.
  // `phasing` covers the program's configured window (the v3 behaviour); `phasing.timeline`
  // stretches that window to take in every month any line touches.
  const windowMonths = Array.from({ length: input.settings.phasingMonths }, (_, i) => addMonths(input.settings.phasingStart, i));
  let first = windowMonths[0]!;
  let last = windowMonths[windowMonths.length - 1]!;
  for (const l of lines) {
    const touched = l.profile ? l.profile.filter((p) => p.revenue !== 0 || p.cost !== 0).map((p) => p.month) : l.monthsPhased > 0 && l.startMonth && l.endMonth ? [l.startMonth, l.endMonth] : [];
    for (const m of touched) {
      if (m < first) first = m;
      if (m > last) last = m;
    }
  }
  const timelineMonths: string[] = [];
  for (let m = first; m <= last; m = addMonths(m, 1)) timelineMonths.push(m);
  const spread = (months: string[]) => {
    const revenue = months.map(() => 0);
    const cost = months.map(() => 0);
    const monthIndex = new Map(months.map((m, i) => [m, i]));
    for (const l of lines) {
      if (l.profile) {
        for (const p of l.profile) {
          const i = monthIndex.get(p.month);
          if (i === undefined) continue;
          revenue[i]! += p.revenue;
          cost[i]! += p.cost;
        }
        continue;
      }
      if (l.monthsPhased <= 0 || !l.startMonth || !l.endMonth) continue;
      months.forEach((m, i) => {
        if (m >= l.startMonth! && m <= l.endMonth!) {
          revenue[i]! += l.revenueEac / l.monthsPhased;
          cost[i]! += l.costEac / l.monthsPhased;
        }
      });
    }
    return {
      months,
      revenue,
      cost,
      unphasedRevenue: t.revenueEac - revenue.reduce((a, b) => a + b, 0),
      unphasedCost: t.costEac - cost.reduce((a, b) => a + b, 0),
    };
  };
  const timeline = spread(timelineMonths);
  const { months, revenue, cost, unphasedRevenue, unphasedCost } = spread(windowMonths);

  // Bridge vs prior snapshot, by workstream.
  const bridge: ProgramResult['bridge'] = input.priorSnapshot ? gpBridge(input.priorSnapshot.lines, lines) : null;

  return {
    rates,
    rows,
    expenseRows,
    lines,
    totals: t,
    team,
    kpis: {
      revenueEac: t.revenueEac,
      costEac: t.costEac,
      grossProfit: t.grossProfit,
      gpPct: t.gpPct,
      riskAdjustedGpPct: atCompletion.expected.riskAdjustedGpPct,
      downsideGpPct: atCompletion.downside.riskAdjustedGpPct,
      pctRevenueRateCard: t.revenueEac ? t.revRateCard / t.revenueEac : 0,
      pctCostCommitted: t.costEac ? (t.costActual + t.costOpenPO) / t.costEac : 0,
    },
    atCompletion,
    contingency: {
      budget: input.settings.contingencyBudget,
      drawn,
      remaining,
      requiredForOpenRisks: riskExpected,
      surplus: remaining - riskExpected,
      openRisks: open.length,
    },
    revenueLadder: { actual: t.revActual, approved: t.revApproved, submitted: t.revSubmitted, estimate: t.revEstimate, allowance: t.revAllowance },
    costLadder: { actual: t.costActual, openPO: t.costOpenPO, signed: t.costSigned, quoted: t.costQuoted, fallback: t.costFallback },
    revenueGrid,
    costGrid,
    byVenue: breakdown(lines, (l) => l.venue),
    byWorkstream: breakdown(lines, (l) => l.workstream),
    phasing: { months, revenue, cost, unphasedRevenue, unphasedCost, timeline },
    bridge,
    health: {
      proposedChanges:
        input.assumptions.filter((a) => a.status === 'Proposed').length +
        input.clientRates.filter((r) => r.lifecycle === 'Proposed').length,
      itemsOnFallback: [...rates.items.values()].filter((i) => i.costBasis === 'Estimated').length,
      fallbackItemsInUse: fallbackItemsInUse(rows, rates, input.mixComponents, input.lines),
      suppliersUnassigned: supplyFlagged(rows, SUPPLY_UNASSIGNED),
      suppliersWithoutQuote: supplyFlagged(rows, SUPPLY_NO_QUOTE),
      phasingPeriod: { start: windowMonths[0]!, end: windowMonths[windowMonths.length - 1]! },
      estimatesNotReady: forecastLines.filter((l, i) => input.lines[i]!.model === 'Rate card' && l.tier === 'Allowance' && (rowsByLine.get(l.id)?.length ?? 0) > 0).length,
      linesFlagged: lines.filter((l) => l.check !== 'OK').length,
      rowsFlagged: [...rows, ...team.rows].filter((r) => r.check !== 'OK').length,
      unphasedEac: Math.abs(unphasedRevenue) + Math.abs(unphasedCost),
      teamWithoutPay: team.positions.filter((p) => p.revenue > 0 && (p.costEstimated || p.dayCost === 0)).length,
      teamEstimatedCost: team.positions.filter((p) => p.costEstimated).reduce((s, p) => s + p.cost - p.actualCost, 0),
      teamSeatsLate: team.positions.filter((p) => p.opening?.late).length,
      teamOffPlan: team.positions.filter((p) => p.unbilledDays > 0).length,
      ...oneTimeHealth(team, input.settings.asOfDate),
      expenseNoRows: lines.filter((l) => l.expense && l.check === 'No cost rows').length,
      expenseOverPlan: lines.filter((l) => l.expense && l.check === 'Committed above plan').length,
    },
  };
}

/** Distinct item codes, sorted, behind quantity rows whose cost rests on a fallback margin. */
function fallbackItemsInUse(rows: PricedRow[], rates: RateBook, mixComponents: { mixCode: string; itemCode: string }[], lines: ForecastLine[]): string[] {
  const out = new Set<string>();
  const lineOf = new Map(lines.map((l) => [l.id, l]));
  for (const r of rows) {
    if (r.supplierBasis !== 'Estimated' || (r.quantity === 0 && r.cost === 0)) continue;
    // An item's basis can differ by place, so it is read where the row is.
    const line = lineOf.get(r.lineId);
    const at = line ? { lineId: line.id, venue: line.venue } : {};
    const onFallback = (code: string) => rates.itemAt(code, at)?.costBasis === 'Estimated';
    if (onFallback(r.code)) out.add(r.code);
    else if (rates.mixes.has(r.code)) for (const c of mixComponents) if (c.mixCode === r.code && onFallback(c.itemCode)) out.add(c.itemCode);
  }
  return [...out].sort();
}

/** Distinct item codes, sorted, behind quantity rows whose suppliers carry this flag. */
function supplyFlagged(rows: PricedRow[], flag: string): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.supply?.flag !== flag || (r.quantity === 0 && r.cost === 0)) continue;
    for (const code of r.supply.flagged) out.add(code);
  }
  return [...out].sort();
}

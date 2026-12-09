// Program-level calculation: runs every line and builds the reporting views
// (Section 6): KPIs, forecast at completion, confidence ladders, certainty
// grids, breakdowns, contingency, phasing, bridge and model health.

import { computeLine, type LineResult } from './lines.js';
import { priceRows, type PricedRow } from './quantities.js';
import { assumptionResolver, resolveRates, type RateBook } from './rates.js';
import type { ProgramInput, Risk } from './types.js';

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
  lines: LineResult[];
  totals: LineResult;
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
  revenueLadder: {
    invoiced: number;
    fixedContract: number;
    rateCardAgreed: number;
    rateCardNotAgreed: number;
    budgetApproved: number;
    assumption: number;
  };
  costLadder: { actual: number; openPO: number; signed: number; quoted: number; fallback: number };
  /** Rate-card revenue by quantity tier × client-rate status. */
  revenueGrid: Record<string, Record<string, number>>;
  /** Rate-card cost by quantity tier × supplier basis. */
  costGrid: Record<string, Record<string, number>>;
  byVenue: Record<string, Breakdown>;
  byWorkstream: Record<string, Breakdown>;
  phasing: { months: string[]; revenue: number[]; cost: number[]; unphasedRevenue: number; unphasedCost: number };
  bridge: {
    priorGrossProfit: number;
    steps: Record<string, { revenue: number; cost: number; gp: number }>;
    currentGrossProfit: number;
  } | null;
  health: {
    proposedChanges: number;
    itemsOnFallback: number;
    pendingCOs: number;
    linesFlagged: number;
    rowsFlagged: number;
    unphasedEac: number;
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

function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

const NUMERIC_KEYS = [
  'assumedRevenue', 'rcRevenue', 'rcCost', 'rcDownsideRevenue', 'rcDownsideCost', 'rcUpsideRevenue', 'rcUpsideCost',
  'rcRevenueAgreed', 'rcCostSigned', 'rcCostQuoted', 'budgetApproved', 'fixedContract', 'invoiced', 'pendingCOs',
  'revenueEac', 'committedCost', 'supplierInvoiced', 'sellValueCovered', 'uncommittedRevenue', 'etc', 'costEac',
  'grossProfit', 'revInvoiced', 'revFixedContract', 'revRateCardAgreed', 'revRateCardNotAgreed', 'revBudgetApproved',
  'revAssumption', 'costActual', 'costOpenPO', 'costSigned', 'costQuoted', 'costFallback', 'downsideRevenue',
  'downsideCost', 'upsideRevenue', 'upsideCost',
] as const;

function totalOf(lines: LineResult[]): LineResult {
  const t = { id: 'TOTAL', venue: '', workstream: '', category: '', subcategory: '' } as Record<string, unknown>;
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
  const rows = priceRows(input, rates, input.bands, lineIds);
  const assumption = assumptionResolver(input.assumptions, set);

  const rowsByLine = groupBy(rows, (r) => r.lineId);
  const commitByLine = groupBy(input.commitments, (c) => c.lineId);
  const poByLine = groupBy(input.purchaseOrders, (p) => p.lineId);

  const lines = input.lines.map((line) =>
    computeLine(line, {
      rows: rowsByLine.get(line.id) ?? [],
      commitments: commitByLine.get(line.id) ?? [],
      pos: poByLine.get(line.id) ?? [],
      assumption,
      bands: input.bands,
    }),
  );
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

  // Certainty grids over rate-card scope.
  const qTiers = Object.keys(input.bands.quantity);
  const revenueGrid: Record<string, Record<string, number>> = {};
  const costGrid: Record<string, Record<string, number>> = {};
  for (const q of qTiers) {
    revenueGrid[q] = { Agreed: 0, Submitted: 0, Proposed: 0 };
    costGrid[q] = { Signed: 0, Quoted: 0, Fallback: 0 };
  }
  for (const r of rows) {
    const rg = revenueGrid[r.tier];
    if (rg && r.clientStatus in rg) rg[r.clientStatus]! += r.revenue;
    const cg = costGrid[r.tier];
    if (cg && r.supplierBasis in cg) cg[r.supplierBasis]! += r.cost;
  }

  // Phasing: straight-line spread across each line's months.
  const months = Array.from({ length: input.settings.phasingMonths }, (_, i) => addMonths(input.settings.phasingStart, i));
  const revenue = months.map(() => 0);
  const cost = months.map(() => 0);
  for (const l of lines) {
    if (l.monthsPhased <= 0 || !l.startMonth || !l.endMonth) continue;
    months.forEach((m, i) => {
      if (m >= l.startMonth! && m <= l.endMonth!) {
        revenue[i]! += l.revenueEac / l.monthsPhased;
        cost[i]! += l.costEac / l.monthsPhased;
      }
    });
  }
  const unphasedRevenue = t.revenueEac - revenue.reduce((a, b) => a + b, 0);
  const unphasedCost = t.costEac - cost.reduce((a, b) => a + b, 0);

  // Bridge vs prior snapshot, by workstream.
  let bridge: ProgramResult['bridge'] = null;
  if (input.priorSnapshot) {
    const prior = input.priorSnapshot.lines;
    const priorGrossProfit = prior.reduce((s, l) => s + l.revenueEac - l.costEac, 0);
    const workstreams = [...new Set([...lines.map((l) => l.workstream), ...prior.map((l) => l.workstream)])];
    const steps: Record<string, { revenue: number; cost: number; gp: number }> = {};
    for (const w of workstreams) {
      const cur = lines.filter((l) => l.workstream === w);
      const old = prior.filter((l) => l.workstream === w);
      const dRev = cur.reduce((s, l) => s + l.revenueEac, 0) - old.reduce((s, l) => s + l.revenueEac, 0);
      const dCost = -(cur.reduce((s, l) => s + l.costEac, 0) - old.reduce((s, l) => s + l.costEac, 0));
      steps[w] = { revenue: dRev, cost: dCost, gp: dRev + dCost };
    }
    bridge = {
      priorGrossProfit,
      steps,
      currentGrossProfit: priorGrossProfit + Object.values(steps).reduce((s, x) => s + x.gp, 0),
    };
  }

  return {
    rates,
    rows,
    lines,
    totals: t,
    kpis: {
      revenueEac: t.revenueEac,
      costEac: t.costEac,
      grossProfit: t.grossProfit,
      gpPct: t.gpPct,
      riskAdjustedGpPct: atCompletion.expected.riskAdjustedGpPct,
      downsideGpPct: atCompletion.downside.riskAdjustedGpPct,
      pctRevenueRateCard: t.revenueEac ? (t.revRateCardAgreed + t.revRateCardNotAgreed) / t.revenueEac : 0,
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
    revenueLadder: {
      invoiced: t.revInvoiced,
      fixedContract: t.revFixedContract,
      rateCardAgreed: t.revRateCardAgreed,
      rateCardNotAgreed: t.revRateCardNotAgreed,
      budgetApproved: t.revBudgetApproved,
      assumption: t.revAssumption,
    },
    costLadder: { actual: t.costActual, openPO: t.costOpenPO, signed: t.costSigned, quoted: t.costQuoted, fallback: t.costFallback },
    revenueGrid,
    costGrid,
    byVenue: breakdown(lines, (l) => l.venue),
    byWorkstream: breakdown(lines, (l) => l.workstream),
    phasing: { months, revenue, cost, unphasedRevenue, unphasedCost },
    bridge,
    health: {
      proposedChanges:
        input.assumptions.filter((a) => a.status === 'Proposed').length +
        input.clientRates.filter((r) => r.lifecycle === 'Proposed').length,
      itemsOnFallback: [...rates.items.values()].filter((i) => i.costBasis === 'Fallback').length,
      pendingCOs: t.pendingCOs,
      linesFlagged: lines.filter((l) => l.check !== 'OK').length,
      rowsFlagged: rows.filter((r) => r.check !== 'OK').length,
      unphasedEac: Math.abs(unphasedRevenue) + Math.abs(unphasedCost),
    },
  };
}

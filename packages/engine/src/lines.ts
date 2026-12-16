// Sections 5.3–5.6 at line level: revenue EAC, margin, cost EAC, confidence
// splits and ranges for each forecast line.

import type { PricedRow } from './quantities.js';
import type { Band, Bands, ClientCommitment, ExpenseRow, ForecastLine, PurchaseOrder, RevenueBasis } from './types.js';

export interface LineResult {
  id: string;
  venue: string;
  workstream: string;
  category: string;
  subcategory: string;
  startMonth: string | null;
  endMonth: string | null;

  assumedRevenue: number;
  assumedMargin: number;
  rcRevenue: number;
  rcCost: number;
  rcDownsideRevenue: number;
  rcDownsideCost: number;
  rcUpsideRevenue: number;
  rcUpsideCost: number;
  rcRevenueAgreed: number;
  rcCostSigned: number;
  rcCostQuoted: number;

  budgetApproved: number;
  fixedContract: number;
  invoiced: number;
  pendingCOs: number;

  revenueEac: number;
  revenueBasis: RevenueBasis;
  marginUncommitted: number;
  marginSource: 'Rate cards' | 'Margin assumption';

  committedCost: number;
  supplierInvoiced: number;
  sellValueCovered: number;
  uncommittedRevenue: number;
  etc: number;
  costEac: number;
  grossProfit: number;
  gpPct: number;

  revInvoiced: number;
  revFixedContract: number;
  revRateCardAgreed: number;
  revRateCardNotAgreed: number;
  revBudgetApproved: number;
  revAssumption: number;

  costActual: number;
  costOpenPO: number;
  costSigned: number;
  costQuoted: number;
  costFallback: number;

  downsideRevenue: number;
  downsideCost: number;
  upsideRevenue: number;
  upsideCost: number;

  monthsPhased: number;
  check: string;
  /** An Expense line: cost only, from cost rows. */
  expense?: boolean;
  /** A team line's one-time costs (onboarding, equipment), included in costEac. */
  oneTimeCost?: number;
  /** Month-by-month amounts, when the line is phased from its own profile instead of evenly. */
  profile?: { month: string; revenue: number; cost: number }[];
}

const ZERO: Band = { low: 0, high: 0 };

/** Committed cost of one PO: 0 if cancelled, invoiced if closed, max(PO, invoiced) if open. */
export function poCommittedCost(po: PurchaseOrder): number {
  if (!po.status || po.status === 'Cancelled') return 0;
  if (po.status === 'Closed') return po.supplierInvoiced;
  return Math.max(po.amount, po.supplierInvoiced);
}

/** Inclusive month count between two 'YYYY-MM' months; 0 if either is missing. */
export function monthSpan(start: string | null, end: string | null): number {
  if (!start || !end) return 0;
  const [sy, sm] = start.split('-').map(Number) as [number, number];
  const [ey, em] = end.split('-').map(Number) as [number, number];
  return (ey - sy) * 12 + em - sm + 1;
}

export function computeLine(
  line: ForecastLine,
  ctx: {
    rows: PricedRow[];
    commitments: ClientCommitment[];
    pos: PurchaseOrder[];
    assumption: (id: string) => number;
    bands: Bands;
  },
): LineResult {
  const { rows, commitments, pos, bands } = ctx;
  const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
  const lump = (k: string) => bands.lumpSum[k] ?? ZERO;

  const assumedRevenue = ctx.assumption(line.revenueAssumptionId);
  const assumedMargin = ctx.assumption(line.marginAssumptionId);

  const rcRevenue = sum(rows, (r) => r.revenue);
  const rcCost = sum(rows, (r) => r.cost);
  const rcDownsideRevenue = sum(rows, (r) => r.downsideRevenue);
  const rcDownsideCost = sum(rows, (r) => r.downsideCost);
  const rcUpsideRevenue = sum(rows, (r) => r.upsideRevenue);
  const rcUpsideCost = sum(rows, (r) => r.upsideCost);
  const rcRevenueAgreed = sum(rows.filter((r) => r.clientStatus === 'Agreed'), (r) => r.revenue);
  const rcCostSigned = sum(rows.filter((r) => r.supplierBasis === 'Signed'), (r) => r.cost);
  const rcCostQuoted = sum(rows.filter((r) => r.supplierBasis === 'Quoted'), (r) => r.cost);

  const byType = (...types: string[]) => sum(commitments.filter((c) => types.includes(c.type)), (c) => c.amount);
  const budgetApproved = byType('Budget Approved');
  const fixedContract = byType('Fixed Contract', 'CO Approved');
  const invoiced = byType('Invoice');
  const pendingCOs = byType('CO Pending');

  // Revenue EAC: fixed contract on Fixed lines, else rate cards, else budget, else assumption.
  let revenueEac: number;
  let revenueBasis: RevenueBasis;
  if (line.model === 'Fixed' && fixedContract > 0) {
    revenueEac = fixedContract;
    revenueBasis = 'Fixed contract';
  } else if (rcRevenue > 0) {
    revenueEac = rcRevenue;
    revenueBasis = 'Rate card';
  } else if (budgetApproved > 0) {
    revenueEac = budgetApproved;
    revenueBasis = 'Budget approved';
  } else {
    revenueEac = assumedRevenue;
    revenueBasis = 'Assumption';
  }
  const marginUncommitted = rcRevenue > 0 ? 1 - rcCost / rcRevenue : assumedMargin;

  const committedCost = sum(pos, poCommittedCost);
  const livePos = pos.filter((p) => p.status !== 'Cancelled');
  const supplierInvoiced = sum(livePos, (p) => p.supplierInvoiced);
  const sellValueCovered = sum(livePos, (p) => p.sellValueCovered);
  const uncommittedRevenue = Math.max(0, revenueEac - sellValueCovered);
  const etc = uncommittedRevenue * (1 - marginUncommitted);
  const costEac = committedCost + etc;
  const grossProfit = revenueEac - costEac;

  // Revenue by confidence (sums to revenue EAC).
  const revInvoiced = Math.min(invoiced, revenueEac);
  const rest = revenueEac - revInvoiced;
  const revFixedContract = revenueBasis === 'Fixed contract' ? rest : 0;
  const revRateCardAgreed = revenueBasis === 'Rate card' ? (rest * rcRevenueAgreed) / rcRevenue : 0;
  const revRateCardNotAgreed = revenueBasis === 'Rate card' ? rest - revRateCardAgreed : 0;
  const revBudgetApproved = revenueBasis === 'Budget approved' ? rest : 0;
  const revAssumption = revenueBasis === 'Assumption' ? rest : 0;

  // Cost by confidence (sums to cost EAC).
  const costActual = supplierInvoiced;
  const costOpenPO = Math.max(0, committedCost - supplierInvoiced);
  const costSigned = rcCost > 0 ? (etc * rcCostSigned) / rcCost : 0;
  const costQuoted = rcCost > 0 ? (etc * rcCostQuoted) / rcCost : 0;
  const costFallback = etc - costSigned - costQuoted;

  // Ranges: rate-card scope scales by its rows' downside/upside ratio; lump sums use their bands.
  const rcScope = revRateCardAgreed + revRateCardNotAgreed;
  const downsideRevenue =
    revInvoiced +
    revFixedContract * (1 + lump('Fixed contract').low) +
    revBudgetApproved * (1 + lump('Budget approved').low) +
    revAssumption * (1 + lump('Assumption').low) +
    (rcRevenue > 0 ? (rcScope * rcDownsideRevenue) / rcRevenue : 0);
  const upsideRevenue =
    revInvoiced +
    revFixedContract * (1 + lump('Fixed contract').high) +
    revBudgetApproved * (1 + lump('Budget approved').high) +
    revAssumption * (1 + lump('Assumption').high) +
    (rcRevenue > 0 ? (rcScope * rcUpsideRevenue) / rcRevenue : 0);
  const downsideCost =
    costActual +
    costOpenPO * (1 + lump('PO issued').high) +
    (rcCost > 0 ? (etc * rcDownsideCost) / rcCost : etc * (1 + lump('Margin assumption').high));
  const upsideCost =
    costActual +
    costOpenPO * (1 + lump('PO issued').low) +
    (rcCost > 0 ? (etc * rcUpsideCost) / rcCost : etc * (1 + lump('Margin assumption').low));

  const monthsPhased = monthSpan(line.startMonth, line.endMonth);

  let check = 'OK';
  if (rcRevenue === 0 && assumedRevenue === 0 && budgetApproved === 0 && fixedContract === 0)
    check = 'No quantities or revenue assumption';
  else if (rcRevenue === 0 && assumedMargin === 0) check = 'Missing margin assumption';
  else if (sellValueCovered > revenueEac + 0.5) check = 'PO cover exceeds revenue EAC';
  else if (budgetApproved > 0 && revenueEac > budgetApproved + 0.5) check = 'EAC exceeds client budget';
  else if (monthsPhased <= 0) check = 'Missing / invalid phasing dates';

  return {
    id: line.id,
    venue: line.venue,
    workstream: line.workstream,
    category: line.category,
    subcategory: line.subcategory,
    startMonth: line.startMonth,
    endMonth: line.endMonth,
    assumedRevenue,
    assumedMargin,
    rcRevenue,
    rcCost,
    rcDownsideRevenue,
    rcDownsideCost,
    rcUpsideRevenue,
    rcUpsideCost,
    rcRevenueAgreed,
    rcCostSigned,
    rcCostQuoted,
    budgetApproved,
    fixedContract,
    invoiced,
    pendingCOs,
    revenueEac,
    revenueBasis,
    marginUncommitted,
    marginSource: rcRevenue > 0 ? 'Rate cards' : 'Margin assumption',
    committedCost,
    supplierInvoiced,
    sellValueCovered,
    uncommittedRevenue,
    etc,
    costEac,
    grossProfit,
    gpPct: revenueEac === 0 ? 0 : grossProfit / revenueEac,
    revInvoiced,
    revFixedContract,
    revRateCardAgreed,
    revRateCardNotAgreed,
    revBudgetApproved,
    revAssumption,
    costActual,
    costOpenPO,
    costSigned,
    costQuoted,
    costFallback,
    downsideRevenue,
    downsideCost,
    upsideRevenue,
    upsideCost,
    monthsPhased,
    check,
  };
}

/** A priced cost row on an Expense line. */
export interface PricedExpenseRow {
  id: string;
  lineId: string;
  unitCost: number;
  cost: number;
  basis: string;
  month: string | null;
  downsideCost: number;
  upsideCost: number;
}

const addMonth = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};

/** Prices Expense-line cost rows: quantity × unit cost (from its assumption when set), ranged by the supplier-rate band of its basis. */
export function priceExpenseRows(rows: ExpenseRow[], bands: Bands, assumption: (id: string) => number): PricedExpenseRow[] {
  return rows.map((r) => {
    const unitCost = r.unitCostAssumptionId ? assumption(r.unitCostAssumptionId) : r.unitCost;
    const cost = r.quantity * unitCost;
    const b = bands.supplierRate[r.basis] ?? ZERO;
    return { id: r.id, lineId: r.lineId, unitCost, cost, basis: r.basis, month: r.month, downsideCost: cost * (1 + b.high), upsideCost: cost * (1 + b.low) };
  });
}

/**
 * An Expense line: cost only. Planned cost is the sum of its rows. Cost EAC
 * is committed cost (POs, invoices) plus what is still planned beyond it,
 * never below zero. Phased by row month, or evenly over the line's months.
 */
export function computeExpenseLine(line: ForecastLine, ctx: { rows: PricedExpenseRow[]; pos: PurchaseOrder[]; bands: Bands }): LineResult {
  const { rows, pos, bands } = ctx;
  const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
  const lump = (k: string) => bands.lumpSum[k] ?? ZERO;
  const planned = sum(rows, (r) => r.cost);
  const committedCost = sum(pos, poCommittedCost);
  const supplierInvoiced = sum(pos.filter((p) => p.status !== 'Cancelled'), (p) => p.supplierInvoiced);
  const etc = Math.max(0, planned - committedCost);
  const costEac = committedCost + etc;
  const share = (basis: string) => (planned > 0 ? (etc * sum(rows.filter((r) => r.basis === basis), (r) => r.cost)) / planned : 0);
  const costSigned = share('Signed');
  const costQuoted = share('Quoted');
  const costActual = supplierInvoiced;
  const costOpenPO = Math.max(0, committedCost - supplierInvoiced);
  const ratio = (f: (r: PricedExpenseRow) => number) => (planned > 0 ? sum(rows, f) / planned : 1);
  const downsideCost = costActual + costOpenPO * (1 + lump('PO issued').high) + etc * ratio((r) => r.downsideCost);
  const upsideCost = costActual + costOpenPO * (1 + lump('PO issued').low) + etc * ratio((r) => r.upsideCost);

  // Phasing: each row in its month, or spread over the line's months; then scaled to the cost EAC.
  const lineMonths = monthSpan(line.startMonth, line.endMonth);
  const spreadMonths = lineMonths > 0 ? Array.from({ length: lineMonths }, (_, i) => addMonth(line.startMonth!, i)) : [];
  const byMonth = new Map<string, number>();
  let unphased = 0;
  const put = (m: string, v: number) => byMonth.set(m, (byMonth.get(m) ?? 0) + v);
  for (const r of rows) {
    if (r.month) put(r.month, r.cost);
    else if (spreadMonths.length) for (const m of spreadMonths) put(m, r.cost / spreadMonths.length);
    else unphased += r.cost;
  }
  if (planned === 0 && committedCost > 0 && spreadMonths.length) for (const m of spreadMonths) put(m, 1);
  const base = [...byMonth.values()].reduce((s, v) => s + v, 0) + unphased;
  const scale = base > 0 ? costEac / base : 0;
  const months = [...byMonth.keys()].sort();
  const profile = months.map((month) => ({ month, revenue: 0, cost: byMonth.get(month)! * scale }));

  let check = 'OK';
  if (!rows.length && committedCost === 0) check = 'No cost rows';
  else if (committedCost > planned + 0.5) check = 'Committed above plan';
  else if (unphased > 0) check = 'Missing / invalid phasing dates';

  return {
    id: line.id, venue: line.venue, workstream: line.workstream, category: line.category, subcategory: line.subcategory,
    startMonth: months[0] ?? line.startMonth, endMonth: months.at(-1) ?? line.endMonth,
    assumedRevenue: 0, assumedMargin: 0, rcRevenue: 0, rcCost: planned, rcDownsideRevenue: 0, rcDownsideCost: sum(rows, (r) => r.downsideCost),
    rcUpsideRevenue: 0, rcUpsideCost: sum(rows, (r) => r.upsideCost), rcRevenueAgreed: 0,
    rcCostSigned: sum(rows.filter((r) => r.basis === 'Signed'), (r) => r.cost), rcCostQuoted: sum(rows.filter((r) => r.basis === 'Quoted'), (r) => r.cost),
    budgetApproved: 0, fixedContract: 0, invoiced: 0, pendingCOs: 0,
    revenueEac: 0, revenueBasis: 'Assumption', marginUncommitted: 0, marginSource: 'Rate cards',
    committedCost, supplierInvoiced, sellValueCovered: 0, uncommittedRevenue: 0, etc, costEac, grossProfit: -costEac, gpPct: 0,
    revInvoiced: 0, revFixedContract: 0, revRateCardAgreed: 0, revRateCardNotAgreed: 0, revBudgetApproved: 0, revAssumption: 0,
    costActual, costOpenPO, costSigned, costQuoted, costFallback: etc - costSigned - costQuoted,
    downsideRevenue: 0, downsideCost, upsideRevenue: 0, upsideCost,
    monthsPhased: unphased > 0 ? 0 : Math.max(months.length, 1), check, profile, expense: true,
  };
}

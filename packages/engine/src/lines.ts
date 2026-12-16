// Sections 5.3–5.6 at line level: revenue EAC, margin, cost EAC, confidence
// splits and ranges for each forecast line.
//
// A line takes one path, set by its commercial model, along the tiers
// Allowance, Estimate, Submitted, Approved:
//   - At Allowance its revenue is its revenue assumption. Quantity rows entered
//     so far are priced and reported, but not counted.
//   - From Estimate on, a rate-card line's revenue is its quantity rows and a
//     Fixed line's is its amount.
// What the client has been invoiced is Actual; the rest is at the line's tier.

import { lineTier, type PricedRow } from './quantities.js';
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

  /** The line's tier: Allowance, Estimate, Submitted or Approved. '' on team lines and totals, whose revenue is split by their rows' tiers. */
  tier: string;
  /** A Fixed line's amount; 0 on other lines. */
  amount: number;
  invoiced: number;
  /** Quantity rows priced but not counted: rows on a line still at Allowance, and rows of a revision the client has not approved. */
  uncountedRevenue: number;
  uncountedCost: number;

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

  /** Revenue by tier, firmest first; sums to revenue EAC. Actual is what the client has been invoiced. */
  revActual: number;
  revApproved: number;
  revSubmitted: number;
  revEstimate: number;
  revAllowance: number;
  /** The part of the revenue not yet invoiced that comes from quantity rows at rate-card prices. */
  revRateCard: number;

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
    /** Every priced row on the line, counted or not. */
    rows: PricedRow[];
    commitments: ClientCommitment[];
    pos: PurchaseOrder[];
    assumption: (id: string) => number;
    bands: Bands;
  },
): LineResult {
  const { commitments, pos, bands } = ctx;
  const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
  const lump = (k: string) => bands.lumpSum[k] ?? ZERO;

  const tier = lineTier(line);
  const ready = tier !== 'Allowance';
  const rows = ctx.rows.filter((r) => r.counted);
  const uncounted = ctx.rows.filter((r) => !r.counted);

  const assumedRevenue = ctx.assumption(line.revenueAssumptionId);
  const assumedMargin = ctx.assumption(line.marginAssumptionId);
  const amount = line.model === 'Fixed' ? (line.amount ?? 0) : 0;

  const rcRevenue = sum(rows, (r) => r.revenue);
  const rcCost = sum(rows, (r) => r.cost);
  const rcDownsideRevenue = sum(rows, (r) => r.downsideRevenue);
  const rcDownsideCost = sum(rows, (r) => r.downsideCost);
  const rcUpsideRevenue = sum(rows, (r) => r.upsideRevenue);
  const rcUpsideCost = sum(rows, (r) => r.upsideCost);
  const rcRevenueAgreed = sum(rows.filter((r) => r.clientStatus === 'Agreed'), (r) => r.revenue);
  const rcCostSigned = sum(rows.filter((r) => r.supplierBasis === 'Signed'), (r) => r.cost);
  const rcCostQuoted = sum(rows.filter((r) => r.supplierBasis === 'Quoted'), (r) => r.cost);

  // The only client record is an invoice.
  const invoiced = sum(commitments.filter((c) => c.type === 'Invoice'), (c) => c.amount);

  // Revenue EAC: the assumption until the estimate is ready, then the line's own figure.
  let revenueEac: number;
  let revenueBasis: RevenueBasis;
  if (!ready) {
    revenueEac = assumedRevenue;
    revenueBasis = 'Assumption';
  } else if (line.model === 'Fixed') {
    revenueEac = amount;
    revenueBasis = 'Amount';
  } else {
    revenueEac = rcRevenue;
    revenueBasis = 'Rate card';
  }
  // Only counted rows carry a margin of their own; otherwise the margin assumption costs the revenue.
  const marginUncommitted = rcRevenue > 0 ? 1 - rcCost / rcRevenue : assumedMargin;

  const committedCost = sum(pos, poCommittedCost);
  const livePos = pos.filter((p) => p.status !== 'Cancelled');
  const supplierInvoiced = sum(livePos, (p) => p.supplierInvoiced);
  const sellValueCovered = sum(livePos, (p) => p.sellValueCovered);
  const uncommittedRevenue = Math.max(0, revenueEac - sellValueCovered);
  const etc = uncommittedRevenue * (1 - marginUncommitted);
  const costEac = committedCost + etc;
  const grossProfit = revenueEac - costEac;

  // Revenue by tier (sums to revenue EAC): invoiced is Actual, the rest is at the line's tier.
  const revActual = Math.min(invoiced, revenueEac);
  const rest = revenueEac - revActual;
  const at = (t: string) => (tier === t ? rest : 0);
  const revRateCard = revenueBasis === 'Rate card' ? rest : 0;

  // Cost by confidence (sums to cost EAC).
  const costActual = supplierInvoiced;
  const costOpenPO = Math.max(0, committedCost - supplierInvoiced);
  const costSigned = rcCost > 0 ? (etc * rcCostSigned) / rcCost : 0;
  const costQuoted = rcCost > 0 ? (etc * rcCostQuoted) / rcCost : 0;
  const costFallback = etc - costSigned - costQuoted;

  // Ranges. Rate-card revenue scales by its rows' downside/upside ratio (the line's quantity
  // band times each row's client-rate band). An amount or an assumption takes the quantity
  // band of the line's tier. Invoiced revenue does not move.
  const q = bands.quantity[tier] ?? ZERO;
  const ranged = (rc: number, pct: number) => (revenueBasis === 'Rate card' ? (rcRevenue > 0 ? (rest * rc) / rcRevenue : 0) : rest * (1 + pct));
  const downsideRevenue = revActual + ranged(rcDownsideRevenue, q.low);
  const upsideRevenue = revActual + ranged(rcUpsideRevenue, q.high);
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
  if (!ready && assumedRevenue === 0) check = 'No revenue assumption';
  else if (ready && line.model === 'Fixed' && amount === 0) check = 'No amount';
  else if (ready && line.model !== 'Fixed' && rcRevenue === 0) check = 'Estimate has no priced quantities';
  else if (rcRevenue === 0 && assumedMargin === 0) check = 'Missing margin assumption';
  else if (sellValueCovered > revenueEac + 0.5) check = 'PO cover exceeds revenue EAC';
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
    tier,
    amount,
    invoiced,
    uncountedRevenue: sum(uncounted, (r) => r.revenue),
    uncountedCost: sum(uncounted, (r) => r.cost),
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
    revActual,
    revApproved: at('Approved'),
    revSubmitted: at('Submitted'),
    revEstimate: at('Estimate'),
    revAllowance: at('Allowance'),
    revRateCard,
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
    tier: '', amount: 0, invoiced: 0, uncountedRevenue: 0, uncountedCost: 0,
    revenueEac: 0, revenueBasis: 'Assumption', marginUncommitted: 0, marginSource: 'Rate cards',
    committedCost, supplierInvoiced, sellValueCovered: 0, uncommittedRevenue: 0, etc, costEac, grossProfit: -costEac, gpPct: 0,
    revActual: 0, revApproved: 0, revSubmitted: 0, revEstimate: 0, revAllowance: 0, revRateCard: 0,
    costActual, costOpenPO, costSigned, costQuoted, costFallback: etc - costSigned - costQuoted,
    downsideRevenue: 0, downsideCost, upsideRevenue: 0, upsideCost,
    monthsPhased: unphased > 0 ? 0 : Math.max(months.length, 1), check, profile, expense: true,
  };
}

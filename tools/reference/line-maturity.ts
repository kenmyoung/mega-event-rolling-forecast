// Brings a reference case extracted from the v3 workbook to the app's line
// maturity model, which departs from the workbook on purpose
// (docs/CALCULATIONS.md, "Line maturity").
//
// Usage, from the repository root, after extract.py:
//   pnpm --filter @rolling-forecast/api exec tsx ../../tools/reference/line-maturity.ts ../../test-data/reference/<case> [...]
//
// input.json is converted (see `convert`): quantity rows lose their own tier,
// each line gets one, a Fixed line's contract becomes its amount, and client
// commitments other than invoices are dropped with the revenue lump-sum bands.
//
// expected.json keeps every workbook value the engine still reproduces on the
// converted input. A value the new rules change is replaced by the engine's,
// and its path is listed under `recalculated`, so the file says which figures
// are still the workbook's and which are not. Fields the model no longer has
// are removed, and its new ones are added (also listed). Running the tool on a
// case that is already converted changes nothing.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { calculateProgram, type ProgramInput } from '../../packages/engine/src/index.js';

type Json = Record<string, unknown>;

/** Lines with quantity rows put at a tier by hand, so every tier is covered: the workbook has no Submitted. */
const LINE_TIER_OVERRIDES: Record<string, string> = { 'L-003': 'Submitted' };

const REMOVED_LINE_FIELDS = ['budgetApproved', 'fixedContract', 'pendingCOs', 'revInvoiced', 'revFixedContract', 'revRateCardAgreed', 'revRateCardNotAgreed', 'revBudgetApproved', 'revAssumption'];
const NEW_LINE_FIELDS = ['tier', 'amount', 'uncountedRevenue', 'uncountedCost', 'revActual', 'revApproved', 'revSubmitted', 'revEstimate', 'revAllowance', 'revRateCard'];
const REVENUE_LUMP_SUMS = ['Fixed contract', 'Budget approved', 'Assumption'];

/**
 * The workbook's inputs in the line maturity model.
 * - A line with quantity rows takes the tier of its first row in the workbook
 *   (print rows, then labor, then equipment). Actual becomes Approved, since a
 *   line is never at Actual, and a blank tier becomes Estimate. A line whose
 *   first row is at Allowance stays at Allowance, so its rows are not counted.
 * - A Fixed line with a fixed contract (and approved change orders) has their
 *   total as its amount and is Approved.
 * - Every other line is at Allowance.
 * - Client commitments other than invoices go, and so do the revenue lump-sum bands.
 */
function convert(input: Json): boolean {
  const rowLists = ['printRows', 'laborRows', 'equipmentRows'].map((k) => input[k] as Json[]);
  const commitments = input.commitments as { lineId: string; type: string; amount: number }[];
  const lumpSum = (input.bands as { lumpSum: Json }).lumpSum;
  const old = rowLists.some((rows) => rows.some((r) => 'tier' in r)) || commitments.some((c) => c.type !== 'Invoice') || REVENUE_LUMP_SUMS.some((k) => k in lumpSum);
  if (!old) return false;

  const firstTier = new Map<string, string>();
  for (const rows of rowLists)
    for (const r of rows) {
      if (!firstTier.has(r.lineId as string)) firstTier.set(r.lineId as string, String(r.tier ?? ''));
      delete r.tier;
    }
  for (const line of input.lines as Json[]) {
    const id = line.id as string;
    const contract = commitments.filter((c) => c.lineId === id && (c.type === 'Fixed Contract' || c.type === 'CO Approved')).reduce((s, c) => s + c.amount, 0);
    if (line.model === 'Fixed' && contract > 0) {
      line.tier = 'Approved';
      line.amount = contract;
      continue;
    }
    const first = firstTier.get(id);
    // A line with no rows stays at Allowance whatever the overrides say: there is nothing to count yet.
    line.tier = first === undefined ? 'Allowance' : (LINE_TIER_OVERRIDES[id] ?? (first === 'Actual' ? 'Approved' : first === '' ? 'Estimate' : first));
  }
  input.commitments = commitments.filter((c) => c.type === 'Invoice');
  for (const k of REVENUE_LUMP_SUMS) delete lumpSum[k];
  return true;
}

/** The reference tests' tolerance: amounts within half a cent, ratios within 1e-7. */
function same(actual: unknown, expected: unknown): boolean {
  if (typeof expected === 'number') return typeof actual === 'number' && Math.abs(actual - expected) <= (Math.abs(expected) < 2 ? 1e-7 : 0.005);
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/** Keeps each workbook value the engine still gives, replaces the others, and returns the paths replaced. */
function settle(expected: Json, actual: Json, path: string, changed: string[]) {
  for (const [k, v] of Object.entries(expected)) {
    const a = actual?.[k];
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) settle(v as Json, (a ?? {}) as Json, `${path}${k}.`, changed);
    else if (Array.isArray(v)) {
      const arr = (a ?? []) as unknown[];
      v.forEach((x, i) => {
        if (!same(arr[i], x)) {
          v[i] = arr[i];
          changed.push(`${path}${k}[${i}]`);
        }
      });
    } else if (!same(a, v)) {
      expected[k] = a;
      changed.push(`${path}${k}`);
    }
  }
}

for (const dir of process.argv.slice(2)) {
  const inputPath = join(dir, 'input.json');
  const expectedPath = join(dir, 'expected.json');
  const input = JSON.parse(readFileSync(inputPath, 'utf8')) as Json;
  const expected = JSON.parse(readFileSync(expectedPath, 'utf8')) as { lines: Json[]; dashboard: Json; phasing: Json; recalculated?: string[] };
  const converted = convert(input);
  const result = calculateProgram(input as unknown as ProgramInput);
  const changed: string[] = [];

  const byId = new Map(result.lines.map((l) => [l.id, l as unknown as Json]));
  for (const line of expected.lines) {
    const a = byId.get(line.id as string)!;
    for (const k of REMOVED_LINE_FIELDS) delete line[k];
    settle(line, a, `lines.${line.id}.`, changed);
    for (const k of NEW_LINE_FIELDS)
      if (!(k in line)) {
        line[k] = a[k];
        changed.push(`lines.${line.id}.${k}`);
      }
  }

  const d = expected.dashboard;
  const health = d.health as Json;
  delete health.pendingCOs;
  // The ladder is by tier now, so the workbook's ladder has no counterpart.
  if (!('actual' in (d.revenueLadder as Json))) {
    d.revenueLadder = { ...result.revenueLadder };
    changed.push('dashboard.revenueLadder');
  }
  const actualDashboard: Json = {
    kpis: result.kpis, atCompletion: result.atCompletion, contingency: result.contingency, revenueLadder: result.revenueLadder, costLadder: result.costLadder,
    revenueGrid: result.revenueGrid, costGrid: result.costGrid, byVenue: result.byVenue, byWorkstream: result.byWorkstream,
    bridge: result.bridge ? { priorGrossProfit: result.bridge.priorGrossProfit, currentGrossProfit: result.bridge.currentGrossProfit, steps: result.bridge.steps } : {},
    health: result.health,
  };
  settle(d, actualDashboard, 'dashboard.', changed);
  if (!('estimatesNotReady' in health)) {
    health.estimatesNotReady = result.health.estimatesNotReady;
    changed.push('dashboard.health.estimatesNotReady');
  }
  settle({ revenue: expected.phasing.revenue, cost: expected.phasing.cost }, { revenue: result.phasing.revenue, cost: result.phasing.cost }, 'phasing.', changed);

  expected.recalculated = [...new Set([...(expected.recalculated ?? []), ...changed])];
  writeFileSync(inputPath, `${JSON.stringify(input, null, 1)}\n`);
  writeFileSync(expectedPath, `${JSON.stringify(expected, null, 1)}\n`);

  const total = expected.lines.reduce((n, l) => n + Object.keys(l).length - 1, 0);
  const lineChanges = expected.recalculated.filter((p) => p.startsWith('lines.')).length;
  console.log(`${dir}: input ${converted ? 'converted' : 'already converted'}; ${changed.length} values replaced this run; ${lineChanges} of ${total} line values are recalculated, the rest are the workbook's.`);
}

// Parity tests: the engine must reproduce the reference cases on the same
// inputs (acceptance test CAL-00). Each folder under test-data/reference holds
// an input.json and an expected.json, extracted from the v3 workbook by
// tools/reference/extract.py and then brought to the app's line maturity model
// by tools/reference/line-maturity.ts. The values that model changed on
// purpose are listed in expected.json under `recalculated`; every other value
// is still the workbook's (test-data/reference/README.md).

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculateProgram, type ProgramInput } from '../src/index.js';

const ROOT = join(__dirname, '../../../test-data/reference');
const cases = existsSync(ROOT) ? readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, 'input.json'))) : [];

/** Amounts within half a cent; ratios within 1e-7. */
function close(actual: unknown, expected: unknown, path: string) {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    const tol = Math.abs(expected) < 2 ? 1e-7 : 0.005;
    if (Math.abs((actual as number) - expected) > tol) {
      throw new Error(`${path}: expected ${expected}, got ${actual}`);
    }
  } else {
    expect(actual, path).toEqual(expected);
  }
}

for (const name of cases) {
  describe(`reference case: ${name}`, () => {
    const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8')) as ProgramInput;
    const expected = JSON.parse(readFileSync(join(ROOT, name, 'expected.json'), 'utf8'));
    const result = calculateProgram(input);

    it('resolves every catalog item like the workbook', () => {
      for (const e of expected.items) {
        const a = result.rates.items.get(e.code);
        expect(a, e.code).toBeDefined();
        for (const k of ['clientRate', 'clientAgreement', 'clientRank', 'supplierRate', 'supplierShare', 'supplierRank', 'recipeRows', 'recipeCost', 'costRank', 'fallbackMargin', 'cost', 'costBasis', 'check']) {
          close((a as any)[k], e[k], `${e.code}.${k}`);
        }
        close(a!.impliedMargin ?? '', e.impliedMargin ?? '', `${e.code}.impliedMargin`);
      }
    });

    it('calculates every forecast line like the reference', () => {
      const byId = new Map(result.lines.map((l) => [l.id, l]));
      for (const e of expected.lines) {
        const a = byId.get(e.id) as any;
        expect(a, e.id).toBeDefined();
        for (const [k, v] of Object.entries(e)) close(a[k], v, `${e.id}.${k}`);
      }
    });

    it('matches the dashboard', () => {
      const d = expected.dashboard;
      for (const [k, v] of Object.entries(d.kpis)) close((result.kpis as any)[k], v, `kpis.${k}`);
      for (const sc of ['expected', 'downside', 'upside'] as const)
        for (const [k, v] of Object.entries(d.atCompletion[sc])) close((result.atCompletion[sc] as any)[k], v, `atCompletion.${sc}.${k}`);
      for (const [k, v] of Object.entries(d.contingency)) close((result.contingency as any)[k], v, `contingency.${k}`);
      for (const [k, v] of Object.entries(d.revenueLadder)) close((result.revenueLadder as any)[k], v, `revenueLadder.${k}`);
      for (const [k, v] of Object.entries(d.costLadder)) close((result.costLadder as any)[k], v, `costLadder.${k}`);
      for (const [q, row] of Object.entries(d.revenueGrid as Record<string, Record<string, number>>))
        for (const [k, v] of Object.entries(row)) close(result.revenueGrid[q]?.[k] ?? 0, v, `revenueGrid.${q}.${k}`);
      for (const [q, row] of Object.entries(d.costGrid as Record<string, Record<string, number>>))
        for (const [k, v] of Object.entries(row)) close(result.costGrid[q]?.[k] ?? 0, v, `costGrid.${q}.${k}`);
      for (const [name, b] of Object.entries(d.byVenue as Record<string, any>))
        for (const [k, v] of Object.entries(b)) close((result.byVenue[name] as any)?.[k] ?? 0, v, `byVenue.${name}.${k}`);
      for (const [name, b] of Object.entries(d.byWorkstream as Record<string, any>))
        for (const [k, v] of Object.entries(b)) close((result.byWorkstream[name] as any)?.[k] ?? 0, v, `byWorkstream.${name}.${k}`);
      close(result.bridge?.priorGrossProfit, d.bridge.priorGrossProfit, 'bridge.prior');
      close(result.bridge?.currentGrossProfit, d.bridge.currentGrossProfit, 'bridge.current');
      for (const [w, s] of Object.entries(d.bridge.steps as Record<string, any>))
        for (const [k, v] of Object.entries(s)) close((result.bridge?.steps[w] as any)?.[k] ?? 0, v, `bridge.${w}.${k}`);
      for (const k of ['proposedChanges', 'itemsOnFallback', 'estimatesNotReady', 'linesFlagged', 'unphasedEac'])
        close((result.health as any)[k], d.health[k], `health.${k}`);
    });

    it('phases revenue and cost by month like the workbook', () => {
      expect(result.phasing.months).toEqual(expected.phasing.months);
      expected.phasing.revenue.forEach((v: number, i: number) => close(result.phasing.revenue[i], v, `phasing.revenue[${i}]`));
      expected.phasing.cost.forEach((v: number, i: number) => close(result.phasing.cost[i], v, `phasing.cost[${i}]`));
    });
  });
}

describe('reference data', () => {
  it('has at least one case', () => expect(cases.length).toBeGreaterThan(0));
});

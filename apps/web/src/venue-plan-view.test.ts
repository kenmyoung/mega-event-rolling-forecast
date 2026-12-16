import { describe, expect, it } from 'vitest';
import type { PlanRow } from './api';
import { planTotals } from './venue-plan-view';

const row = (id: string, over: Partial<PlanRow>): PlanRow =>
  ({ id, shape: 'labor', itemId: 'i', mixId: null, inCatalog: true, pricing: 'Labor', itemDiscipline: '', code: 'X', description: '', unit: '', tier: 'T', note: '', billableQuantity: 0, clientRate: 0, clientStatus: '', revenue: 0, downsideRevenue: 0, upsideRevenue: 0, version: 1, lineId: 'l', lineCode: 'L', ...over }) as PlanRow;

describe('venue plan view', () => {
  const rows = [
    row('a', { phase: 'Install', crew: 3, days: 2, revenue: 100 }),
    row('b', { phase: 'Derig', crew: 5, days: 4, revenue: 50 }),
    row('c', { phase: 'Elsewhere', crew: 1, days: 1 }),
    row('d', { shape: 'rental', units: 2, days: 3, revenue: 25 }),
  ];
  it('totals value and labor man-days', () => {
    expect(planTotals(rows)).toEqual({ value: 175, manDays: 3 * 2 + 5 * 4 + 1, rows: 4 });
  });
});

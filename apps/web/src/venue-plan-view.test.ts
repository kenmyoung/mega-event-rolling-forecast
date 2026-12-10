import { describe, expect, it } from 'vitest';
import { phaseWindows } from '@rolling-forecast/domain';
import type { PlanRow } from './api';
import { buildTimeline, planTotals } from './venue-plan-view';

const row = (id: string, over: Partial<PlanRow>): PlanRow =>
  ({ id, discipline: 'labor', code: 'X', description: '', unit: '', tier: 'T', note: '', billableQuantity: 0, clientRate: 0, clientStatus: '', revenue: 0, downsideRevenue: 0, upsideRevenue: 0, version: 1, lineId: 'l', lineCode: 'L', ...over }) as PlanRow;

describe('venue plan view', () => {
  const windows = phaseWindows({ installStart: '2030-05-03', competitionStart: '2030-05-06', derigStart: '2030-05-08', derigEnd: '2030-05-08' });
  const rows = [
    row('a', { phase: 'Install', crew: 3, days: 2, revenue: 100 }),
    row('b', { phase: 'Derig', crew: 5, days: 4, revenue: 50 }),
    row('c', { phase: 'Elsewhere', crew: 1, days: 1 }),
    row('d', { discipline: 'equipment', units: 2, days: 3, revenue: 25 }),
  ];

  it('lays phases out day by day and marks Sundays', () => {
    const t = buildTimeline(rows, windows);
    expect(t.days).toHaveLength(6);
    expect(t.days.filter((d) => d.first).map((d) => d.date)).toEqual(['2030-05-03', '2030-05-06', '2030-05-08']);
    expect(t.days.find((d) => d.sunday)?.date).toBe('2030-05-05');
    expect(t.bars.map((b) => [b.row.id, b.start, b.length, b.overflow])).toEqual([
      ['a', 0, 2, 0],
      ['b', 5, 1, 3],
    ]);
    expect(t.unscheduled.map((r) => r.id)).toEqual(['c']);
    expect(t.crew).toEqual([3, 3, 0, 0, 0, 5]);
    expect(t.peak).toEqual({ crew: 5, day: '2030-05-08' });
  });

  it('totals value and labor man-days', () => {
    expect(planTotals(rows)).toEqual({ value: 175, manDays: 3 * 2 + 5 * 4 + 1, rows: 4 });
  });
});

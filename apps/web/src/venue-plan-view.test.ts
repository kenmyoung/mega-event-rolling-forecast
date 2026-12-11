import { describe, expect, it } from 'vitest';
import { timelineWindows } from '@rolling-forecast/domain';
import type { PlanRow } from './api';
import { buildTimeline, planTotals } from './venue-plan-view';

const row = (id: string, over: Partial<PlanRow>): PlanRow =>
  ({ id, discipline: 'labor', code: 'X', description: '', unit: '', tier: 'T', note: '', billableQuantity: 0, clientRate: 0, clientStatus: '', revenue: 0, downsideRevenue: 0, upsideRevenue: 0, version: 1, lineId: 'l', lineCode: 'L', ...over }) as PlanRow;

describe('venue plan view', () => {
  const windows = timelineWindows([
    { id: 'i', label: 'Install', start: '2030-05-03', end: '2030-05-05' },
    { id: 'c', label: 'Competition', start: '2030-05-06', end: '2030-05-07' },
    { id: 'd', label: 'Derig', start: '2030-05-08', end: '2030-05-08' },
  ]);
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

  it('puts overlapping windows in their own lanes on one calendar, with gaps as days', () => {
    const t = buildTimeline([], timelineWindows([
      { id: 'i', label: 'Install', start: '2030-05-01', end: '2030-05-05' },
      { id: 'r', label: 'Rehearsal', start: '2030-05-04', end: '2030-05-06' },
      { id: 's', label: 'Show', start: '2030-05-09', end: '2030-05-09' },
    ]));
    expect(t.days).toHaveLength(9);
    expect(t.lanes.map((l) => [l.window.label, l.start, l.length])).toEqual([['Install', 0, 5], ['Rehearsal', 3, 3], ['Show', 8, 1]]);
    expect(t.days.map((d) => d.window)).toEqual([0, 0, 0, 0, 0, 1, -1, -1, 2]);
  });

  it('totals value and labor man-days', () => {
    expect(planTotals(rows)).toEqual({ value: 175, manDays: 3 * 2 + 5 * 4 + 1, rows: 4 });
  });
});

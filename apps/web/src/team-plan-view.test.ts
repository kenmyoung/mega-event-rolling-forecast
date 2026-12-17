import { describe, expect, it } from 'vitest';
import { averageHeadcount, chargeRoles, chargeRule, editingWeeks, fillWeeks, matchRole, monthSpan, nextCodes, shiftWeeks, tidyCase, weekStarts, weeksByMonth } from './team-plan-view';

describe('team plan view', () => {
  it('steps weeks by 7 days', () => {
    expect(weekStarts('2030-01-28', '2030-02-18')).toEqual(['2030-01-28', '2030-02-04', '2030-02-11', '2030-02-18']);
    expect(weeksByMonth(weekStarts('2030-01-28', '2030-02-11'))).toEqual([
      ['2030-01', ['2030-01-28']],
      ['2030-02', ['2030-02-04', '2030-02-11']],
    ]);
  });
  it('fills and clears a range of weeks', () => {
    const w = fillWeeks({ '2030-01-07': 1 }, '2030-01-14', '2030-01-28', 2);
    expect(w).toEqual({
      '2030-01-07': 1,
      '2030-01-14': 2,
      '2030-01-21': 2,
      '2030-01-28': 2,
    });
    expect(fillWeeks(w, '2030-01-07', '2030-01-14', 0)).toEqual({
      '2030-01-21': 2,
      '2030-01-28': 2,
    });
    expect(shiftWeeks({ '2030-01-07': 1 }, -1)).toEqual({ '2030-01-06': 1 });
  });
  it('picks weeks to edit', () => {
    expect(editingWeeks({}, '2030-01-07', 2)).toEqual(['2030-01-07', '2030-01-14']);
    expect(editingWeeks({ '2030-01-21': 1, '2030-01-07': 1 }, '2029-01-01')).toEqual(['2030-01-07', '2030-01-14', '2030-01-21']);
  });
  it('spans months and averages headcount', () => {
    expect(monthSpan(['2030-11', '2031-02'])).toEqual(['2030-11', '2030-12', '2031-01', '2031-02']);
    expect(averageHeadcount(20, '2030-02', 5)).toBeCloseTo(1, 6); // 28 days = 4 weeks
  });
  it('numbers codes, matches roles and tidies case', () => {
    expect(nextCodes(['T-009', 'X-100', 'T-002'], 2)).toEqual(['T-010', 'T-011']);
    expect(matchRole('PROJECT  DIRECTOR', [{ code: 'R1', description: 'Project Director' }])).toBe('R1');
    expect(matchRole('Nobody', [{ code: 'R1', description: 'Project Director' }])).toBe('');
    expect(tidyCase('PLANT & HIRE MANAGER (ROAD RACE)')).toBe('Plant & Hire Manager (Road Race)');
    expect(tidyCase('iPad lead')).toBe('iPad lead');
  });
  it('describes the charge rule', () => {
    expect(chargeRule({ chargedShare: 1, unchargedWindows: [] })).toBe('Charged');
    expect(
      chargeRule({
        chargedShare: 0.5,
        unchargedWindows: [{ from: 'a', to: 'b' }],
      }),
    ).toBe('50% charged, 1 uncharged window');
    expect(
      chargeRule({
        chargedShare: 0,
        unchargedWindows: [{ from: 'a', to: 'b' }],
      }),
    ).toBe('Not charged');
  });
});

describe('seat summary', () => {
  it('describes filled, offered, open and gap seats', async () => {
    const { seatSummary } = await import('./team-plan-view');
    const day = '2030-01-07';
    expect(seatSummary({ day, planned: 3, filled: 2, offers: 1, open: 1, gap: 0 } as any)).toEqual({ text: '1 hired · 1 offer · 1 open', kind: 'open' });
    expect(seatSummary({ day, planned: 2, filled: 2, offers: 0, open: 0, gap: 0 } as any)).toEqual({ text: '2 hired', kind: 'good' });
    expect(seatSummary({ day, planned: 2, filled: 1, offers: 0, open: 1, gap: 1 } as any)).toEqual({ text: '1 hired · 1 open, gap', kind: 'warn' });
    expect(seatSummary({ day, planned: 1, filled: 2, offers: 0, open: 0, gap: 0 } as any)).toEqual({ text: '2 hired · 1 over plan', kind: 'warn' });
    expect(seatSummary(null)).toEqual({ text: 'Plan ended', kind: 'none' });
  });

  it('places a person before, during or after their dates', async () => {
    const { personState, nextDay } = await import('./team-plan-view');
    const p = { startDate: '2030-01-07', lastDay: '2030-01-31', endReason: '' };
    expect(personState(p, '2030-01-01')).toBe('upcoming');
    expect(personState(p, '2030-01-31')).toBe('working');
    expect(personState(p, '2030-02-01')).toBe('left');
    expect(nextDay('2030-01-31')).toBe('2030-02-01');
  });
});

describe('one-time costs', () => {
  it('totals by month across workstreams, or for one', async () => {
    const { oneTimeByMonth } = await import('./team-plan-view');
    const byArea = { A: { '2030-02': { r1: 100 }, '2030-01': { r1: 50, r2: 10 } }, B: { '2030-01': { r1: 5 } } };
    expect(oneTimeByMonth(byArea)).toEqual([
      { month: '2030-01', byRule: { r1: 55, r2: 10 }, total: 65 },
      { month: '2030-02', byRule: { r1: 100 }, total: 100 },
    ]);
    expect(oneTimeByMonth(byArea, 'B')).toEqual([{ month: '2030-01', byRule: { r1: 5 }, total: 5 }]);
  });

  it('says when a cost falls', async () => {
    const { ruleTiming } = await import('./team-plan-view');
    expect(ruleTiming(0, 1)).toBe('Start month');
    expect(ruleTiming(-1, 1)).toBe('1 month before the start');
    expect(ruleTiming(2, 3)).toBe('2 months after the start, spread over 3 months');
  });

describe('charge-out roles', () => {
  const items = [
    { id: 'a', pricing: 'Labor', side: 'Both', retired: false },
    { id: 'b', pricing: 'Unit', side: 'Both', retired: false },
    { id: 'c', pricing: 'Labor', side: 'Cost', retired: false },
    { id: 'd', pricing: 'Labor', side: 'Sell', retired: true },
  ];
  it('offers sellable Labor items that are not retired', () => {
    expect(chargeRoles(items).map((i) => i.id)).toEqual(['a']);
  });
  it('keeps a retired item on the position that already has it', () => {
    expect(chargeRoles(items, 'd').map((i) => i.id)).toEqual(['a', 'd']);
  });
});
});

import { describe, expect, it } from 'vitest';
import { assumedDaily, chargedQuantity, cleanDaily, dailyPeak, dailySpan, dailyTotal, engineCounts } from '../src/daily.js';
import { timelineWindows } from '../src/venue-plan.js';

describe('quantities by day', () => {
  const d = cleanDaily({ '2030-06-04': 6, '2030-06-03': 4, '2030-06-08': 2, '2030-06-09': 0, bad: 3, '2030-06-05': 6.004 });

  it('keeps positive days in date order, rounded', () => {
    expect(d).toEqual({ '2030-06-03': 4, '2030-06-04': 6, '2030-06-05': 6, '2030-06-08': 2 });
    expect(dailyTotal(d)).toBe(18);
    expect(dailyPeak(d)).toEqual({ qty: 6, day: '2030-06-04' });
    expect(dailySpan(d)).toEqual({ first: '2030-06-03', last: '2030-06-08' });
    expect(dailySpan({})).toBeNull();
  });

  it('gives the engine a count and days whose product is the total', () => {
    const labor = engineCounts('labor', d);
    expect(labor.days).toBe(4);
    expect(labor.count * labor.days).toBeCloseTo(18, 9);
    expect(engineCounts('equipment', d, true)).toEqual({ count: 6, days: 4 });
    expect(engineCounts('labor', {})).toEqual({ count: 0, days: 0 });
  });

  it('charges as the engine does', () => {
    expect(chargedQuantity('labor', 4.5, 4)).toBe(18);
    expect(chargedQuantity('equipment', 2, 3, { unit: 'machine-day', minHireDays: 5 })).toBe(10);
    expect(chargedQuantity('equipment', 2, 3, { unit: 'each' })).toBe(2);
  });

  it('spreads a row with no days from the start of its window', () => {
    const windows = timelineWindows([
      { id: 'a', label: 'Site access', phaseId: null, phase: '', start: '2030-06-01', end: '2030-06-02' },
      { id: 'b', label: 'Install', phaseId: 'p-install', phase: 'Install', start: '2030-06-03', end: '2030-06-20' },
    ]);
    expect(assumedDaily({ discipline: 'labor', count: 3, days: 2.5, windowId: 'b' }, windows)).toEqual({ '2030-06-03': 3, '2030-06-04': 3, '2030-06-05': 1.5 });
    // A row with no window has no days until it is placed on one.
    expect(assumedDaily({ discipline: 'labor', count: 3, days: 2, windowId: null }, windows)).toBeNull();
    // Equipment starts from the earliest window that has a phase.
    expect(assumedDaily({ discipline: 'equipment', count: 2, days: 2 }, windows)).toEqual({ '2030-06-03': 2, '2030-06-04': 2 });
  });
});

import { describe, expect, it } from 'vitest';
import { byWeek, calendar, copyScaled, fillWindow, isWeekend, onSite, pasteFrom, ramp, setDays, shiftDays, weekOf } from './day-plan';

describe('day plan tools', () => {
  // 3 June 2030 is a Monday.
  it('builds a calendar across windows and planned days, with spare days', () => {
    const days = calendar([{ start: '2030-06-03', end: '2030-06-05' }], [{ '2030-06-07': 1 }, null], 1);
    expect(days[0]).toBe('2030-06-02');
    expect(days.at(-1)).toBe('2030-06-08');
    expect(calendar([], [])).toEqual([]);
  });

  it('fills a window by pattern and clears the rest of it', () => {
    const w = { start: '2030-06-07', end: '2030-06-10' }; // Fri to Mon
    expect(fillWindow({ '2030-06-08': 9, '2030-06-20': 1 }, w, 4, 'weekdays')).toEqual({ '2030-06-07': 4, '2030-06-10': 4, '2030-06-20': 1 });
    expect(fillWindow({}, w, 2, 'weekdays-sat')).toEqual({ '2030-06-07': 2, '2030-06-08': 2, '2030-06-10': 2 });
    expect(Object.keys(fillWindow({}, w, 1, 'all'))).toHaveLength(4);
    expect(isWeekend('2030-06-08')).toBe(true);
  });

  it('sets, ramps, copies, shifts and pastes', () => {
    expect(setDays({ '2030-06-03': 2 }, ['2030-06-03', '2030-06-04'], 0)).toEqual({});
    expect(ramp({}, ['2030-06-03', '2030-06-04', '2030-06-05', '2030-06-06'], 2, 8)).toEqual({ '2030-06-03': 2, '2030-06-04': 4, '2030-06-05': 6, '2030-06-06': 8 });
    expect(copyScaled({ '2030-06-03': 6, '2030-06-04': 1 }, 0.5)).toEqual({ '2030-06-03': 3, '2030-06-04': 0.5 });
    expect(shiftDays({ '2030-06-03': 6 }, -2)).toEqual({ '2030-06-01': 6 });
    expect(pasteFrom({ '2030-06-04': 9 }, '2030-06-03', '4\t6\t\t2')).toEqual({ daily: { '2030-06-03': 4, '2030-06-04': 6, '2030-06-06': 2 }, count: 4 });
  });

  it('totals by week and across rows', () => {
    expect(weekOf('2030-06-09')).toBe('2030-06-03');
    expect(byWeek({ '2030-06-03': 2, '2030-06-09': 3, '2030-06-10': 1 })).toEqual({ '2030-06-03': 5, '2030-06-10': 1 });
    expect(onSite([{ '2030-06-03': 2 }, { '2030-06-03': 3, '2030-06-04': 1 }, null], ['2030-06-03', '2030-06-04'])).toEqual([5, 1]);
  });
});

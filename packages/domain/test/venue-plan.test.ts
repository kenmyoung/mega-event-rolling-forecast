import { describe, expect, it } from 'vitest';
import { crewByDay, peakCrew, promoteTier, resolvePlanTiers, scheduleLabor, sortWindowsByStart, timelineWindows, windowOverlaps, windowsSpan } from '../src/venue-plan.js';

const tiers = ['T0', 'T1', 'T2', 'T3'];

describe('venue plan tiers', () => {
  it('defaults to the 2nd and 3rd quantity tiers', () => {
    expect(resolvePlanTiers(tiers)).toEqual({ submitted: 'T1', signedOff: 'T2' });
  });
  it('uses configured tiers and rejects unknown or reversed ones', () => {
    expect(resolvePlanTiers(tiers, { submitted: 'T2', signedOff: 'T3' })).toEqual({ submitted: 'T2', signedOff: 'T3' });
    expect(resolvePlanTiers(tiers, { submitted: 'X' })).toBeNull();
    expect(resolvePlanTiers(tiers, { submitted: 'T3', signedOff: 'T1' })).toBeNull();
    expect(resolvePlanTiers(['T0'])).toBeNull();
  });
  it('only ever makes a row firmer', () => {
    expect(promoteTier('T0', 'T1', tiers)).toBe('T1');
    expect(promoteTier('T3', 'T1', tiers)).toBe('T3');
    expect(promoteTier('T1', 'T1', tiers)).toBe('T1');
    expect(promoteTier('unknown', 'T1', tiers)).toBe('T1');
  });
});

describe('venue windows', () => {
  const windows = timelineWindows([
    { id: 'i', label: 'Install', start: '2030-05-04', end: '2030-05-09' },
    { id: 'c', label: 'Competition', start: '2030-05-10', end: '2030-05-11' },
    { id: 'd', label: 'Derig', start: '2030-05-12', end: '2030-05-13' },
  ]);

  it('keeps the order given and counts days inclusive', () => {
    expect(windows.map((w) => [w.label, w.start, w.end, w.days])).toEqual([
      ['Install', '2030-05-04', '2030-05-09', 6],
      ['Competition', '2030-05-10', '2030-05-11', 2],
      ['Derig', '2030-05-12', '2030-05-13', 2],
    ]);
    expect(timelineWindows([{ id: 'x', label: 'Backwards', start: '2030-05-04', end: '2030-05-01' }])).toEqual([]);
  });

  it('finds the span, overlaps and calendar order', () => {
    const list = [
      { id: 'b', label: 'Rehearsal', start: '2030-05-08', end: '2030-05-10' },
      { id: 'a', label: 'Install', start: '2030-05-01', end: '2030-05-09' },
      { id: 'c', label: 'Show', start: '2030-05-11', end: '2030-05-11' },
    ];
    expect(windowsSpan(list)).toEqual({ start: '2030-05-01', end: '2030-05-11' });
    expect(windowsSpan([])).toBeNull();
    expect(Object.fromEntries(windowOverlaps(list))).toEqual({ b: ['Install'], a: ['Rehearsal'] });
    expect(sortWindowsByStart(list).map((w) => w.id)).toEqual(['a', 'b', 'c']);
  });

  it('places labor at the start of its phase and reports overflow', () => {
    const rows = [
      { id: 'a', phase: 'install', crew: 4, days: 3 },
      { id: 'b', phase: 'Install', crew: 2, days: 10 },
      { id: 'c', phase: 'Somewhere', crew: 9, days: 1 },
    ];
    const s = scheduleLabor(rows, windows);
    expect(s.map((x) => [x.window?.label ?? null, x.placedDays, x.overflowDays])).toEqual([
      ['Install', 3, 0],
      ['Install', 6, 4],
      [null, 0, 1],
    ]);
    const byDay = crewByDay(rows, s);
    expect(byDay.get('2030-05-04')).toBe(6);
    expect(byDay.get('2030-05-08')).toBe(2);
    expect(peakCrew(byDay)).toEqual({ crew: 6, day: '2030-05-04' });
  });
});

import { describe, expect, it } from 'vitest';
import { crewByDay, firstPhaseWindow, peakCrew, promoteTier, rowWindows, scheduleLabor, sortWindowsByStart, timelineWindows, windowFor, windowOverlaps, windowsSpan } from '../src/venue-plan.js';
import { parsePastedVenues } from '../src/venues.js';

const tiers = ['T0', 'T1', 'T2', 'T3'];

describe('venue plan tiers', () => {
  it('only ever makes a row firmer', () => {
    expect(promoteTier('T0', 'T1', tiers)).toBe('T1');
    expect(promoteTier('T3', 'T1', tiers)).toBe('T3');
    expect(promoteTier('T1', 'T1', tiers)).toBe('T1');
    expect(promoteTier('unknown', 'T1', tiers)).toBe('T1');
  });
});

describe('venue windows', () => {
  const windows = timelineWindows([
    { id: 'i', label: 'Install', phaseId: 'p-install', phase: 'Install', start: '2030-05-04', end: '2030-05-09' },
    { id: 'c', label: 'Competition', phaseId: null, phase: '', start: '2030-05-10', end: '2030-05-11' },
    { id: 'd', label: 'Derig', phaseId: 'p-derig', phase: 'Derig', start: '2030-05-12', end: '2030-05-13' },
  ]);

  it('keeps the order given and counts days inclusive', () => {
    expect(windows.map((w) => [w.label, w.start, w.end, w.days])).toEqual([
      ['Install', '2030-05-04', '2030-05-09', 6],
      ['Competition', '2030-05-10', '2030-05-11', 2],
      ['Derig', '2030-05-12', '2030-05-13', 2],
    ]);
    expect(timelineWindows([{ id: 'x', label: 'Backwards', phaseId: null, phase: '', start: '2030-05-04', end: '2030-05-01' }])).toEqual([]);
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

  it('finds a row\'s window by its link, never by name', () => {
    expect(windowFor('i', windows)?.label).toBe('Install');
    expect(windowFor('Install', windows)).toBeNull();
    expect(windowFor(null, windows)).toBeNull();
  });

  it('offers rows the windows that have a phase, several of one phase included', () => {
    const many = timelineWindows([
      { id: 'x', label: 'Exclusive use', phaseId: null, phase: '', start: '2030-05-01', end: '2030-05-20' },
      { id: 'a', label: 'Install floor one', phaseId: 'p-install', phase: 'Install', start: '2030-05-06', end: '2030-05-08' },
      { id: 'b', label: 'Install floor two', phaseId: 'p-install', phase: 'Install', start: '2030-05-04', end: '2030-05-05' },
      { id: 'r', label: 'Remove floor one', phaseId: 'p-derig', phase: 'Derig', start: '2030-05-12', end: '2030-05-13' },
    ]);
    expect(rowWindows(many).map((w) => w.key)).toEqual(['a', 'b', 'r']);
    // Equipment with no days starts from the earliest window that has a phase, not the information-only one before it.
    expect(firstPhaseWindow(many)?.key).toBe('b');
    expect(firstPhaseWindow(timelineWindows([{ id: 'x', label: 'Exclusive use', phaseId: null, phase: '', start: '2030-05-01', end: '2030-05-20' }]))).toBeNull();
  });

  it('places labor at the start of its window and reports overflow', () => {
    const rows = [
      { id: 'a', windowId: 'i', crew: 4, days: 3 },
      { id: 'b', windowId: 'i', crew: 2, days: 10 },
      { id: 'c', windowId: null, crew: 9, days: 1 },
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

describe('pasting several venues', () => {
  const have = { codes: ['HALL-1'], names: ['North Hall'], clusters: ['Downtown', 'Harbour'] };

  it('reads code, name and an optional cluster from commas or tabs', () => {
    expect(parsePastedVenues('ARENA, City Arena, downtown\nPOOL\tAquatic Centre\n\nFIELD, Playing Field', have)).toEqual([
      { line: 1, code: 'ARENA', name: 'City Arena', cluster: 'Downtown', problem: null },
      { line: 2, code: 'POOL', name: 'Aquatic Centre', cluster: '', problem: null },
      { line: 4, code: 'FIELD', name: 'Playing Field', cluster: '', problem: null },
    ]);
    expect(parsePastedVenues('DOME, Dome, East Stand, Harbour', have)[0]).toMatchObject({ name: 'Dome, East Stand', cluster: 'Harbour', problem: null });
  });

  it('says what is wrong with a row before anything is added', () => {
    const rows = parsePastedVenues('hall-1, Another Hall\nGYM, north hall \nGYM2\nTRACK, Track, Uptown\nNEW, New Venue\nnew, Other Venue', have);
    expect(rows.map((r) => r.problem)).toEqual([
      'The code hall-1 is already taken',
      'The name north hall is already taken',
      'Give a code and a name',
      '"Uptown" is not in the Clusters list',
      null,
      'The code new is already taken',
    ]);
  });
});

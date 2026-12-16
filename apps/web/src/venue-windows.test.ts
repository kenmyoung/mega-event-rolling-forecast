import { describe, expect, it } from 'vitest';
import { daysIn, moveRow, overlapNotes, toWindowBody, toWindowRows, windowErrors, windowHold, type WindowRow } from './venue-windows';

const r = (key: string, label: string, start: string, end: string): WindowRow => ({ key, label, phaseId: '', start, end, placed: 0 });

describe('venue window editing', () => {
  it('flags missing names, repeated names and reversed dates', () => {
    const errors = windowErrors([r('a', 'Install', '2030-05-01', '2030-05-03'), r('b', 'install ', '2030-05-04', '2030-05-05'), r('c', '', '2030-05-01', '2030-05-01'), r('d', 'Derig', '2030-05-09', '2030-05-08'), r('e', 'Show', '', '')]);
    expect(Object.fromEntries(errors)).toEqual({
      b: 'Another window is already called install',
      c: 'Give the window a name',
      d: 'End is before start',
      e: 'Enter a start and an end date',
    });
  });

  it('notes overlaps without blocking them', () => {
    const rows = [r('a', 'Install', '2030-05-01', '2030-05-10'), r('b', 'Rehearsal', '2030-05-09', '2030-05-12'), r('c', 'Show', '2030-05-13', '2030-05-13')];
    expect(windowErrors(rows).size).toBe(0);
    expect(Object.fromEntries(overlapNotes(rows))).toEqual({ a: 'Overlaps Rehearsal', b: 'Overlaps Install' });
  });

  it('reads saved windows with their phase and the rows placed on them, and sends a window with no phase as none', () => {
    const saved = [
      { id: 'w1', label: 'Exclusive use', phaseId: null, phase: '', start: '2030-05-01', end: '2030-05-20', rows: 0 },
      { id: 'w2', label: 'Install floor one', phaseId: 'p1', phase: 'Install', start: '2030-05-02', end: '2030-05-04', rows: 2 },
    ];
    const rows = toWindowRows(saved);
    expect(rows.map((x) => [x.id, x.phaseId, x.placed])).toEqual([['w1', '', 0], ['w2', 'p1', 2]]);
    expect(rows.map(toWindowBody)).toEqual([
      { id: 'w1', label: 'Exclusive use', phaseId: null, start: '2030-05-01', end: '2030-05-20' },
      { id: 'w2', label: 'Install floor one', phaseId: 'p1', start: '2030-05-02', end: '2030-05-04' },
    ]);
    expect(toWindowBody({ ...r('n', ' New one ', '2030-06-01', '2030-06-02'), phaseId: 'p1' })).toEqual({ label: 'New one', phaseId: 'p1', start: '2030-06-01', end: '2030-06-02' });
    // A window with rows on it keeps its phase and cannot be removed; renaming it while editing does not change the note.
    expect(windowHold(rows[0]!, saved)).toBeNull();
    expect(windowHold({ ...rows[1]!, label: 'Renamed' }, saved)).toBe('2 labor rows are on Install floor one');
  });

  it('moves rows within bounds and counts days inclusive', () => {
    expect(moveRow(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveRow(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(daysIn('2030-05-01', '2030-05-01')).toBe(1);
    expect(daysIn('2030-05-01', '2030-05-13')).toBe(13);
    expect(daysIn('2030-05-02', '2030-05-01')).toBeNull();
  });
});

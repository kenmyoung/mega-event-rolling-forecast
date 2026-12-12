import { describe, expect, it } from 'vitest';
import { daysIn, moveRow, overlapNotes, windowErrors, type WindowRow } from './venue-windows';

const r = (key: string, label: string, start: string, end: string): WindowRow => ({ key, label, start, end });

describe('venue window editing', () => {
  it('flags missing labels, repeated labels and reversed dates', () => {
    const errors = windowErrors([r('a', 'Install', '2030-05-01', '2030-05-03'), r('b', 'install ', '2030-05-04', '2030-05-05'), r('c', '', '2030-05-01', '2030-05-01'), r('d', 'Derig', '2030-05-09', '2030-05-08'), r('e', 'Show', '', '')]);
    expect(Object.fromEntries(errors)).toEqual({
      b: 'Another window is already called install',
      c: 'Give the window a label',
      d: 'End is before start',
      e: 'Enter a start and an end date',
    });
  });

  it('notes overlaps without blocking them', () => {
    const rows = [r('a', 'Install', '2030-05-01', '2030-05-10'), r('b', 'Rehearsal', '2030-05-09', '2030-05-12'), r('c', 'Show', '2030-05-13', '2030-05-13')];
    expect(windowErrors(rows).size).toBe(0);
    expect(Object.fromEntries(overlapNotes(rows))).toEqual({ a: 'Overlaps Rehearsal', b: 'Overlaps Install' });
  });

  it('moves rows within bounds and counts days inclusive', () => {
    expect(moveRow(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveRow(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(daysIn('2030-05-01', '2030-05-01')).toBe(1);
    expect(daysIn('2030-05-01', '2030-05-13')).toBe(13);
    expect(daysIn('2030-05-02', '2030-05-01')).toBeNull();
  });
});

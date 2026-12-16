import { describe, expect, it } from 'vitest';
import { windowChoices, windowText } from './row-windows';

const w = (id: string, label: string, phase: string) => ({ id, label, phaseId: phase ? `p-${phase}` : null, phase, start: '2030-05-01', end: '2030-05-02' });

describe('placing a labor row on a window', () => {
  const windows = [w('x', 'Exclusive use period', ''), w('a', 'Install floor one', 'Install'), w('b', 'Remove floor one', 'Derig'), w('c', 'Install floor two', 'Install')];

  it('offers the windows that have a phase, in the venue’s order, several of one phase included', () => {
    expect(windowChoices(windows).map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(windowChoices(undefined)).toEqual([]);
  });

  it('keeps the window a row is already on in the list, even with no phase', () => {
    expect(windowChoices(windows, 'x').map((c) => c.id)).toEqual(['x', 'a', 'b', 'c']);
  });

  it('names a window with its phase unless the name already says it', () => {
    expect(windowText(windows[1]!)).toBe('Install floor one');
    expect(windowText(windows[2]!)).toBe('Remove floor one (Derig)');
    expect(windowText(windows[0]!)).toBe('Exclusive use period');
    expect(windowChoices(windows).find((c) => c.id === 'b')).toEqual({ id: 'b', text: 'Remove floor one (Derig)', phase: 'Derig' });
  });
});

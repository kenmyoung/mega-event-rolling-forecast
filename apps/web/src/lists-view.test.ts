import { describe, expect, it } from 'vitest';
import type { ReferenceItem } from './api';
import { clashText, moved, nameClash, pasteSummary, pickerValues } from './lists-view';

const item = (id: string, value: string, over: Partial<ReferenceItem> = {}): ReferenceItem => ({ id, list: 'unit', value, sortOrder: 0, retired: false, version: 1, ...over });

describe('list names', () => {
  const items = [item('a', 'Each'), item('b', 'Hour'), item('c', 'Pallet', { retired: true })];

  it('finds a name already in the list, ignoring capitals and end spaces', () => {
    expect(nameClash(items, ' each ')).toBe('live');
    expect(nameClash(items, 'PALLET')).toBe('retired');
    expect(nameClash(items, 'Day')).toBeNull();
    expect(nameClash(items, '   ')).toBeNull();
  });

  it('lets a value keep its own name when it is renamed', () => {
    expect(nameClash(items, 'EACH', 'a')).toBeNull();
    expect(nameClash(items, 'Hour', 'a')).toBe('live');
  });

  it('says what to do about a clash', () => {
    expect(clashText('live')).toBe('Already in the list.');
    expect(clashText('retired')).toMatch(/Restore it/);
    expect(clashText(null)).toBeNull();
  });
});

describe('list order', () => {
  it('moves a value one step and stops at the ends', () => {
    expect(moved(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moved(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moved(['a', 'b', 'c'], 'a', -1)).toBeNull();
    expect(moved(['a', 'b', 'c'], 'c', 1)).toBeNull();
    expect(moved(['a', 'b'], 'x', 1)).toBeNull();
  });
});

describe('paste several', () => {
  it('reports what was added and what was already there', () => {
    expect(pasteSummary(3, [])).toBe('Added 3 values.');
    expect(pasteSummary(1, ['Each'])).toBe('Added 1 value. Already in the list: Each.');
    expect(pasteSummary(0, ['Each', 'Hour'])).toBe('Nothing new was added. Already in the list: Each, Hour.');
  });
});

describe('pickers', () => {
  const items = [item('a', 'Each'), item('b', 'Pallet', { retired: true }), item('c', 'Build', { list: 'phase' })];

  it('offers the live values of one list', () => {
    expect(pickerValues(items, 'unit')).toEqual(['Each']);
    expect(pickerValues(items, 'phase')).toEqual(['Build']);
    expect(pickerValues(undefined, 'unit')).toEqual([]);
  });

  it('keeps the value a record already has, retired or not in the list', () => {
    expect(pickerValues(items, 'unit', 'Pallet')).toEqual(['Each', 'Pallet']);
    expect(pickerValues(items, 'unit', 'each')).toEqual(['Each']);
    expect(pickerValues(items, 'unit', 'Crate')).toEqual(['Each', 'Crate']);
  });
});

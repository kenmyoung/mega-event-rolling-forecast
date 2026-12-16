import { describe, expect, it } from 'vitest';
import type { CatalogItem, MixProfile, ReferenceItem } from './api';
import { lineCategory, listChoices, ownerText, pastedText, rowGroups, rowTargets, SHAPE_FIELDS, targetBody } from './lines-view';

const item = (id: string, code: string, pricing: CatalogItem['pricing'], over: Partial<CatalogItem> = {}): CatalogItem =>
  ({ id, code, description: `Item ${code}`, discipline: '', unit: 'each', side: 'Sell', pricing, retired: false, clientRate: 10, ...over }) as CatalogItem;
const mix = (id: string, code: string, over: Partial<MixProfile> = {}): MixProfile => ({ id, code, description: `Mix ${code}`, unit: 'each', clientRate: 7, ...over });
const value = (id: string, list: string, name: string, retired = false): ReferenceItem => ({ id, list, value: name, sortOrder: 0, retired, version: 1 });

describe('forecast line screens', () => {
  it('names a line’s category by its model', () => {
    expect(lineCategory({ model: 'Rate card', revenueCategory: 'Production', expenseCategory: 'Freight' })).toBe('Production');
    expect(lineCategory({ model: 'Fixed', revenueCategory: 'Production', expenseCategory: '' })).toBe('Production');
    expect(lineCategory({ model: 'Expense', revenueCategory: '', expenseCategory: 'Freight' })).toBe('Freight');
  });

  it('still names an owner who has left the team', () => {
    expect(ownerText({ owner: '', ownerLeft: false })).toBe('');
    expect(ownerText({ owner: 'Sam', ownerLeft: false })).toBe('Sam');
    expect(ownerText({ owner: 'Sam', ownerLeft: true })).toBe('Sam (has left the team)');
  });

  it('offers a list’s live values by id and keeps a retired one the record already has', () => {
    const items = [value('a', 'workstream', 'North'), value('b', 'workstream', 'South', true), value('c', 'phase', 'Build')];
    expect(listChoices(items, 'workstream')).toEqual([{ id: 'a', text: 'North' }]);
    expect(listChoices(items, 'workstream', 'b')).toEqual([
      { id: 'a', text: 'North' },
      { id: 'b', text: 'South (retired)' },
    ]);
    expect(listChoices(undefined, 'workstream')).toEqual([]);
  });

  it('says what pasted lines were added', () => {
    expect(pastedText([])).toBe('Nothing was added.');
    expect(pastedText([{ code: 'L-004' }])).toBe('Added 1 line: L-004.');
    expect(pastedText([{ code: 'L-004' }, { code: 'L-005' }, { code: 'L-006' }])).toBe('Added 3 lines: L-004 to L-006.');
  });
});

describe('what a quantity row can be for', () => {
  const catalog = [
    item('1', 'B-CREW', 'Labor', { discipline: 'Crew' }),
    item('2', 'A-LIFT', 'Rental'),
    item('3', 'C-SIGN', 'Unit'),
    item('4', 'D-COST', 'Unit', { side: 'Cost' }),
    item('5', 'E-OLD', 'Labor', { retired: true }),
    item('6', 'A-CREW', 'Labor'),
  ];
  const mixes = [mix('m1', 'B-MIX'), mix('m2', 'Z-OLD', { retired: true })];

  it('groups live items with a client price by pricing model, a mix with the items priced per unit', () => {
    const groups = rowTargets(catalog, mixes);
    expect(groups.map((g) => [g.label, g.targets.map((t) => t.code)])).toEqual([
      ['Labor', ['A-CREW', 'B-CREW']],
      ['Rental', ['A-LIFT']],
      ['Per unit', ['B-MIX', 'C-SIGN']],
    ]);
    expect(groups[0]!.targets[1]).toMatchObject({ value: 'item:1', kind: 'item', shape: 'labor', text: 'B-CREW · Item B-CREW (Crew)' });
    expect(groups[2]!.targets[0]).toMatchObject({ value: 'mix:m1', kind: 'mix', shape: 'quantity', clientRate: 7 });
  });

  it('leaves out a group with nothing in it, and keeps one shape when a row’s item is changed', () => {
    expect(rowTargets([item('3', 'C-SIGN', 'Unit')], []).map((g) => g.label)).toEqual(['Per unit']);
    expect(rowTargets(catalog, mixes, 'rental').flatMap((g) => g.targets.map((t) => t.code))).toEqual(['A-LIFT']);
    expect(rowTargets(undefined, undefined)).toEqual([]);
  });

  it('names an item or a mix in a request', () => {
    expect(targetBody({ kind: 'item', id: '1' })).toEqual({ itemId: '1' });
    expect(targetBody({ kind: 'mix', id: 'm1' })).toEqual({ mixId: 'm1' });
  });

  it('groups rows by shape in a fixed order and gives each shape its fields', () => {
    const rows = [{ id: 'a', shape: 'quantity' as const }, { id: 'b', shape: 'labor' as const }, { id: 'c', shape: 'quantity' as const }];
    expect(rowGroups(rows).map((g) => [g.label, g.rows.map((r) => r.id)])).toEqual([
      ['Labor', ['b']],
      ['Per unit', ['a', 'c']],
    ]);
    expect(SHAPE_FIELDS).toEqual({ labor: ['crew', 'days'], rental: ['units', 'days'], quantity: ['quantity'] });
  });
});

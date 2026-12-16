import { describe, expect, it } from 'vitest';
import type { CatalogItem } from './api';
import { disciplines, filterCatalog, pickable, proposedChange, removal } from './rate-cards-view';

const item = (p: Partial<CatalogItem>): CatalogItem => ({
  id: p.code ?? 'x', code: 'X', disciplineId: null, discipline: '', description: '', unitId: 'u', unit: 'each', side: 'Sell', pricing: 'Unit', minHireDays: 0, variant: '', parentId: null, parentCode: '', retired: false, version: 1,
  clientRate: 0, clientAgreement: 'None', active: null, proposed: null, ...p,
});
const ref = (rate: number) => ({ id: 'r', version: 1, agreement: 'Submitted', rate });

const items = [
  item({ code: 'PNL-1', description: 'Panel', discipline: 'Print', active: ref(100), proposed: ref(110), check: 'OK' }),
  item({ code: 'LAB-1', description: 'Rigger', discipline: 'Labor', active: ref(50), check: 'Margin below floor' }),
  item({ code: 'NEW-1', description: 'Unpriced banner', discipline: 'Print' }),
  item({ code: 'CMP-1', description: 'Component', side: 'Cost' }),
];

describe('filterCatalog', () => {
  const q = { q: '', discipline: '', filter: 'all' as const };
  it('searches code and description', () => {
    expect(filterCatalog(items, { ...q, q: 'rig' }).map((i) => i.code)).toEqual(['LAB-1']);
    expect(filterCatalog(items, { ...q, q: 'pnl' }).map((i) => i.code)).toEqual(['PNL-1']);
  });
  it('filters by discipline and state', () => {
    expect(filterCatalog(items, { ...q, discipline: 'Print' }).map((i) => i.code)).toEqual(['PNL-1', 'NEW-1']);
    expect(filterCatalog(items, { ...q, filter: 'proposed' }).map((i) => i.code)).toEqual(['PNL-1']);
    expect(filterCatalog(items, { ...q, filter: 'attention' }).map((i) => i.code)).toEqual(['LAB-1']);
    expect(filterCatalog(items, { ...q, filter: 'unpriced' }).map((i) => i.code)).toEqual(['NEW-1']);
  });
  it('limits to the given codes when a cockpit link names them', () => {
    expect(filterCatalog(items, { ...q, only: ['NEW-1', 'LAB-1'] }).map((i) => i.code)).toEqual(['LAB-1', 'NEW-1']);
    expect(filterCatalog(items, { ...q, only: [] })).toEqual([]);
  });
});

describe('proposedChange', () => {
  it('is the fractional change, or null without a base', () => {
    expect(proposedChange(items[0]!)).toBeCloseTo(0.1);
    expect(proposedChange(items[1]!)).toBeNull();
  });
});

it('lists disciplines once, sorted', () => expect(disciplines(items)).toEqual(['Labor', 'Print']));

describe('pricing filter', () => {
  it('shows only items with that pricing model', () => {
    const list = [item({ code: 'VAN', pricing: 'Rental' }), item({ code: 'CREW', pricing: 'Labor' })];
    expect(filterCatalog(list, { q: '', discipline: '', pricing: 'Rental', filter: 'all' }).map((i) => i.code)).toEqual(['VAN']);
    expect(filterCatalog(list, { q: '', discipline: '', pricing: '', filter: 'all' })).toHaveLength(2);
  });
});

describe('retired items', () => {
  const q = { q: '', discipline: '', filter: 'all' as const };
  const withRetired = [...items, item({ code: 'OLD-1', description: 'Old banner', retired: true })];
  it('are left out of the list unless asked for, and shown when a link names them', () => {
    expect(filterCatalog(withRetired, q).map((i) => i.code)).not.toContain('OLD-1');
    expect(filterCatalog(withRetired, { ...q, retired: true }).map((i) => i.code)).toContain('OLD-1');
    expect(filterCatalog(withRetired, { ...q, only: ['OLD-1'] }).map((i) => i.code)).toEqual(['OLD-1']);
  });
  it('are not offered to a new record, and stay on the record that has one', () => {
    expect(pickable(withRetired).map((i) => i.code)).not.toContain('OLD-1');
    expect(pickable(withRetired, 'OLD-1').map((i) => i.code)).toContain('OLD-1');
    expect(pickable(undefined)).toEqual([]);
  });
});

describe('removal', () => {
  it('offers delete only while nothing uses the record, and says why otherwise', () => {
    expect(removal({ retired: false, uses: 0, usedBy: '' })).toEqual({ canDelete: true, note: '' });
    expect(removal({ retired: false, uses: 3, usedBy: '2 quantity rows and 1 mix' })).toMatchObject({ canDelete: false, note: expect.stringContaining('2 quantity rows and 1 mix') });
    expect(removal({ retired: true, uses: 3, usedBy: '3 quantity rows' }).note).toMatch(/^Retired\. Still used by 3 quantity rows/);
    expect(removal({ retired: true, uses: 0 })).toEqual({ canDelete: true, note: 'Retired, and nothing uses it.' });
  });
});

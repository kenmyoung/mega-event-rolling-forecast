import { describe, expect, it } from 'vitest';
import type { SupplierAssignment } from './api';
import { costedFromText, coverText, otherAssignments, ownAssignments, picksFrom, picksProblem, placeText, sharesFromPicks, suppliersText } from './assignments-view';

const one = (p: Partial<SupplierAssignment>): SupplierAssignment => ({
  id: 'a', version: 1, place: p.line ? 'line' : p.venue ? 'venue' : 'program', venue: null, line: null, cover: p.item ? 'item' : p.discipline ? 'discipline' : 'everything', item: null, discipline: null,
  suppliers: [{ supplierId: 's1', supplier: 'Crewco', retired: false, share: 1 }], withoutQuote: [], ...p,
});
const hall = { id: 'v1', code: 'HAL', name: 'Hall' };
const park = { id: 'v2', code: 'PRK', name: 'Park' };
const all = [
  one({ id: 'p-all' }),
  one({ id: 'p-item', item: { id: 'i1', code: 'PNL-1', description: 'Panel' } }),
  one({ id: 'v-print', venue: hall, discipline: { id: 'd1', name: 'Print' } }),
  one({ id: 'v-other', venue: park }),
  one({ id: 'l-own', line: { id: 'l1', code: 'L-001', description: '', venueId: 'v1' } }),
  one({ id: 'l-other', line: { id: 'l2', code: 'L-002', description: '', venueId: 'v2' } }),
];

describe('assignment wording', () => {
  it('says what an assignment covers, where it applies and who gets it', () => {
    expect(all.map(coverText)).toEqual(['Everything', 'PNL-1 · Panel', 'All Print', 'Everything', 'Everything', 'Everything']);
    expect(all.map(placeText)).toEqual(['Whole program', 'Whole program', 'Hall', 'Park', 'Line L-001', 'Line L-002']);
    expect(suppliersText(all[0]!)).toBe('Crewco');
    const split = one({ suppliers: [{ supplierId: 'a', supplier: 'Alpha', retired: false, share: 0.4 }, { supplierId: 'b', supplier: 'Beta', retired: false, share: 0.6 }] });
    expect(suppliersText(split)).toBe('Beta 60%, Alpha 40%');
  });
  it('says who a row is costed from and how that was decided', () => {
    expect(costedFromText(['Crewco'], 'venue')).toBe('Costed from Crewco: assigned for the venue');
    expect(costedFromText(['Alpha', 'Beta'], 'program')).toBe('Costed from Alpha and Beta: assigned for the whole program');
    expect(costedFromText(['Alpha'], 'dearest')).toBe('Costed from Alpha: the dearest quote, until a supplier is assigned');
    expect(costedFromText([], 'none')).toBe('');
  });
});

describe('assignments by place', () => {
  it('edits the ones made at the place itself', () => {
    expect(ownAssignments(all, { kind: 'program' }).map((a) => a.id)).toEqual(['p-all', 'p-item']);
    expect(ownAssignments(all, { kind: 'venue', venueId: 'v1', venueName: 'Hall' }).map((a) => a.id)).toEqual(['v-print']);
    expect(ownAssignments(all, { kind: 'line', lineId: 'l1', lineCode: 'L-001', venueId: 'v1', venueName: 'Hall' }).map((a) => a.id)).toEqual(['l-own']);
  });
  it('lists the ones made elsewhere that matter here, closest first', () => {
    expect(otherAssignments(all, { kind: 'line', lineId: 'l1', lineCode: 'L-001', venueId: 'v1', venueName: 'Hall' }).map((a) => a.id)).toEqual(['v-print', 'p-all', 'p-item']);
    expect(otherAssignments(all, { kind: 'venue', venueId: 'v1', venueName: 'Hall' }).map((a) => a.id)).toEqual(['p-all', 'p-item', 'l-own']);
    expect(otherAssignments(all, { kind: 'program' }).map((a) => a.id)).toEqual(['v-print', 'v-other', 'l-own', 'l-other']);
  });
});

describe('the suppliers of an assignment', () => {
  it('gives one supplier the whole of it', () => {
    expect(sharesFromPicks([{ supplierId: 's1', percent: '' }])).toEqual([{ supplierId: 's1', share: 1 }]);
    expect(picksProblem([{ supplierId: 's1', percent: '' }])).toBeNull();
  });
  it('needs a split to name each supplier once and add up to 100%', () => {
    expect(picksProblem([])).toMatch(/at least one supplier/);
    expect(picksProblem([{ supplierId: 's1', percent: '60' }, { supplierId: 's2', percent: '' }])).toMatch(/share, as a percentage/);
    expect(picksProblem([{ supplierId: 's1', percent: '60' }, { supplierId: 's2', percent: '30' }])).toMatch(/add up to 90%/);
    expect(picksProblem([{ supplierId: 's1', percent: '60' }, { supplierId: 's1', percent: '40' }])).toMatch(/named once/);
    expect(picksProblem([{ supplierId: 's1', percent: '60' }, { supplierId: 's2', percent: '40' }])).toBeNull();
    expect(sharesFromPicks([{ supplierId: 's1', percent: '60' }, { supplierId: 's2', percent: '40' }])).toEqual([{ supplierId: 's1', share: 0.6 }, { supplierId: 's2', share: 0.4 }]);
  });
  it('opens an assignment with the shares it has, largest first', () => {
    const split = one({ suppliers: [{ supplierId: 'a', supplier: 'Alpha', retired: false, share: 0.4 }, { supplierId: 'b', supplier: 'Beta', retired: false, share: 0.6 }] });
    expect(picksFrom(split)).toEqual([{ supplierId: 'b', percent: '60' }, { supplierId: 'a', percent: '40' }]);
  });
});

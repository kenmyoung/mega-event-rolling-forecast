import { describe, expect, it } from 'vitest';
import type { RoleRow } from './api';
import { copyName, leavesNobodyInCharge, nameProblem, roleChange, toDraft, withRight } from './roles-rules';

const role = (over: Partial<RoleRow> = {}): RoleRow => ({ id: 'r1', name: 'Planner', venueAccess: 'all', rights: ['program.read', 'quantities.edit'], sortOrder: 0, version: 1, members: 1, ...over });

describe('editing a role', () => {
  it('ticks and clears rights, keeping the system list order', () => {
    const d = toDraft(role());
    expect(withRight(d, 'forecast.view', true).rights).toEqual(['program.read', 'forecast.view', 'quantities.edit']);
    expect(withRight(d, 'program.read', false).rights).toEqual(['quantities.edit']);
    expect(withRight(d, 'program.read', true).rights).toEqual(d.rights);
  });
  it('sends only what changed, and nothing when nothing did', () => {
    const saved = role();
    expect(roleChange(saved, toDraft(saved))).toBeNull();
    expect(roleChange(saved, { ...toDraft(saved), name: '  Planner ' })).toBeNull();
    expect(roleChange(saved, { ...toDraft(saved), name: 'Lead planner' })).toEqual({ name: 'Lead planner' });
    expect(roleChange(saved, { ...toDraft(saved), venueAccess: 'assigned' })).toEqual({ venueAccess: 'assigned' });
    expect(roleChange(saved, withRight(toDraft(saved), 'costs.view', true))).toEqual({ rights: ['program.read', 'costs.view', 'quantities.edit'] });
  });
});

describe('role names', () => {
  it('must be there and differ from each other, whatever the capitals', () => {
    const a = toDraft(role());
    expect(nameProblem([a, { ...a, id: 'r2', name: 'Other' }])).toBeNull();
    expect(nameProblem([{ ...a, name: ' ' }])).toMatch(/needs a name/);
    expect(nameProblem([a, { ...a, id: 'r2', name: 'planner' }])).toMatch(/Two roles are called planner/);
  });
  it('get a free name when a role is copied', () => {
    expect(copyName('Planner', ['Planner'])).toBe('Planner copy');
    expect(copyName('Planner', ['Planner', 'planner COPY'])).toBe('Planner copy 2');
  });
});

describe('lock-out', () => {
  const lead = role({ id: 'lead', name: 'Lead', rights: ['program.read', 'roles.manage', 'members.manage'], members: 1 });
  const spare = role({ id: 'spare', name: 'Spare', rights: ['program.read', 'roles.manage', 'members.manage'], members: 0 });
  it('is flagged when no role that people hold can manage roles and members any more', () => {
    expect(leavesNobodyInCharge([lead, spare], [toDraft(lead), toDraft(spare)])).toBe(false);
    expect(leavesNobodyInCharge([lead, spare], [withRight(toDraft(lead), 'roles.manage', false), toDraft(spare)])).toBe(true);
    expect(leavesNobodyInCharge([lead, spare], [withRight(toDraft(lead), 'members.manage', false), toDraft(spare)])).toBe(true);
  });
  it('is not flagged while another held role still can', () => {
    const second = { ...spare, members: 2 };
    expect(leavesNobodyInCharge([lead, second], [withRight(toDraft(lead), 'roles.manage', false), toDraft(second)])).toBe(false);
  });
});

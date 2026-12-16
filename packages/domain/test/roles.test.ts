import { describe, expect, it } from 'vitest';
import { ADMIN_RIGHTS, can, canEditVenueDetails, capabilitiesOf, combineRoles, isAdminRole, isVenueScoped, RIGHT_GROUPS, RIGHT_LABELS, RIGHTS, STARTER_ROLES, type Principal, type RoleDefinition } from '../src/index.js';

/** A person holding the given roles. Roles here are plain data, as they are in a program. */
const holding = (roles: RoleDefinition[], extra: Partial<Principal> = {}): Principal => ({
  userId: 'u',
  isSystemAdmin: false,
  roles: roles.map((r, i) => ({ id: String(i), name: r.name })),
  ...combineRoles(roles),
  ...extra,
});
const starter = (name: string) => STARTER_ROLES.find((r) => r.name === name)!;
const role = (rights: RoleDefinition['rights'], venueAccess: RoleDefinition['venueAccess'] = 'all'): RoleDefinition => ({ name: 'Any name', venueAccess, rights });

describe('rights', () => {
  it('are a fixed list of 25, each labelled and shown once on the Roles & Rights screen', () => {
    expect(RIGHTS).toHaveLength(25);
    expect(new Set(RIGHTS).size).toBe(25);
    expect(Object.keys(RIGHT_LABELS).sort()).toEqual([...RIGHTS].sort());
    expect(RIGHT_GROUPS.flatMap((g) => g.rights).sort()).toEqual([...RIGHTS].sort());
  });
  it('come only from the roles a person holds, whatever those roles are called', () => {
    const p = holding([role(['program.read', 'risks.manage'])]);
    expect(can(p, 'risks.manage')).toBe(true);
    expect(can(p, 'lines.manage')).toBe(false);
    expect(capabilitiesOf(p)).toEqual(['program.read', 'risks.manage']);
  });
  it('add up across several roles', () => {
    const p = holding([role(['program.read', 'quantities.edit']), role(['costs.view'])]);
    expect(capabilitiesOf(p)).toEqual(['program.read', 'costs.view', 'quantities.edit']);
  });
  it('are all held by a system admin, who sits outside roles', () => {
    const admin: Principal = { userId: 'a', isSystemAdmin: true, roles: [], rights: [], venueAccess: 'all' };
    expect(capabilitiesOf(admin)).toEqual([...RIGHTS]);
    expect(isVenueScoped(admin)).toBe(false);
  });
  it('are none for someone with no role', () => {
    expect(can(holding([]), 'program.read')).toBe(false);
  });
});

describe('venue access', () => {
  it('limits a person to assigned venues unless a role that sees the forecast reaches all venues', () => {
    expect(isVenueScoped(holding([role(['program.read', 'forecast.view'], 'assigned')]))).toBe(true);
    expect(isVenueScoped(holding([role(['program.read', 'forecast.view'], 'all')]))).toBe(false);
    // The widest access wins when someone holds several roles.
    expect(isVenueScoped(holding([role(['program.read', 'forecast.view'], 'assigned'), role(['program.read', 'forecast.view'], 'all')]))).toBe(false);
  });
  it('is not widened by a role that cannot see the forecast', () => {
    const p = holding([role(['program.read', 'forecast.view'], 'assigned'), role(['program.read', 'pay.view'], 'all')]);
    expect(isVenueScoped(p)).toBe(true);
  });
  it('keeps the forecast from anyone with no right to see it', () => {
    expect(isVenueScoped(holding([role(['program.read', 'team.staff'], 'all')]))).toBe(true);
  });
});

describe('starter roles', () => {
  it('have distinct names and only listed rights, in the system list order', () => {
    expect(new Set(STARTER_ROLES.map((r) => r.name.toLowerCase())).size).toBe(STARTER_ROLES.length);
    for (const r of STARTER_ROLES) expect(r.rights, r.name).toEqual(RIGHTS.filter((x) => r.rights.includes(x)));
  });
  it('include exactly one role that can manage both roles and members, so a new program is never locked out', () => {
    expect(STARTER_ROLES.filter((r) => isAdminRole(r.rights)).map((r) => r.name)).toEqual(['Program Director']);
    expect(ADMIN_RIGHTS).toEqual(['roles.manage', 'members.manage']);
  });
  it('hide internal costs from the venue roles and the executive viewer', () => {
    for (const name of ['Venue Owner', 'Install Manager', 'Executive viewer']) expect(can(holding([starter(name)]), 'costs.view'), name).toBe(false);
    expect(can(holding([starter('Finance / Commercial lead')]), 'costs.view')).toBe(true);
  });
  it('limit the venue roles to their assigned venues', () => {
    expect(isVenueScoped(holding([starter('Venue Owner')]))).toBe(true);
    expect(isVenueScoped(holding([starter('Install Manager')]))).toBe(true);
    expect(isVenueScoped(holding([starter('Venue Owner'), starter('Finance / Commercial lead')]))).toBe(false);
    expect(isVenueScoped(holding([starter('Program Director')]))).toBe(false);
  });
  it('keep the forecast from HR, also when combined with a venue role', () => {
    const hr = holding([starter('HR')]);
    expect(can(hr, 'forecast.view')).toBe(false);
    expect(can(hr, 'pay.view')).toBe(true);
    expect(isVenueScoped(hr)).toBe(true);
    expect(isVenueScoped(holding([starter('HR'), starter('Venue Owner')]))).toBe(true);
  });
  it('split rate work: the catalog and client rates are separate rights, both with the director and finance lead', () => {
    for (const name of ['Program Director', 'Finance / Commercial lead']) {
      expect(can(holding([starter(name)]), 'catalog.manage'), name).toBe(true);
      expect(can(holding([starter(name)]), 'client_rates.manage'), name).toBe(true);
    }
    for (const name of ['Production / Install / Logistics manager', 'Venue Owner']) {
      expect(can(holding([starter(name)]), 'catalog.manage'), name).toBe(false);
      expect(can(holding([starter(name)]), 'client_rates.manage'), name).toBe(false);
    }
  });
  it('let area managers propose assumptions, and directors, finance and steering adopt them', () => {
    const area = holding([starter('Production / Install / Logistics manager')]);
    expect(can(area, 'assumptions.propose')).toBe(true);
    expect(can(area, 'assumptions.adopt')).toBe(false);
    for (const name of ['Program Director', 'Finance / Commercial lead', 'Steering Committee']) expect(can(holding([starter(name)]), 'assumptions.adopt'), name).toBe(true);
    expect(can(holding([starter('Venue Owner')]), 'assumptions.propose')).toBe(false);
  });
  it('let venue roles enter quantities and take their plan to the client, but not manage lines', () => {
    for (const name of ['Venue Owner', 'Install Manager']) {
      const p = holding([starter(name)]);
      expect(can(p, 'quantities.edit'), name).toBe(true);
      expect(can(p, 'plan.submit'), name).toBe(true);
      expect(can(p, 'plan.approve'), name).toBe(true);
      expect(can(p, 'lines.manage'), name).toBe(false);
    }
    expect(can(holding([starter('Production / Install / Logistics manager')]), 'lines.manage')).toBe(true);
    expect(can(holding([starter('Executive viewer')]), 'quantities.edit')).toBe(false);
  });
  it('let only the Program Director manage roles and rights', () => {
    expect(STARTER_ROLES.filter((r) => r.rights.includes('roles.manage')).map((r) => r.name)).toEqual(['Program Director']);
  });
  it('let everyone but HR see the forecast', () => {
    expect(STARTER_ROLES.filter((r) => !r.rights.includes('forecast.view')).map((r) => r.name)).toEqual(['HR']);
  });
});

describe('venue details', () => {
  it('can be kept by the named Venue Owner, whatever their role, and by anyone who manages venues', () => {
    expect(canEditVenueDetails(holding([starter('Install Manager')]), { ownerId: 'u' })).toBe(true);
    expect(canEditVenueDetails(holding([role(['program.read'])]), { ownerId: 'u' })).toBe(true);
    expect(canEditVenueDetails(holding([role(['program.read'])]), { ownerId: 'someone else' })).toBe(false);
    expect(canEditVenueDetails(holding([starter('Install Manager')]), { ownerId: null })).toBe(false);
    expect(canEditVenueDetails(holding([role(['program.read', 'venues.manage'])]), { ownerId: null })).toBe(true);
  });
});

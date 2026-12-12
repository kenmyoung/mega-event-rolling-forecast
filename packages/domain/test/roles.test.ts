import { describe, expect, it } from 'vitest';
import { can, canEditVenueDetails, isVenueScoped, type Principal } from '../src/index.js';

const p = (roles: Principal['roles'], extra: Partial<Principal> = {}): Principal => ({ userId: 'u', isSystemAdmin: false, roles, ...extra });

describe('capabilities', () => {
  it('hides internal costs from venue roles', () => {
    expect(can(p(['venue_cluster_manager']), 'costs.view')).toBe(false);
    expect(can(p(['installation_manager']), 'costs.view')).toBe(false);
    expect(can(p(['finance_lead']), 'costs.view')).toBe(true);
  });
  it('lets executives see costs only when the program allows it', () => {
    expect(can(p(['executive_viewer']), 'costs.view')).toBe(false);
    expect(can(p(['executive_viewer'], { executivesSeeCosts: true }), 'costs.view')).toBe(true);
  });
  it('gives system admins everything', () => {
    expect(can(p([], { isSystemAdmin: true }), 'program.manage')).toBe(true);
  });
  it('denies non-members', () => {
    expect(can(p([]), 'program.read')).toBe(false);
  });
});

describe('venue scoping', () => {
  it('applies only when every role is a venue role', () => {
    expect(isVenueScoped(p(['venue_cluster_manager']))).toBe(true);
    expect(isVenueScoped(p(['venue_cluster_manager', 'finance_lead']))).toBe(false);
    expect(isVenueScoped(p(['program_director']))).toBe(false);
  });
});

describe('rate management', () => {
  it('is limited to the program director and finance lead', () => {
    expect(can(p(['finance_lead']), 'rates.manage')).toBe(true);
    expect(can(p(['program_director']), 'rates.manage')).toBe(true);
    expect(can(p(['area_manager']), 'rates.manage')).toBe(false);
    expect(can(p(['venue_cluster_manager']), 'rates.manage')).toBe(false);
  });
});

describe('assumptions', () => {
  it('lets area managers propose, and directors, finance and steering adopt', () => {
    expect(can(p(['area_manager']), 'assumptions.propose')).toBe(true);
    expect(can(p(['area_manager']), 'assumptions.adopt')).toBe(false);
    for (const r of ['program_director', 'finance_lead', 'steering_committee'] as const) expect(can(p([r]), 'assumptions.adopt'), r).toBe(true);
    expect(can(p(['venue_cluster_manager']), 'assumptions.propose')).toBe(false);
  });
});

describe('lines and quantities', () => {
  it('lets venue roles enter quantities but not manage lines', () => {
    for (const r of ['venue_cluster_manager', 'installation_manager'] as const) {
      expect(can(p([r]), 'quantities.edit'), r).toBe(true);
      expect(can(p([r]), 'lines.manage'), r).toBe(false);
    }
    expect(can(p(['area_manager']), 'lines.manage')).toBe(true);
    expect(can(p(['executive_viewer']), 'quantities.edit')).toBe(false);
  });
});

describe('venue details', () => {
  it('can be kept by the named Venue Owner, whatever their role, and by venue managers', () => {
    expect(canEditVenueDetails(p(['installation_manager']), { ownerId: 'u' })).toBe(true);
    expect(canEditVenueDetails(p(['area_manager']), { ownerId: 'u' })).toBe(true);
    expect(canEditVenueDetails(p(['area_manager']), { ownerId: 'someone else' })).toBe(false);
    expect(canEditVenueDetails(p(['installation_manager']), { ownerId: null })).toBe(false);
    expect(canEditVenueDetails(p(['program_director']), { ownerId: null })).toBe(true);
  });
});

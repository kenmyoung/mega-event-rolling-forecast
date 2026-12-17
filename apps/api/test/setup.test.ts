// Program setup: creating a program (blank or from another program's setup),
// people and team roles, venues and lists.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STARTER_BANDS, STARTER_ROLES } from '@rolling-forecast/domain';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const base = { name: 'Test event', client: 'Test client', currency: 'USD', asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 6 };

describe('creating a program', () => {
  it('is for system admins only', async () => {
    const director = await ctx.as('director@example.com');
    expect((await director('POST', '/programs', { ...base, code: 'NOPE' })).statusCode).toBe(403);
  });

  it('starts with no data but with its tiers and roles in place, puts the creator in charge, and the screens work', async () => {
    const admin = await ctx.as('admin@example.com');
    const res = await admin('POST', '/programs', { ...base, code: 'BLANK' });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    // Defaults a new program takes when nothing is said.
    expect(res.json()).toMatchObject({ stage: 'Pursuit', contingencyBudget: 0, managementReservePct: 0, drawdownApprovalThreshold: 0 });
    // Every tier is there from the start, with the starter percentages.
    expect(res.json().bands).toEqual(STARTER_BANDS);
    // So are the starter roles, as the program's own rows, and the creator holds the one that can manage roles and members.
    const { roles } = (await admin('GET', `/programs/${id}/roles`)).json();
    expect(roles.map((r: any) => ({ name: r.name, venueAccess: r.venueAccess, rights: r.rights }))).toEqual(STARTER_ROLES);
    const members = (await admin('GET', `/programs/${id}/members`)).json();
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ email: 'admin@example.com' });
    expect(roles.find((r: any) => r.id === members[0].roleId).rights).toEqual(expect.arrayContaining(['roles.manage', 'members.manage']));
    for (const path of ['/cockpit', '/lines', '/venues', '/reference', '/assumptions', '/risks', '/contingency', '/snapshots', '/imports', '/catalog']) {
      const r = await admin('GET', `/programs/${id}${path}`);
      expect(r.statusCode, `${path}: ${r.body.slice(0, 200)}`).toBe(200);
    }
  });

  it('can copy roles, tier percentages, lists and assumptions from another program', async () => {
    const admin = await ctx.as('admin@example.com');
    // A role the source program made for itself comes across with its rights.
    const own = await admin('POST', `/programs/${ctx.programId}/roles`, { name: 'Copy check', venueAccess: 'assigned', rights: ['program.read', 'risks.manage'] });
    expect(own.statusCode).toBe(201);
    // So are tier percentages the source program has changed.
    const source = (await admin('GET', `/programs/${ctx.programId}`)).json();
    const changed = await admin('PATCH', `/programs/${ctx.programId}`, { version: source.version, bands: { quantity: source.bands.quantity.map((b: any) => (b.tier === 'Estimate' ? { ...b, low: -0.12, high: 0.18 } : b)) } });
    expect(changed.statusCode, changed.body).toBe(200);
    const res = await admin('POST', '/programs', { ...base, code: 'COPY', copyFrom: { programId: ctx.programId, parts: ['roles', 'bands', 'lists', 'assumptions'] } });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    const src = (await admin('GET', `/programs/${ctx.programId}`)).json();
    expect(res.json().bands).toEqual(src.bands);
    expect(res.json().bands).not.toEqual(STARTER_BANDS);
    const shape = (l: any[]) => l.map((r) => ({ name: r.name, venueAccess: r.venueAccess, rights: r.rights }));
    const copiedRoles = (await admin('GET', `/programs/${id}/roles`)).json().roles;
    expect(shape(copiedRoles)).toEqual(shape((await admin('GET', `/programs/${ctx.programId}/roles`)).json().roles));
    // They are the new program's own rows, not links to the source's.
    expect(copiedRoles.map((r: any) => r.id)).not.toContain(own.json().id);
    await admin('DELETE', `/programs/${ctx.programId}/roles/${own.json().id}`, { version: own.json().version });
    const lists = (l: any[]) => l.map((r) => `${r.list}:${r.value}`).sort();
    expect(lists((await admin('GET', `/programs/${id}/reference`)).json())).toEqual(lists((await admin('GET', `/programs/${ctx.programId}/reference`)).json()));
    const keys = (l: any[]) => l.map((a) => `${a.key}=${a.active?.value ?? a.value}`).sort();
    const copied = (await admin('GET', `/programs/${id}/assumptions`)).json();
    expect(copied.length).toBeGreaterThan(0);
    expect(keys(copied)).toEqual(keys((await admin('GET', `/programs/${ctx.programId}/assumptions`)).json()));
    // Venues and lines are not copied.
    expect((await admin('GET', `/programs/${id}/venues`)).json()).toEqual([]);
  });
});

describe('people and team', () => {
  it('lets a director add a person and give them a role, once', async () => {
    const director = await ctx.as('director@example.com');
    const created = await director('POST', '/users', { email: 'New.Person@Example.com', displayName: 'New Person' });
    expect(created.statusCode).toBe(201);
    expect(created.json().email).toBe('new.person@example.com');
    expect((await director('POST', '/users', { email: 'new.person@example.com', displayName: 'Again' })).statusCode).toBe(409);
    const url = `/programs/${ctx.programId}/members`;
    const roleId = await ctx.roleId('Production / Install / Logistics manager');
    expect((await director('POST', url, { userId: created.json().id, roleId })).statusCode).toBe(201);
    expect((await director('POST', url, { userId: created.json().id, roleId })).statusCode).toBe(409);
    expect((await director('GET', url)).json()).toEqual(expect.arrayContaining([expect.objectContaining({ displayName: 'New Person', roleId, role: 'Production / Install / Logistics manager' })]));
    // A role must be one of this program's own.
    const admin = await ctx.as('admin@example.com');
    const other = (await admin('POST', '/programs', { ...base, code: 'OTHER' })).json();
    const foreign = (await admin('GET', `/programs/${other.id}/roles`)).json().roles[0].id;
    expect((await director('POST', url, { userId: created.json().id, roleId: foreign })).statusCode).toBe(404);
    // They can now sign in (developer sign-in) and see the program.
    const login = await ctx.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: created.json().id } });
    const rf_session = login.cookies.find((c) => c.name === 'rf_session')!.value;
    expect((await ctx.app.inject({ url: `/programs/${ctx.programId}/lines`, cookies: { rf_session } })).statusCode).toBe(200);
  });

  it('keeps the people list from roles that do not manage members', async () => {
    const finance = await ctx.as('finance@example.com');
    expect((await finance('GET', '/users')).statusCode).toBe(403);
    expect((await finance('POST', '/users', { email: 'x@example.com', displayName: 'X' })).statusCode).toBe(403);
  });
});

describe('venues', () => {
  it('will not delete a venue that still has forecast lines', async () => {
    const director = await ctx.as('director@example.com');
    const venues = (await director('GET', `/programs/${ctx.programId}/venues`)).json();
    const lines = (await director('GET', `/programs/${ctx.programId}/lines`)).json();
    const used = venues.find((v: any) => lines.some((l: any) => l.venueCode === v.code || l.venueId === v.id));
    const res = await director('DELETE', `/programs/${ctx.programId}/venues/${used.id}`, { reason: 'Test', version: used.version });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/forecast line/);
    const v = (await director('POST', `/programs/${ctx.programId}/venues`, { code: 'TMP', name: 'Temporary' })).json();
    expect((await director('DELETE', `/programs/${ctx.programId}/venues/${v.id}`, { reason: 'Not needed', version: v.version })).statusCode).toBe(200);
  });
});

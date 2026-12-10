// Program setup: creating a program (blank or from another program's setup),
// people and team roles, venues and lists.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const EMPTY_BANDS = { quantity: [], clientRate: [], supplierRate: [], lumpSum: [] };
const base = { name: 'Test event', client: 'Test client', currency: 'USD', asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 6, contingencyBudget: 0, managementReservePct: 0, bands: EMPTY_BANDS };

describe('creating a program', () => {
  it('is for system admins only', async () => {
    const director = await ctx.as('director@example.com');
    expect((await director('POST', '/programs', { ...base, code: 'NOPE' })).statusCode).toBe(403);
  });

  it('starts blank, makes the creator its director, and the screens work with no data', async () => {
    const admin = await ctx.as('admin@example.com');
    const res = await admin('POST', '/programs', { ...base, code: 'BLANK' });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    const members = (await admin('GET', `/programs/${id}/members`)).json();
    expect(members).toEqual([expect.objectContaining({ email: 'admin@example.com', role: 'program_director' })]);
    for (const path of ['/cockpit', '/lines', '/venues', '/reference', '/assumptions', '/risks', '/contingency', '/snapshots', '/imports', '/catalog']) {
      const r = await admin('GET', `/programs/${id}${path}`);
      expect(r.statusCode, `${path}: ${r.body.slice(0, 200)}`).toBe(200);
    }
  });

  it('can copy tiers, lists and assumptions from another program', async () => {
    const admin = await ctx.as('admin@example.com');
    const res = await admin('POST', '/programs', { ...base, code: 'COPY', copyFrom: { programId: ctx.programId, parts: ['bands', 'lists', 'assumptions'] } });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    const src = (await admin('GET', `/programs/${ctx.programId}`)).json();
    expect(res.json().bands).toEqual(src.bands);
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
    expect((await director('POST', url, { userId: created.json().id, role: 'area_manager' })).statusCode).toBe(201);
    expect((await director('POST', url, { userId: created.json().id, role: 'area_manager' })).statusCode).toBe(409);
    expect((await director('GET', url)).json()).toEqual(expect.arrayContaining([expect.objectContaining({ displayName: 'New Person', role: 'area_manager' })]));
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

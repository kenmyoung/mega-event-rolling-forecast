import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

describe('health', () => {
  it('reports the release number without signing in', async () => {
    const res = await ctx.app.inject({ url: '/health' });
    expect(res.json()).toEqual({ ok: true, version: expect.stringMatching(/^\d+\.\d+\.\d+$/) });
  });
});

describe('sign-in', () => {
  it('rejects anonymous requests', async () => {
    const res = await ctx.app.inject({ url: '/me' });
    expect(res.statusCode).toBe(401);
  });

  it('signs in with the developer sign-in and returns memberships', async () => {
    const req = await ctx.as('director@example.com');
    const me = (await req('GET', '/me')).json();
    expect(me.displayName).toBe('Dana Director');
    expect(me.memberships).toEqual([expect.objectContaining({ role: 'Program Director' })]);
  });

  it('ignores a tampered session cookie', async () => {
    const res = await ctx.app.inject({ url: '/me', cookies: { rf_session: 'eyJ1aWQiOiJ4In0.forged' } });
    expect(res.statusCode).toBe(401);
  });
});

describe('program access', () => {
  it('hides programs from non-members', async () => {
    const outsider = await ctx.as('admin@example.com');
    // Create a second program the director is not a member of.
    const program = (await (await ctx.as('director@example.com'))('GET', `/programs/${ctx.programId}`)).json();
    const created = await outsider('POST', '/programs', { ...program, code: 'OTHER', name: 'Other program' });
    expect(created.statusCode).toBe(201);
    const director = await ctx.as('director@example.com');
    expect((await director('GET', `/programs/${created.json().id}`)).statusCode).toBe(404);
    const list = (await director('GET', '/programs')).json();
    expect(list.map((p: any) => p.code)).toEqual(['DEMO']);
  });

  it('only lets a system admin create programs', async () => {
    const director = await ctx.as('director@example.com');
    const res = await director('POST', '/programs', {});
    expect(res.statusCode).toBe(403);
  });

  it('hides internal figures from venue roles (NFR-01)', async () => {
    const cluster = await ctx.as('cluster@example.com');
    const p = (await cluster('GET', `/programs/${ctx.programId}`)).json();
    expect(p.contingencyBudget).toBeUndefined();
    expect(p.managementReservePct).toBeUndefined();
    expect(p.bands.supplierRate).toBeUndefined();
    expect(p.bands.costCommitment).toBeUndefined();
    expect(p.canSeeCosts).toBe(false);

    const finance = await ctx.as('finance@example.com');
    const f = (await finance('GET', `/programs/${ctx.programId}`)).json();
    expect(f.contingencyBudget).toBe(500000);
    expect(f.bands.supplierRate).toBeDefined();
  });
});

describe('venues', () => {
  it('limits venue roles to their assigned venues (NFR-02)', async () => {
    const install = await ctx.as('install@example.com');
    const codes = (await install('GET', `/programs/${ctx.programId}/venues`)).json().map((v: any) => v.code);
    expect(codes).toEqual(['NAR']);
    const cluster = await ctx.as('cluster@example.com');
    expect((await cluster('GET', `/programs/${ctx.programId}/venues`)).json().map((v: any) => v.code)).toEqual(['HST', 'NAR']);
    const director = await ctx.as('director@example.com');
    expect((await director('GET', `/programs/${ctx.programId}/venues`)).json()).toHaveLength(4);
  });

  it('creates, updates with optimistic locking, and soft-deletes with a reason, all audited', async () => {
    const director = await ctx.as('director@example.com');
    const url = `/programs/${ctx.programId}/venues`;
    const created = await director('POST', url, { code: 'LKS', name: 'Lakeside Hall', cluster: 'North' });
    expect(created.statusCode).toBe(201);
    const v = created.json();

    const ok = await director('PATCH', `${url}/${v.id}`, { name: 'Lakeside Hall East', version: v.version });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().version).toBe(v.version + 1);

    const stale = await director('PATCH', `${url}/${v.id}`, { name: 'Stale edit', version: v.version });
    expect(stale.statusCode).toBe(409);

    const noReason = await director('DELETE', `${url}/${v.id}`, { version: v.version + 1 });
    expect(noReason.statusCode).toBe(400);
    const del = await director('DELETE', `${url}/${v.id}`, { reason: 'Venue dropped from scope', version: v.version + 1 });
    expect(del.statusCode).toBe(200);
    expect((await director('GET', url)).json().map((x: any) => x.code)).not.toContain('LKS');

    const trail = (await director('GET', `/programs/${ctx.programId}/audit?entity=venue&entityId=${v.id}`)).json();
    expect(trail.map((e: any) => e.action)).toEqual(['delete', 'update', 'create']);
    expect(trail[1].before.name).toBe('Lakeside Hall');
    expect(trail[1].after.name).toBe('Lakeside Hall East');
    expect(trail[0].after.reason).toBe('Venue dropped from scope');
  });

  it('allows reusing a code after the old venue is deleted, but not while it is live', async () => {
    const director = await ctx.as('director@example.com');
    const url = `/programs/${ctx.programId}/venues`;
    expect((await director('POST', url, { code: 'NAR', name: 'Duplicate' })).statusCode).toBe(409);
    expect((await director('POST', url, { code: 'LKS', name: 'Lakeside Hall (again)' })).statusCode).toBe(201);
  });

  it('refuses venue changes from roles without permission', async () => {
    const finance = await ctx.as('finance@example.com');
    expect((await finance('POST', `/programs/${ctx.programId}/venues`, { code: 'X', name: 'X' })).statusCode).toBe(403);
  });
});

describe('reference lists', () => {
  it('lists, adds and removes values', async () => {
    const director = await ctx.as('director@example.com');
    const url = `/programs/${ctx.programId}/reference`;
    const ws = (await director('GET', `${url}?list=workstream`)).json();
    expect(ws.map((r: any) => r.value)).toEqual(['Look', 'Wayfinding', 'Signage', 'Kit of Parts', 'Shared']);
    const added = (await director('POST', url, { list: 'workstream', value: 'Overlay', sortOrder: 9 })).json();
    expect((await director('POST', url, { list: 'workstream', value: 'Overlay' })).statusCode).toBe(409);
    expect((await director('DELETE', `${url}/${added.id}`, { reason: 'Added by mistake', version: added.version })).statusCode).toBe(200);
  });
});

describe('program settings', () => {
  it('updates settings with optimistic locking and records the change', async () => {
    const director = await ctx.as('director@example.com');
    const url = `/programs/${ctx.programId}`;
    const p = (await director('GET', url)).json();
    const res = await director('PATCH', url, { asOfDate: '2029-04-30', version: p.version });
    expect(res.statusCode).toBe(200);
    expect(res.json().asOfDate).toBe('2029-04-30');
    expect((await director('PATCH', url, { asOfDate: '2029-05-31', version: p.version })).statusCode).toBe(409);
    const cluster = await ctx.as('cluster@example.com');
    expect((await cluster('PATCH', url, { asOfDate: '2029-05-31', version: p.version + 1 })).statusCode).toBe(403);
  });
});

describe('audit trail', () => {
  it('cannot be changed or deleted', async () => {
    await expect(ctx.client.query('UPDATE audit_events SET action = $1', ['tampered'])).rejects.toThrow(/append-only/);
    await expect(ctx.client.query('DELETE FROM audit_events')).rejects.toThrow(/append-only/);
  });
});

describe('unexpected errors', () => {
  it('names a database that is behind the code, and shows causes only when asked', async () => {
    const { default: Fastify } = await import('fastify');
    const { registerErrorHandler } = await import('../src/http.js');
    for (const expose of [false, true]) {
      const app = Fastify();
      registerErrorHandler(app, { exposeErrors: expose });
      app.get('/missing', async () => { throw Object.assign(new Error('relation "x" does not exist'), { code: '42P01' }); });
      app.get('/boom', async () => { throw new Error('kaboom'); });
      expect((await app.inject({ url: '/missing' })).json().error).toMatch(/pnpm db:migrate/);
      expect((await app.inject({ url: '/boom' })).json().error).toBe(expose ? 'Something went wrong: kaboom' : 'Something went wrong');
      await app.close();
    }
  });
});

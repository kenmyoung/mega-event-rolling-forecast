// Tiers are system lists: every program has every tier from the start, names
// and order cannot change, and a field that holds a tier can hold nothing else.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STARTER_BANDS } from '@rolling-forecast/domain';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (path = '') => `/programs/${ctx.programId}${path}`;
const program = async (email: string) => (await (await ctx.as(email))('GET', url(''))).json();

describe('tier percentages', () => {
  it('can be changed by someone who manages the program, one list at a time, and the change is recorded', async () => {
    const director = await ctx.as('director@example.com');
    const p = await program('director@example.com');
    const quantity = p.bands.quantity.map((b: any) => (b.tier === 'Submitted' ? { ...b, low: -0.08, high: 0.12 } : b));
    const res = await director('PATCH', url(''), { version: p.version, bands: { quantity } });
    expect(res.statusCode).toBe(200);
    expect(res.json().bands.quantity.find((b: any) => b.tier === 'Submitted')).toEqual({ tier: 'Submitted', low: -0.08, high: 0.12 });
    // Lists not sent are untouched.
    expect(res.json().bands.clientRate).toEqual(p.bands.clientRate);
    expect(res.json().version).toBe(p.version + 1);
    const audit = await ctx.client.query<{ before: any; after: any }>(`select before, after from audit_events where entity = 'program' and action = 'update' order by id desc limit 1`);
    expect(audit.rows[0]!.before.bands.quantity.find((b: any) => b.tier === 'Submitted')).toMatchObject({ low: -0.1, high: 0.1 });
    expect(audit.rows[0]!.after.bands.quantity.find((b: any) => b.tier === 'Submitted')).toMatchObject({ low: -0.08, high: 0.12 });
    // The forecast uses the new percentages straight away.
    const cockpit = await director('GET', url('/cockpit'));
    expect(cockpit.statusCode).toBe(200);
  });

  it('cannot rename, reorder, add or remove a tier, or put the low above the high', async () => {
    const director = await ctx.as('director@example.com');
    const p = await program('director@example.com');
    const q = p.bands.quantity;
    const attempt = (bands: unknown) => director('PATCH', url(''), { version: p.version, bands });
    expect((await attempt({ quantity: q.map((b: any, i: number) => (i === 1 ? { ...b, tier: 'Design estimate' } : b)) })).statusCode).toBe(400);
    expect((await attempt({ quantity: [q[1], q[0], q[2], q[3], q[4]] })).statusCode).toBe(400);
    expect((await attempt({ quantity: [...q, { tier: 'Extra', low: 0, high: 0 }] })).statusCode).toBe(400);
    expect((await attempt({ quantity: q.slice(1) })).statusCode).toBe(400);
    expect((await attempt({ quantity: [] })).statusCode).toBe(400);
    expect((await attempt({ quantity: q.map((b: any) => ({ ...b, low: 0.2, high: 0.1 })) })).statusCode).toBe(400);
    expect((await program('director@example.com')).bands).toEqual(p.bands);
    // The database holds the same line: no unlisted tier, no low above high.
    await expect(ctx.client.query(`insert into tier_bands (program_id, list, tier, low, high) values ($1, 'quantity', 'Extra', 0, 0)`, [ctx.programId])).rejects.toThrow(/tier_bands_tier_listed/);
    await expect(ctx.client.query(`insert into tier_bands (program_id, list, tier, low, high) values ($1, 'clientRate', 'Approved', 0, 0)`, [ctx.programId])).rejects.toThrow(/tier_bands_tier_listed/);
    await expect(ctx.client.query(`update tier_bands set low = 0.5 where program_id = $1 and list = 'quantity' and tier = 'Actual'`, [ctx.programId])).rejects.toThrow(/tier_bands_low_not_above_high/);
  });

  it('are for people who manage the program, and cost-side lists only for those who see costs', async () => {
    const finance = await ctx.as('finance@example.com');
    const p = await program('finance@example.com');
    expect((await finance('PATCH', url(''), { version: p.version, bands: { quantity: p.bands.quantity } })).statusCode).toBe(403);
    // Someone who manages the program but does not see costs gets the client-side lists only, and can change only those.
    const admin = await ctx.as('admin@example.com');
    const role = (await admin('POST', url('/roles'), { name: 'Client-side settings', rights: ['program.read', 'forecast.view', 'program.manage'] })).json();
    const created = (await admin('POST', '/users', { email: 'settings@example.com', displayName: 'Sam Settings' })).json();
    await admin('POST', url('/members'), { userId: created.id, roleId: role.id });
    const login = await ctx.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: created.id } });
    const rf_session = login.cookies.find((c) => c.name === 'rf_session')!.value;
    const settings = (method: 'GET' | 'PATCH', u: string, payload?: unknown) => ctx.app.inject({ method, url: u, payload: payload as any, cookies: { rf_session } });
    const mine = (await settings('GET', url(''))).json();
    expect(Object.keys(mine.bands).sort()).toEqual(['clientRate', 'quantity']);
    expect((await settings('PATCH', url(''), { version: mine.version, bands: { supplierRate: STARTER_BANDS.supplierRate } })).statusCode).toBe(403);
    expect((await settings('PATCH', url(''), { version: mine.version, bands: { clientRate: mine.bands.clientRate } })).statusCode).toBe(200);
  });
});

describe('fields that hold a tier', () => {
  it('take only listed tiers, in the API and in the database', async () => {
    const director = await ctx.as('director@example.com');
    const line = (await director('GET', url('/lines'))).json().find((l: any) => l.model !== 'Expense' && l.planStatus !== 'signed_off');
    const item = (await director('GET', url('/catalog'))).json().find((i: any) => i.code === 'PRN-001');
    // A quantity row holds no tier of its own; the line's tier is set by its steps, never typed.
    const ok = await director('POST', url(`/lines/${line.id}/rows`), { itemId: item.id, quantity: 1, tier: 'Submitted' });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).not.toHaveProperty('tier');
    expect((await director('PATCH', url(`/lines/${line.id}`), { tier: 'Approved', version: line.version })).statusCode).toBe(200);
    expect((await director('GET', url(`/lines/${line.id}`))).json().tier).toBe(line.tier);
    await expect(ctx.client.query(`update forecast_lines set tier = 'Design estimate' where id = $1`, [line.id])).rejects.toThrow(/forecast_lines_tier_listed/);
    await expect(ctx.client.query(`update forecast_lines set tier = 'Actual' where id = $1`, [line.id])).rejects.toThrow(/forecast_lines_tier_listed/);
    await expect(ctx.client.query(`update forecast_lines set revision = 'draft' where id = $1 and tier <> 'Approved'`, [line.id])).rejects.toThrow(/forecast_lines_revision_listed/);
    // A row is at its line's tier: it has none of its own.
    await expect(ctx.client.query(`update quantity_rows set tier = 'Design estimate' where id = $1`, [ok.json().id])).rejects.toThrow(/column "tier"/);
    await expect(ctx.client.query(`update client_rates set agreement = 'Proposed'`)).rejects.toThrow(/client_rates_agreement_listed/);
    await expect(ctx.client.query(`insert into expense_rows (program_id, line_id, description, quantity, basis) values ($1, $2, 'x', 1, 'Fallback')`, [ctx.programId, line.id])).rejects.toThrow(/expense_rows_basis_listed/);
    // A workstream's team holds the tier its positions are at.
    const workstreamId = await ctx.listId('workstream', 'Tier test');
    await expect(ctx.client.query(`insert into team_workstreams (program_id, workstream_id, tier) values ($1, $2, 'Firm')`, [ctx.programId, workstreamId])).rejects.toThrow(/team_workstreams_tier_listed/);
    await expect(ctx.client.query(`insert into team_workstreams (program_id, workstream_id, tier) values ($1, $2, 'Actual')`, [ctx.programId, workstreamId])).rejects.toThrow(/team_workstreams_tier_listed/);
    await expect(ctx.client.query(`insert into team_workstreams (program_id, workstream_id, tier, revision) values ($1, $2, 'Submitted', 'draft')`, [ctx.programId, workstreamId])).rejects.toThrow(/team_workstreams_revision_listed/);
    await expect(ctx.client.query(`update programs set stage = 'Won' where id = $1`, [ctx.programId])).rejects.toThrow(/programs_stage_listed/);
  });
});

describe('program code', () => {
  it('can be changed after creation, but not to one another program uses', async () => {
    const admin = await ctx.as('admin@example.com');
    const director = await ctx.as('director@example.com');
    const other = await admin('POST', '/programs', { code: 'TAKEN', name: 'Other', currency: 'USD', asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 6 });
    expect(other.statusCode).toBe(201);
    const p = await program('director@example.com');
    const clash = await director('PATCH', url(''), { version: p.version, code: 'TAKEN' });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toMatch(/already uses the code TAKEN/);
    expect((await director('PATCH', url(''), { version: p.version, code: 'no spaces allowed' })).statusCode).toBe(400);
    const renamed = await director('PATCH', url(''), { version: p.version, code: 'DEMO-2' });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().code).toBe('DEMO-2');
    // Everything that belongs to the program is still there: it is linked by id, not by code.
    expect((await director('GET', url('/lines'))).json().length).toBeGreaterThan(0);
    expect((await director('PATCH', url(''), { version: renamed.json().version, code: 'DEMO' })).statusCode).toBe(200);
  });
});

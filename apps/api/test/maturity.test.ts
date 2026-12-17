// Line maturity: a line's own steps along the tiers (Allowance, Estimate,
// Submitted, Approved), a Fixed line's amount, and revisions that keep the
// approved figure in the forecast until the client approves the change.
// Lines on a venue plan move with the plan: see venue-plan.test.ts.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents } from '../src/db/schema.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

type Send = Awaited<ReturnType<typeof ctx.as>>;
const director = () => ctx.as('director@example.com');
const venue = async (code: string) => (await (await director())('GET', url('/venues'))).json().find((v: any) => v.code === code);
const detail = async (send: Send, id: string) => (await send('GET', url(`/lines/${id}`))).json();
const step = async (send: Send, id: string, name: string) => send('POST', url(`/lines/${id}/steps/${name}`), { version: (await detail(send, id)).version });
const steps = (line: any) => line.steps.map((s: any) => s.step);
const cockpit = async (send: Send) => (await send('GET', url('/cockpit'))).json();

describe('a Fixed line', () => {
  let id: string;

  it('has an amount, takes no quantity rows, and counts its revenue assumption until it is submitted', async () => {
    const send = await director();
    const all = await venue('ALL');
    const body = { ...(await ctx.lineBody({ venueId: all.id, workstream: 'Look', category: 'Production', model: 'Fixed' })), revenueAssumptionKey: 'R-RVP-SIGN', marginAssumptionKey: 'M-PRINT' };
    const created = await send('POST', url('/lines'), body);
    expect(created.statusCode, created.body).toBe(201);
    id = created.json().id;
    let line = await detail(send, id);
    expect(line).toMatchObject({ model: 'Fixed', tier: 'Allowance', revision: null, onPlan: false, amount: null, revenueBasis: 'Assumption', readyProblem: 'Enter the amount first.' });
    expect(line.revenueEac).toBe(line.assumedRevenue);
    expect(line.assumedRevenue).toBeGreaterThan(0);
    expect(steps(line)).toEqual([]);
    // Quantity rows are rate rows, so a Fixed line has none.
    const row = await send('POST', url(`/lines/${id}/rows`), { ...(await ctx.pick('PRN-001')), quantity: 5 });
    expect(row.statusCode).toBe(400);
    expect(row.json().error).toBe('A fixed line has an amount, not quantity rows. Enter the amount on the line.');
    // Only a Fixed line has an amount, in the API and in the database.
    const rate = (await send('GET', url('/lines'))).json().find((l: any) => l.code === 'L-004');
    expect((await send('PATCH', url(`/lines/${rate.id}`), { amount: 100, version: rate.version })).statusCode).toBe(400);
    await expect(ctx.client.query(`update forecast_lines set amount = 100 where id = $1`, [rate.id])).rejects.toThrow(/forecast_lines_amount_fixed/);

    // The amount is what will be submitted; until then the allowance is the forecast.
    const patched = await send('PATCH', url(`/lines/${id}`), { amount: 40000, version: line.version });
    expect(patched.statusCode, patched.body).toBe(200);
    line = await detail(send, id);
    expect(line).toMatchObject({ amount: 40000, tier: 'Allowance', revenueBasis: 'Assumption', revenueEac: line.assumedRevenue, readyProblem: null });
    // A Fixed line may go from Allowance straight to Submitted.
    expect(steps(line)).toEqual(['ready', 'submit']);
  });

  it('is marked ready by people who change lines, and submitted and approved with the venue plan rights', async () => {
    const send = await director();
    // The Executive viewer has none of the rights; a role with only lines.manage marks ready but does not submit.
    const exec = await ctx.as('exec@example.com');
    expect((await step(exec, id, 'ready')).statusCode).toBe(403);
    const admin = await ctx.as('admin@example.com');
    const role = (await admin('POST', url('/roles'), { name: 'Line keeper', rights: ['program.read', 'forecast.view', 'costs.view', 'lines.manage'] })).json();
    const person = (await admin('POST', '/users', { email: 'keeper@example.com', displayName: 'Kit Keeper' })).json();
    await admin('POST', url('/members'), { userId: person.id, roleId: role.id });
    const login = await ctx.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: person.id } });
    const rf_session = login.cookies.find((c) => c.name === 'rf_session')!.value;
    const keeper: Send = (method, u, payload) => ctx.app.inject({ method, url: u, payload: payload as any, cookies: { rf_session } });
    expect(steps(await detail(keeper, id))).toEqual(['ready']);
    expect((await step(keeper, id, 'submit')).statusCode).toBe(403);
    expect((await step(send, id, 'nonsense')).statusCode).toBe(404);
    expect((await send('POST', url(`/lines/${id}/steps/ready`), { version: 0 })).statusCode).toBe(409);

    const ready = await step(keeper, id, 'ready');
    expect(ready.json()).toMatchObject({ tier: 'Estimate', revision: null });
    // At Estimate the amount is the forecast, with the Estimate range.
    let line = await detail(send, id);
    expect(line).toMatchObject({ revenueBasis: 'Amount', revenueEac: 40000, revenueLow: 40000 * 0.85, revenueHigh: 40000 * 1.15 });
    expect(steps(line)).toEqual(['unready', 'submit']);
    // Its cost still comes from the margin assumption.
    expect(line.costEac).toBeCloseTo(40000 * (1 - line.assumedMargin), 6);
    // The commercial model is set once the line has left Allowance.
    const model = await send('PATCH', url(`/lines/${id}`), { model: 'Rate card', version: line.version });
    expect(model.statusCode).toBe(409);
    expect(model.json().error).toMatch(/is at Estimate, so its commercial model is set/);
    expect((await step(keeper, id, 'unready')).json().tier).toBe('Allowance');
    expect((await step(send, id, 'approve')).json().error).toBe('Submit the line to the client first.');

    expect((await step(send, id, 'submit')).json()).toMatchObject({ tier: 'Submitted', revision: null });
    line = await detail(send, id);
    expect(line).toMatchObject({ revenueEac: 40000, revenueLow: 36000, revenueHigh: 44000, tierAt: expect.any(String) });
    expect(steps(line)).toEqual(['approve']);
    expect((await step(send, id, 'approve')).json()).toMatchObject({ tier: 'Approved', revision: null });
    line = await detail(send, id);
    expect(line).toMatchObject({ revenueEac: 40000, revenueLow: 38000, revenueHigh: 42000 });
    expect(steps(line)).toEqual(['revise']);
    const events = await ctx.db.select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.entity, 'forecast_line')));
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(['line_ready', 'line_unready', 'line_submit', 'line_approve']));
  });

  it('keeps its approved amount until the client approves a revision', async () => {
    const send = await director();
    let line = await detail(send, id);
    // Approved: the amount holds, and the line stays where it is.
    const locked = await send('PATCH', url(`/lines/${id}`), { amount: 46000, version: line.version });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error).toBe('This line is approved by the client. Start a revision to change it.');
    expect((await send('PATCH', url(`/lines/${id}`), { note: 'Signed 12 March', version: line.version })).statusCode).toBe(200);
    line = await detail(send, id);
    expect((await send('DELETE', url(`/lines/${id}`), { reason: 'Mistake', version: line.version })).json().error).toBe(`${line.code} is approved by the client, so it stays.`);
    expect((await send('PATCH', url(`/lines/${id}`), { venueId: (await venue('RVP')).id, version: line.version })).statusCode).toBe(409);

    expect((await step(send, id, 'revise')).json()).toMatchObject({ tier: 'Approved', revision: 'draft' });
    line = await detail(send, id);
    expect(line).toMatchObject({ amount: 40000, approvedAmount: 40000 });
    expect((await send('PATCH', url(`/lines/${id}`), { amount: 46000, version: line.version })).statusCode).toBe(200);
    line = await detail(send, id);
    expect(line).toMatchObject({ amount: 46000, approvedAmount: 40000, revenueEac: 40000, tier: 'Approved', revision: 'draft' });
    expect(steps(line)).toEqual(['submit']);
    expect((await cockpit(send)).attention.revisionsOpen).toBe(1);
    expect((await step(send, id, 'submit')).json()).toMatchObject({ tier: 'Approved', revision: 'submitted' });
    expect((await detail(send, id)).revenueEac).toBe(40000);
    expect((await step(send, id, 'approve')).json()).toMatchObject({ tier: 'Approved', revision: null });
    line = await detail(send, id);
    expect(line).toMatchObject({ amount: 46000, approvedAmount: null, revenueEac: 46000 });
    expect((await cockpit(send)).attention.revisionsOpen).toBe(0);
  });

  it('shows what the client has been invoiced as Actual, and the rest at its tier', async () => {
    const send = await director();
    const finance = await ctx.as('finance@example.com');
    const before = (await cockpit(send)).revenueLadder;
    const invoice = await finance('POST', url('/commitments'), { reference: 'INV-1', lineId: id, amount: 10000 });
    expect(invoice.statusCode).toBe(201);
    const after = (await cockpit(send)).revenueLadder;
    expect(after.actual - before.actual).toBeCloseTo(10000, 6);
    expect(before.approved - after.approved).toBeCloseTo(10000, 6);
    // Invoices do not change what the line is worth, and the invoiced part has no range.
    expect(await detail(send, id)).toMatchObject({ revenueEac: 46000, clientInvoiced: 10000, revenueLow: 10000 + 36000 * 0.95, revenueHigh: 10000 + 36000 * 1.05 });
  });
});

describe('a rate-card line with no venue plan', () => {
  let id: string;
  let rowId: string;
  let rowRevenue: number;

  it('counts its revenue assumption until its estimate is marked ready', async () => {
    const send = await director();
    const all = await venue('ALL');
    const created = await send('POST', url('/lines'), { ...(await ctx.lineBody({ venueId: all.id, workstream: 'Look', category: 'Production' })), revenueAssumptionKey: 'R-RVP-SIGN', marginAssumptionKey: 'M-PRINT' });
    id = created.json().id;
    let line = await detail(send, id);
    expect(line).toMatchObject({ tier: 'Allowance', onPlan: false, readyProblem: 'Add at least one quantity row first.' });
    const row = await send('POST', url(`/lines/${id}/rows`), { ...(await ctx.pick('PRN-001')), quantity: 10 });
    expect(row.statusCode).toBe(201);
    rowId = row.json().id;
    line = await detail(send, id);
    rowRevenue = line.rows[0].revenue;
    expect(rowRevenue).toBeGreaterThan(0);
    // The row is shown and priced, but the forecast is still the allowance.
    expect(line).toMatchObject({ revenueBasis: 'Assumption', revenueEac: line.assumedRevenue, uncountedRevenue: rowRevenue, readyProblem: null });
    expect(steps(line)).toEqual(['ready']);
    expect((await cockpit(send)).attention.estimatesNotReady).toBe(1);
    expect((await step(send, id, 'submit')).json().error).toBe('Mark the estimate ready first.');
    // While at Allowance the model can change, but not to Fixed while there are quantity rows.
    expect((await send('PATCH', url(`/lines/${id}`), { model: 'Fixed', version: line.version })).json().error).toBe('Remove the quantity rows before making this a fixed line.');

    expect((await step(send, id, 'ready')).json().tier).toBe('Estimate');
    line = await detail(send, id);
    expect(line).toMatchObject({ revenueBasis: 'Rate card', revenueEac: rowRevenue, uncountedRevenue: 0 });
    expect((await cockpit(send)).attention.estimatesNotReady).toBe(0);
    // Ready can be taken back until the line is submitted.
    expect((await step(send, id, 'unready')).json().tier).toBe('Allowance');
    expect((await detail(send, id)).revenueEac).toBe(line.assumedRevenue);
    await step(send, id, 'ready');
  });

  it('is submitted and approved on the line, and then holds its quantities', async () => {
    const send = await director();
    // The program-wide venue has no plan to send.
    const all = await venue('ALL');
    const plan = (await send('GET', url(`/venues/${all.id}/plan`))).json();
    expect(plan.hasPlan).toBe(false);
    const refused = await send('POST', url(`/venues/${all.id}/plan/submit`), { version: plan.venue.version });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/no plan to send/);

    expect((await step(send, id, 'submit')).json().tier).toBe('Submitted');
    expect((await step(send, id, 'unready')).json().error).toBe('The line has gone to the client, so it cannot go back to Allowance.');
    expect((await step(send, id, 'approve')).json().tier).toBe('Approved');
    const line = await detail(send, id);
    const row = line.rows[0];
    for (const res of [
      await send('PATCH', url(`/lines/${id}/rows/${row.id}`), { quantity: 20, version: row.version }),
      await send('POST', url(`/lines/${id}/rows`), { ...(await ctx.pick('PRN-002')), quantity: 1 }),
      await send('DELETE', url(`/lines/${id}/rows/${row.id}`), { reason: 'Not needed', version: row.version }),
    ]) {
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('This line is approved by the client. Start a revision to change it.');
    }
  });

  it('keeps the approved quantities in the forecast while a revision is open', async () => {
    const send = await director();
    expect((await step(send, id, 'revise')).json()).toMatchObject({ tier: 'Approved', revision: 'draft' });
    let line = await detail(send, id);
    expect(line.rows).toHaveLength(1);
    expect(line).toMatchObject({ revenueEac: rowRevenue, revisionRows: { approved: 1, removed: 0 } });
    const row = line.rows[0];
    expect(row).toMatchObject({ id: rowId, approvedRevenue: rowRevenue });
    // Change the row and add another: the forecast still shows what the client approved.
    expect((await send('PATCH', url(`/lines/${id}/rows/${row.id}`), { quantity: 20, version: row.version })).statusCode).toBe(200);
    const added = await send('POST', url(`/lines/${id}/rows`), { ...(await ctx.pick('PRN-001')), quantity: 5 });
    expect(added.statusCode).toBe(201);
    line = await detail(send, id);
    expect(line.revenueEac).toBeCloseTo(rowRevenue, 6);
    expect(line.uncountedRevenue).toBeCloseTo(rowRevenue * 2.5, 6);
    expect(line.rows.find((r: any) => r.id === added.json().id).approvedRevenue).toBeNull();
    expect((await cockpit(send)).attention).toMatchObject({ revisionsOpen: 1, estimatesNotReady: 0 });
    // Removing an approved row is part of the revision too.
    const first = line.rows.find((r: any) => r.id === rowId);
    expect((await send('DELETE', url(`/lines/${id}/rows/${rowId}`), { reason: 'Client dropped it', version: first.version })).statusCode).toBe(200);
    line = await detail(send, id);
    expect(line).toMatchObject({ revisionRows: { approved: 1, removed: 1 } });
    expect(line.revenueEac).toBeCloseTo(rowRevenue, 6);

    expect((await step(send, id, 'submit')).json()).toMatchObject({ tier: 'Approved', revision: 'submitted' });
    expect((await detail(send, id)).revenueEac).toBeCloseTo(rowRevenue, 6);
    expect((await step(send, id, 'approve')).json()).toMatchObject({ tier: 'Approved', revision: null });
    line = await detail(send, id);
    expect(line.revenueEac).toBeCloseTo(rowRevenue / 2, 6);
    expect(line).toMatchObject({ uncountedRevenue: 0, revenueBasis: 'Rate card' });
    expect(line).not.toHaveProperty('revisionRows');
    const held = await ctx.client.query<{ live: number; gone: number }>(`select count(*) filter (where deleted_at is null)::int as live, count(*) filter (where deleted_at is not null)::int as gone from quantity_rows where held and line_id = $1`, [id]);
    expect(held.rows[0]).toEqual({ live: 0, gone: 1 });
    const events = await ctx.db.select().from(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.entity, 'forecast_line')));
    expect(events.find((e) => e.action === 'line_revise')!.after).toMatchObject({ revision: 'draft', approvedRowsKept: 1 });
  });
});

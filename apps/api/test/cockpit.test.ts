import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('cockpit', () => {
  it('is for roles that see costs', async () => {
    for (const email of ['cluster@example.com', 'install@example.com', 'exec@example.com']) {
      expect((await (await ctx.as(email))('GET', url('/cockpit'))).statusCode, email).toBe(403);
    }
  });

  it('adds up: firmness, venues and workstreams all reconcile to revenue EAC', async () => {
    const director = await ctx.as('director@example.com');
    const c = (await director('GET', url('/cockpit'))).json();
    expect(c.set).toBe('active');
    const rev = c.kpis.revenueEac;
    expect(rev).toBeGreaterThan(0);
    expect(sum(Object.values(c.firmness) as number[])).toBeCloseTo(rev, 6);
    expect(sum(c.venues.map((v: any) => v.revenueEac))).toBeCloseTo(rev, 6);
    expect(sum(c.workstreams.map((w: any) => w.costEac))).toBeCloseTo(c.kpis.costEac, 6);
    for (const v of c.venues) expect(sum(Object.values(v.firmness) as number[])).toBeCloseTo(v.revenueEac, 6);
    expect(c.atCompletion.downside.grossProfit).toBeLessThanOrEqual(c.atCompletion.expected.grossProfit);
    expect(c.phasing.months).toHaveLength(c.phasing.revenue.length);
    expect(c.attention).toHaveProperty('itemsOnFallback');
    // The firmness bars are the engine's five-tier ladder.
    expect(c.firmness).toEqual({ actual: c.revenueLadder.actual, approved: c.revenueLadder.approved, submitted: c.revenueLadder.submitted, estimate: c.revenueLadder.estimate, allowance: c.revenueLadder.allowance });
    expect(c.attention).toMatchObject({ estimatesNotReady: 0, revisionsOpen: 0 });
    // The count is the items the forecast uses, and the link carries their codes.
    expect(c.attention.fallbackItems).toHaveLength(c.attention.itemsOnFallback);
    expect(c.attention.phasingPeriod.start).toBe(c.phasing.months[0]);
    expect(c.attention.phasingPeriod.end).toBe(c.phasing.months[c.phasing.months.length - 1]);
  });

  it('shows proposals in preview', async () => {
    const finance = await ctx.as('finance@example.com');
    await finance('POST', url('/assumptions/proposals'), { items: [{ key: 'M-PRINT', value: 0.3 }] });
    const active = (await finance('GET', url('/cockpit'))).json();
    const preview = (await finance('GET', url('/cockpit?set=preview'))).json();
    expect(preview.set).toBe('preview');
    expect(active.proposals.assumptions).toBe(1);
    expect(preview.kpis).not.toEqual(active.kpis);
  });

  it('counts all revenue as an allowance while the program is a pursuit', async () => {
    const director = await ctx.as('director@example.com');
    const before = (await director('GET', url('/cockpit'))).json();
    expect(before.stage).toBe('Contracted');
    expect(Object.keys(before.firmness)).toEqual(['actual', 'approved', 'submitted', 'estimate', 'allowance']);
    expect(before.firmness.estimate).toBeGreaterThan(0);

    const program = (await director('GET', url(''))).json();
    const patched = await director('PATCH', url(''), { version: program.version, stage: 'Pursuit' });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().stage).toBe('Pursuit');

    const pursuit = (await director('GET', url('/cockpit'))).json();
    expect(pursuit.stage).toBe('Pursuit');
    expect(pursuit.kpis).toEqual(before.kpis);
    expect(pursuit.firmness).toEqual({ actual: 0, approved: 0, submitted: 0, estimate: 0, allowance: expect.closeTo(sum(Object.values(before.firmness) as number[]), 6) });
    for (const v of pursuit.venues) expect(v.firmness.allowance).toBeCloseTo(v.revenueEac, 6);
    for (const w of pursuit.workstreams) expect(w.firmness.actual + w.firmness.approved + w.firmness.submitted + w.firmness.estimate).toBe(0);

    expect((await director('PATCH', url(''), { version: patched.json().version, stage: 'Won' })).statusCode).toBe(400);
    await director('PATCH', url(''), { version: patched.json().version, stage: 'Awarded' });
    expect((await director('GET', url('/cockpit'))).json().firmness).toEqual(before.firmness);
  });

  it('tells the web app what the user may do', async () => {
    const cluster = await ctx.as('cluster@example.com');
    const [p] = (await cluster('GET', '/programs')).json();
    expect(p.access).toEqual({ roles: [{ id: await ctx.roleId('Venue Owner'), name: 'Venue Owner' }], capabilities: ['program.read', 'forecast.view', 'quantities.edit', 'plan.submit', 'plan.approve'], venueScoped: true });
  });
});

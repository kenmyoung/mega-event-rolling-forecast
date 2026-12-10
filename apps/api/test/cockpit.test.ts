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

  it('tells the web app what the user may do', async () => {
    const cluster = await ctx.as('cluster@example.com');
    const [p] = (await cluster('GET', '/programs')).json();
    expect(p.access).toEqual({ roles: ['venue_cluster_manager'], capabilities: ['program.read', 'quantities.edit'], venueScoped: true });
  });
});

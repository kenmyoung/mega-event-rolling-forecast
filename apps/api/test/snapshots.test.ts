import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { snapshots } from '../src/db/schema.js';
import { closedMonth, takeMonthEndSnapshots } from '../src/forecast/snapshots.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

describe('snapshots', () => {
  let first: any;

  it('are taken by director or finance and seen by cost roles only', async () => {
    const finance = await ctx.as('finance@example.com');
    const res = await finance('POST', url('/snapshots'), { label: 'Before re-plan' });
    expect(res.statusCode).toBe(201);
    first = res.json();
    expect(first).toMatchObject({ label: 'Before re-plan', kind: 'manual', takenByName: expect.any(String) });
    const cockpit = (await finance('GET', url('/cockpit'))).json();
    expect(first.grossProfit).toBeCloseTo(cockpit.kpis.grossProfit, 2);

    const production = await ctx.as('production@example.com');
    expect((await production('POST', url('/snapshots'), { label: 'x' })).statusCode).toBe(403);
    expect((await production('GET', url('/snapshots'))).json()).toHaveLength(1);
    const install = await ctx.as('install@example.com');
    expect((await install('GET', url('/snapshots'))).statusCode).toBe(403);
  });

  it('cannot be changed or deleted', async () => {
    await expect(ctx.db.update(snapshots).set({ label: 'edited' }).where(eq(snapshots.id, first.id))).rejects.toThrow();
    await expect(ctx.db.delete(snapshots).where(eq(snapshots.id, first.id))).rejects.toThrow();
    const [row] = await ctx.db.select().from(snapshots).where(eq(snapshots.id, first.id));
    expect(row!.label).toBe('Before re-plan');
    // Full input and result are kept, including priced rows for a later price / volume split.
    expect((row!.result as any).rows.length).toBeGreaterThan(0);
    expect((row!.input as any).laborRows.length).toBeGreaterThan(0);
  });

  it('bridge from a snapshot to live reconciles to the live GP EAC', async () => {
    const director = await ctx.as('director@example.com');
    const lines = (await director('GET', url('/lines'))).json();
    const l2 = lines.find((l: any) => l.code === 'L-002');
    const row = (await director('GET', url(`/lines/${l2.id}`))).json().rows.find((r: any) => r.discipline === 'labor');
    expect((await director('PATCH', url(`/lines/${l2.id}/rows/${row.id}`), { crew: row.crew + 3, version: row.version })).statusCode).toBe(200);

    const live = (await director('GET', url('/cockpit'))).json();
    const cmp = (await director('GET', url(`/snapshots/compare?from=${first.id}&to=live&level=line`))).json();
    expect(cmp.bridge.priorGrossProfit).toBeCloseTo(first.grossProfit, 2);
    const stepSum = Object.values(cmp.bridge.steps as Record<string, { gp: number }>).reduce((s, x) => s + x.gp, 0);
    expect(cmp.bridge.priorGrossProfit + stepSum).toBeCloseTo(live.kpis.grossProfit, 6);
    expect(cmp.bridge.currentGrossProfit).toBeCloseTo(live.kpis.grossProfit, 6);
    expect(cmp.rows[0]).toMatchObject({ key: 'L-002', status: 'both' });
    expect(cmp.rows[0].delta.revenue).toBeGreaterThan(0);

    // The cockpit shows the same bridge since the latest snapshot.
    expect(live.bridge.since.id).toBe(first.id);
    expect(live.bridge.currentGrossProfit).toBeCloseTo(live.kpis.grossProfit, 6);

    expect((await director('GET', url(`/snapshots/compare?from=${first.id}&to=${first.id}`))).statusCode).toBe(400);
    expect((await director('GET', url('/snapshots/compare?from=00000000-0000-0000-0000-000000000000'))).statusCode).toBe(404);
  });

  it('month-end snapshots are taken once per closed month', async () => {
    expect(closedMonth(new Date('2027-01-03T10:00:00Z'))).toBe('2026-12');
    // The program was created this month, so this month-end has nothing to close yet.
    expect(await takeMonthEndSnapshots(ctx.db, new Date())).toEqual([]);
    const later = new Date(Date.now() + 40 * 86_400_000);
    expect(await takeMonthEndSnapshots(ctx.db, later)).toEqual([ctx.programId]);
    expect(await takeMonthEndSnapshots(ctx.db, later)).toEqual([]);
    const [{ n }] = (await ctx.db.select({ n: sql<number>`count(*)::int` }).from(snapshots).where(eq(snapshots.kind, 'month_end'))) as [{ n: number }];
    expect(n).toBe(1);
  });
});

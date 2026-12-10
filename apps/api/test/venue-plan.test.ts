import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditEvents } from '../src/db/schema.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

/** Fields that must never reach this screen, for any role (NFR-01). */
const INTERNAL = /cost|margin|gp|grossProfit|supplier|etc|committed|check|assumption/i;

async function venueId(code: string) {
  const director = await ctx.as('director@example.com');
  return (await director('GET', url('/venues'))).json().find((v: any) => v.code === code).id as string;
}

describe('venue plan', () => {
  it('shows a venue’s rows at client rates with its phase windows', async () => {
    const install = await ctx.as('install@example.com');
    const nar = await venueId('NAR');
    const res = await install('GET', url(`/venues/${nar}/plan`));
    expect(res.statusCode).toBe(200);
    const plan = res.json();
    expect(plan.venue).toMatchObject({ code: 'NAR', planStatus: 'draft', planVersion: 1 });
    expect(plan.tiers).toEqual({ submitted: 'Design estimate', signedOff: 'Approved' });
    expect(plan.windows.map((w: any) => w.label)).toEqual(['Exclusive use', 'Install', 'Competition', 'Transition', 'Derig']);
    expect(plan.lines.map((l: any) => l.code)).toEqual(['L-001', 'L-002']);
    expect(plan.rows).toHaveLength(6);
    expect(plan.canEdit).toBe(true);
    for (const r of plan.rows) for (const k of Object.keys(r)) expect(k, k).not.toMatch(INTERNAL);
    // The finance view of this screen is client-side too.
    const finance = await ctx.as('finance@example.com');
    for (const r of (await finance('GET', url(`/venues/${nar}/plan`))).json().rows) for (const k of Object.keys(r)) expect(k, k).not.toMatch(INTERNAL);
  });

  it('hides other venues from venue roles', async () => {
    const install = await ctx.as('install@example.com');
    expect((await install('GET', url(`/venues/${await venueId('HST')}/plan`))).statusCode).toBe(404);
    expect((await install('POST', url(`/venues/${await venueId('HST')}/plan/submit`), { version: 1 })).statusCode).toBe(404);
  });

  it('moves rows up a tier on submit and sign-off, then freezes them', async () => {
    const install = await ctx.as('install@example.com');
    const nar = await venueId('NAR');
    const plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    expect(plan.rows.filter((r: any) => r.tier === 'Allowance')).toHaveLength(1);

    // Out of order and stale versions are refused.
    expect((await install('POST', url(`/venues/${nar}/plan/sign-off`), { version: plan.venue.version })).statusCode).toBe(409);
    expect((await install('POST', url(`/venues/${nar}/plan/submit`), { version: plan.venue.version - 1 })).statusCode).toBe(409);

    const submitted = await install('POST', url(`/venues/${nar}/plan/submit`), { version: plan.venue.version });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json()).toMatchObject({ planStatus: 'submitted', rowsMoved: 1, tier: 'Design estimate' });
    let after = (await install('GET', url(`/venues/${nar}/plan`))).json();
    expect(new Set(after.rows.map((r: any) => r.tier))).toEqual(new Set(['Design estimate']));
    expect(after.venue.planStatusByName).toBeTruthy();

    const signed = await install('POST', url(`/venues/${nar}/plan/sign-off`), { version: after.venue.version });
    expect(signed.json()).toMatchObject({ planStatus: 'signed_off', rowsMoved: 6, tier: 'Approved' });
    after = (await install('GET', url(`/venues/${nar}/plan`))).json();
    expect(after.canEdit).toBe(false);
    expect((await install('GET', url(`/lines/${after.rows[0].lineId}`))).json().planStatus).toBe('signed_off');
    const row = after.rows[0];
    const edit = await install('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { note: 'late change', version: row.version });
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error).toMatch(/signed off/);
    expect((await install('POST', url(`/lines/${row.lineId}/rows`), { discipline: 'print', code: 'PRN-001', quantity: 1, tier: 'Allowance' })).statusCode).toBe(409);

    // Reopening starts a new plan version; tiers are kept and edits work again.
    const reopened = await install('POST', url(`/venues/${nar}/plan/reopen`), { version: after.venue.version });
    expect(reopened.json()).toMatchObject({ planStatus: 'draft', planVersion: 2, rowsMoved: 0 });
    expect((await install('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { note: 'late change', version: row.version })).statusCode).toBe(200);

    const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, nar));
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(['plan_submit', 'plan_sign_off', 'plan_reopen']));
  });

  it('refuses status changes to roles without quantities.edit', async () => {
    const steering = await ctx.as('steering@example.com');
    expect((await steering('GET', url(`/venues/${await venueId('RVP')}/plan`))).json().canChangeStatus).toBe(false);
    expect((await steering('POST', url(`/venues/${await venueId('RVP')}/plan/submit`), { version: 1 })).statusCode).toBe(403);
  });
});

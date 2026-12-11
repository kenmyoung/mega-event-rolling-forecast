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
    expect(plan.windows.map((w: any) => w.label)).toEqual(['Exclusive use', 'Install', 'Event', 'Rehearsals', 'Transition', 'Derig']);
    expect(plan.venue).toMatchObject({ city: 'Northport', contactName: 'Sam Rivera', ownerName: expect.any(String), installManagerName: expect.any(String) });
    expect(plan.canEditDetails).toBe(false);
    expect(plan.lines.map((l: any) => l.code)).toEqual(['L-001', 'L-002']);
    expect(plan.rows).toHaveLength(6);
    expect(plan.canEdit).toBe(true);
    for (const r of plan.rows) for (const k of Object.keys(r)) expect(k, k).not.toMatch(INTERNAL);
    // The finance view of this screen is client-side too.
    const finance = await ctx.as('finance@example.com');
    for (const r of (await finance('GET', url(`/venues/${nar}/plan`))).json().rows) for (const k of Object.keys(r)) expect(k, k).not.toMatch(INTERNAL);
  });

  it('lets the Venue Owner keep the venue’s details, and nobody else below venue managers', async () => {
    const nar = await venueId('NAR');
    const owner = await ctx.as('cluster@example.com');
    const plan = (await owner('GET', url(`/venues/${nar}/plan`))).json();
    expect(plan.canEditDetails).toBe(true);
    const body = { addressLine1: '2 Sample Street', city: 'Southport', contactName: 'Alex Kim', contactPhone: '+1 555 0199', contactEmail: 'alex@example.com', cluster: 'North', installManagerId: plan.venue.installManagerId, version: plan.venue.version };
    for (const who of ['install@example.com', 'production@example.com']) {
      expect((await (await ctx.as(who))('PUT', url(`/venues/${nar}/details`), body)).statusCode, who).toBe(403);
    }
    expect((await owner('PUT', url(`/venues/${nar}/details`), { ...body, contactEmail: 'not an email' })).statusCode).toBe(400);
    const saved = await owner('PUT', url(`/venues/${nar}/details`), body);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ addressLine1: '2 Sample Street', city: 'Southport', contactEmail: 'alex@example.com' });
    expect((await owner('PUT', url(`/venues/${nar}/details`), body)).statusCode).toBe(409);
    const director = await ctx.as('director@example.com');
    expect((await director('PUT', url(`/venues/${nar}/details`), { ...body, version: saved.json().version })).statusCode).toBe(200);
  });

  it('saves windows in the order given, allowing overlaps but not duplicate labels or reversed dates', async () => {
    const nar = await venueId('NAR');
    const owner = await ctx.as('cluster@example.com');
    const { venue } = (await owner('GET', url(`/venues/${nar}/plan`))).json();
    const windows = [
      { label: 'Install', start: '2030-05-04', end: '2030-06-09' },
      { id: venue.windows[0].id, label: 'Site access', start: '2030-05-01', end: '2030-05-05' },
      { label: 'Derig', start: '2030-07-01', end: '2030-07-01' },
    ];
    expect((await owner('PUT', url(`/venues/${nar}/windows`), { windows: [...windows, { label: 'install', start: '2030-08-01', end: '2030-08-02' }], version: venue.version })).statusCode).toBe(400);
    expect((await owner('PUT', url(`/venues/${nar}/windows`), { windows: [{ label: 'Backwards', start: '2030-05-04', end: '2030-05-01' }], version: venue.version })).statusCode).toBe(400);
    const res = await owner('PUT', url(`/venues/${nar}/windows`), { windows, version: venue.version });
    expect(res.statusCode).toBe(200);
    const saved = res.json().windows;
    expect(saved.map((w: any) => w.label)).toEqual(['Install', 'Site access', 'Derig']);
    expect(saved[1].id).toBe(venue.windows[0].id);
    expect(saved.every((w: any) => typeof w.id === 'string' && w.id)).toBe(true);
    const plan = (await owner('GET', url(`/venues/${nar}/plan`))).json();
    expect(plan.windows.map((w: any) => [w.label, w.days])).toEqual([['Install', 37], ['Site access', 5], ['Derig', 1]]);
    expect((await (await ctx.as('install@example.com'))('PUT', url(`/venues/${nar}/windows`), { windows, version: plan.venue.version })).statusCode).toBe(403);
  });

  it('only names program members on a venue', async () => {
    const director = await ctx.as('director@example.com');
    const v = (await director('GET', url('/venues'))).json().find((x: any) => x.code === 'HST');
    const res = await director('PATCH', url(`/venues/${v.id}`), { ownerId: '00000000-0000-4000-8000-000000000000', version: v.version });
    expect(res.statusCode).toBe(400);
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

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
    expect(plan.tiers).toEqual({ submitted: 'Submitted', signedOff: 'Approved' });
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
    const body = { addressLine1: '2 Sample Street', city: 'Southport', contactName: 'Alex Kim', contactPhone: '+1 555 0199', contactEmail: 'alex@example.com', clusterId: plan.venue.clusterId, installManagerId: plan.venue.installManagerId, version: plan.venue.version };
    for (const who of ['install@example.com', 'production@example.com']) {
      expect((await (await ctx.as(who))('PUT', url(`/venues/${nar}/details`), body)).statusCode, who).toBe(403);
    }
    expect((await owner('PUT', url(`/venues/${nar}/details`), { ...body, contactEmail: 'not an email' })).statusCode).toBe(400);
    const saved = await owner('PUT', url(`/venues/${nar}/details`), body);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ addressLine1: '2 Sample Street', city: 'Southport', contactEmail: 'alex@example.com', cluster: 'North' });
    expect((await owner('PUT', url(`/venues/${nar}/details`), body)).statusCode).toBe(409);
    const director = await ctx.as('director@example.com');
    expect((await director('PUT', url(`/venues/${nar}/details`), { ...body, version: saved.json().version })).statusCode).toBe(200);
  });

  it('saves windows in the order given, allowing overlaps but not duplicate names or reversed dates', async () => {
    const nar = await venueId('NAR');
    const owner = await ctx.as('cluster@example.com');
    const { venue } = (await owner('GET', url(`/venues/${nar}/plan`))).json();
    const [access, install, , , , derig] = venue.windows;
    const windows = [
      install,
      { ...access, label: 'Site access', end: '2030-05-05' },
      { ...derig, end: '2030-07-01' },
      { label: 'Handover', phaseId: null, start: '2030-07-02', end: '2030-07-02' },
    ];
    expect((await owner('PUT', url(`/venues/${nar}/windows`), { windows: [...windows, { label: ' install ', start: '2030-08-01', end: '2030-08-02' }], version: venue.version })).statusCode).toBe(400);
    expect((await owner('PUT', url(`/venues/${nar}/windows`), { windows: [{ label: 'Backwards', start: '2030-05-04', end: '2030-05-01' }], version: venue.version })).statusCode).toBe(400);
    expect((await owner('PUT', url(`/venues/${nar}/windows`), { windows: [{ label: 'No such day', start: '2030-02-30', end: '2030-03-01' }], version: venue.version })).statusCode).toBe(400);
    const res = await owner('PUT', url(`/venues/${nar}/windows`), { windows, version: venue.version });
    expect(res.statusCode).toBe(200);
    const saved = res.json().windows;
    expect(saved.map((w: any) => [w.label, w.phase])).toEqual([['Install', 'Install'], ['Site access', ''], ['Derig', 'Derig'], ['Handover', '']]);
    expect(saved.slice(0, 3).map((w: any) => w.id)).toEqual([install.id, access.id, derig.id]);
    const plan = (await owner('GET', url(`/venues/${nar}/plan`))).json();
    expect(plan.windows.map((w: any) => [w.label, w.days])).toEqual([['Install', 37], ['Site access', 5], ['Derig', 1], ['Handover', 1]]);
    expect((await (await ctx.as('install@example.com'))('PUT', url(`/venues/${nar}/windows`), { windows: plan.venue.windows, version: plan.venue.version })).statusCode).toBe(403);
    // Each window added, changed or removed has its own audit entry.
    const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entity, 'venue_window'));
    const count = (action: string) => events.filter((e) => e.action === action).length;
    expect([count('create'), count('update'), count('delete')]).toEqual([1, 3, 3]);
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
    expect(submitted.json()).toMatchObject({ planStatus: 'submitted', rowsMoved: 6, tier: 'Submitted' });
    let after = (await install('GET', url(`/venues/${nar}/plan`))).json();
    expect(new Set(after.rows.map((r: any) => r.tier))).toEqual(new Set(['Submitted']));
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
    expect((await install('POST', url(`/lines/${row.lineId}/rows`), { ...(await ctx.pick('PRN-001')), quantity: 1, tier: 'Allowance' })).statusCode).toBe(409);

    // Reopening starts a new plan version; tiers are kept and edits work again.
    const reopened = await install('POST', url(`/venues/${nar}/plan/reopen`), { version: after.venue.version });
    expect(reopened.json()).toMatchObject({ planStatus: 'draft', planVersion: 2, rowsMoved: 0 });
    expect((await install('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { note: 'late change', version: row.version })).statusCode).toBe(200);

    const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, nar));
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(['plan_submit', 'plan_sign_off', 'plan_reopen']));
  });

  it('plans labor and rental rows by day, and keeps signed-off totals while the days move', async () => {
    const install = await ctx.as('install@example.com');
    const nar = await venueId('NAR');
    let plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.shape === 'labor' && r.phase === 'Install');
    const equipment = plan.rows.find((r: any) => r.shape === 'rental');
    // A row priced per unit is one quantity, so it has no days to plan.
    const plain = plan.rows.find((r: any) => r.shape === 'quantity');
    expect(plain.byDay).toBeUndefined();
    expect((await install('PUT', url(`/venues/${nar}/plan/rows/${plain.id}/days`), { daily: { '2030-05-04': 1 }, version: plain.version })).json().error).toBe('Only labor and rental rows are planned by day.');
    // Until days are entered, the old front-loaded spread shows, marked as assumed.
    expect(labor.spreadAssumed).toBe(true);
    const install0 = plan.windows.find((w: any) => w.label === 'Install').start;
    expect(Object.keys(labor.byDay)[0]).toBe(install0);
    expect(Object.values(labor.byDay).reduce((s: number, v: any) => s + v, 0)).toBeCloseTo(labor.crew * labor.days, 6);
    expect(equipment.spreadAssumed).toBe(true);

    const days = { '2030-05-04': 4, '2030-05-05': 6, '2030-05-06': 0, '2030-05-09': 2 };
    const put = (r: any, daily: Record<string, number>) => install('PUT', url(`/venues/${nar}/plan/rows/${r.id}/days`), { daily, version: r.version });
    expect((await install('PUT', url(`/venues/${nar}/plan/rows/${labor.id}/days`), { daily: { 'not a date': 3 }, version: labor.version })).statusCode).toBe(400);
    const saved = await put(labor, days);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ total: 12, days: 3, daily: { '2030-05-04': 4, '2030-05-05': 6, '2030-05-09': 2 } });
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    const row = plan.rows.find((r: any) => r.id === labor.id);
    expect(row.spreadAssumed).toBe(false);
    expect(row.billableQuantity).toBeCloseTo(12, 6);
    // Its count and days now come from the venue plan only.
    expect((await install('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { crew: 9, version: row.version })).statusCode).toBe(400);
    expect((await install('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { note: 'by day', version: row.version })).statusCode).toBe(200);

    // After client sign-off the days can move, but the total cannot change.
    let v = plan.venue.version;
    v = (await install('POST', url(`/venues/${nar}/plan/submit`), { version: v })).json().version;
    v = (await install('POST', url(`/venues/${nar}/plan/sign-off`), { version: v })).json().version;
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    const signed = plan.rows.find((r: any) => r.id === labor.id);
    const moved = await put(signed, { '2030-05-04': 6, '2030-05-07': 6 });
    expect(moved.statusCode).toBe(200);
    const changed = await put(moved.json(), { '2030-05-04': 6, '2030-05-07': 8 });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toMatch(/signed off 7,440.00 for this row; these days charge 8,680.00/);
    // A rental is charged with its minimum hire, so squeezing it into fewer days than that changes the charge.
    const eq = plan.rows.find((r: any) => r.id === equipment.id);
    expect((await put(eq, { '2030-05-20': 6 })).statusCode).toBe(409);
    expect((await put(eq, { '2030-05-20': 2, '2030-05-22': 2, '2030-05-25': 2 })).statusCode).toBe(200);
    await install('POST', url(`/venues/${nar}/plan/reopen`), { version: v });
  });

  it('refuses status changes to roles without quantities.edit', async () => {
    const steering = await ctx.as('steering@example.com');
    expect((await steering('GET', url(`/venues/${await venueId('RVP')}/plan`))).json().canChangeStatus).toBe(false);
    expect((await steering('POST', url(`/venues/${await venueId('RVP')}/plan/submit`), { version: 1 })).statusCode).toBe(403);
  });
});

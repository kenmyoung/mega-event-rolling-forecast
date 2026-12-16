// Day-type labor rates through the API: the program calendar, day prices on
// client and supplier rates, the Shift on labor rows, and sign-off on charge.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

async function venueId(code: string) {
  const director = await ctx.as('director@example.com');
  return (await director('GET', url('/venues'))).json().find((v: any) => v.code === code).id as string;
}

// 2030-05-04 is a Saturday, 05-05 a Sunday, 05-06 a Monday (a holiday below), 05-07 a Tuesday.
const calendar = {
  dayTypes: [
    { code: 'hol', name: 'Public holiday', weekdays: [], holidays: true },
    { code: 'sun', name: 'Sunday', weekdays: [0], holidays: false, supplierUpliftId: 'A-001' },
  ],
  holidays: [{ date: '2030-05-06', name: 'Spring holiday' }],
  overnight: {},
};

describe('day-type rates', () => {
  it('keeps the calendar for rate managers only, and checks uplift assumptions exist', async () => {
    const director = await ctx.as('director@example.com');
    const install = await ctx.as('install@example.com');
    const empty = (await install('GET', url('/day-rates'))).json();
    expect(empty).toMatchObject({ dayRates: { dayTypes: [], holidays: [] }, canEdit: false });
    expect((await install('PUT', url('/day-rates'), { dayRates: calendar, version: empty.version })).statusCode).toBe(403);

    const bad = await director('PUT', url('/day-rates'), { dayRates: calendar, version: empty.version });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/A-001/);
    expect((await director('PUT', url('/day-rates'), { dayRates: { ...calendar, dayTypes: [{ code: 'overnight', name: 'x', weekdays: [1] }] }, version: empty.version })).statusCode).toBe(400);
    expect((await director('PUT', url('/day-rates'), { dayRates: { ...calendar, dayTypes: [{ code: 'x', name: 'Nothing', weekdays: [] }] }, version: empty.version })).statusCode).toBe(400);

    expect((await director('POST', url('/assumptions'), { value: 0.5, purpose: 'Labor uplift', description: 'Supplier Sunday uplift' })).json()).toMatchObject({ key: 'A-001' });
    // An uplift takes an assumption whose purpose is Labor uplift, and no other.
    const margin = (await director('POST', url('/assumptions'), { value: 0.3, purpose: 'Margin', description: 'Not an uplift' })).json().key;
    const wrong = await director('PUT', url('/day-rates'), { dayRates: { ...calendar, overnight: { clientUpliftId: margin } }, version: empty.version });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toMatch(/purpose is Margin/);
    const saved = await director('PUT', url('/day-rates'), { dayRates: calendar, version: empty.version });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().dayRates.dayTypes.map((d: any) => d.code)).toEqual(['hol', 'sun']);
  });

  it('prices labor by day type and shift, and locks the signed-off charge in money', async () => {
    const director = await ctx.as('director@example.com');
    const install = await ctx.as('install@example.com');
    const nar = await venueId('NAR');
    let plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.discipline === 'labor' && r.phase === 'Install');
    const catalog = (await director('GET', url('/catalog'))).json();
    const item = catalog.find((i: any) => i.code === labor.code);
    const base = item.clientRate;
    expect(base).toBeGreaterThan(0);

    // The client card gives a Sunday/holiday price and an overnight price.
    const proposal = await director('POST', url('/client-rates/proposals'), { note: 'day prices', items: [{ itemId: item.id, rate: base, dayPrices: { sun: base * 1.5, hol: base * 1.5, overnight: base * 1.4 } }] });
    expect(proposal.statusCode).toBe(201);
    expect((await director('POST', url('/client-rates/adopt'), { note: 'adopt', itemIds: [item.id] })).statusCode).toBe(200);
    const after = (await director('GET', url('/catalog'))).json().find((i: any) => i.id === item.id);
    expect(after.clientDay).toMatchObject({ sun: base * 1.5, hol: base * 1.5, overnight: base * 1.4 });
    expect(after.active.dayPrices).toMatchObject({ sun: base * 1.5 });
    // Marking the rate submitted or agreed keeps its day prices.
    expect((await director('POST', url('/client-rates/agreement'), { note: 'sent', agreement: 'Submitted', itemIds: [item.id] })).statusCode).toBe(200);
    const submitted = (await director('GET', url('/catalog'))).json().find((i: any) => i.id === item.id);
    expect(submitted.active).toMatchObject({ agreement: 'Submitted', dayPrices: { sun: base * 1.5, hol: base * 1.5, overnight: base * 1.4 } });
    expect(submitted.clientDay).toMatchObject({ sun: base * 1.5, overnight: base * 1.4 });
    // A later proposal that leaves day prices out keeps them.
    await director('POST', url('/client-rates/proposals'), { note: 'base only', items: [{ itemId: item.id, rate: base }] });
    const history = (await director('GET', url(`/catalog/${item.id}/client-rates`))).json();
    expect(history[0]).toMatchObject({ lifecycle: 'Proposed', dayPrices: { sun: base * 1.5 } });

    // Saturday 2, Sunday 2, holiday Monday 2, Tuesday 2: crew-days priced by their day.
    const put = (r: any, daily: Record<string, number>) => install('PUT', url(`/venues/${nar}/plan/rows/${r.id}/days`), { daily, version: r.version });
    const saved = await put(labor, { '2030-05-04': 2, '2030-05-05': 2, '2030-05-06': 2, '2030-05-07': 2 });
    expect(saved.statusCode).toBe(200);
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    let row = plan.rows.find((r: any) => r.id === labor.id);
    expect(row.revenue).toBeCloseTo(2 * base * (1 + 1.5 + 1.5 + 1), 4);
    expect(row.dayMix.map((m: any) => m.dayType)).toEqual(['', 'sun', 'hol']);
    for (const m of row.dayMix) for (const k of Object.keys(m)) expect(k).not.toMatch(/cost/i);

    // The same row as an overnight shift: the higher of the day and overnight prices.
    const line = (await director('GET', url(`/lines/${row.lineId}`))).json();
    const lineRow = line.rows.find((r: any) => r.id === row.id);
    const night = await director('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { shift: 'Overnight', version: lineRow.version });
    expect(night.statusCode).toBe(200);
    expect(night.json().shift).toBe('Overnight');
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    row = plan.rows.find((r: any) => r.id === labor.id);
    expect(row.revenue).toBeCloseTo(2 * base * (1.4 + 1.5 + 1.5 + 1.4), 4);

    // After sign-off, moving a Tuesday to the Sunday changes the charge and is refused;
    // moving it to another weekday keeps the charge and is allowed.
    let v = plan.venue.version;
    v = (await install('POST', url(`/venues/${nar}/plan/submit`), { version: v })).json().version;
    v = (await install('POST', url(`/venues/${nar}/plan/sign-off`), { version: v })).json().version;
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    row = plan.rows.find((r: any) => r.id === labor.id);
    const toSunday = await put(row, { '2030-05-04': 2, '2030-05-05': 4, '2030-05-06': 2 });
    expect(toSunday.statusCode).toBe(409);
    expect(toSunday.json().error).toMatch(/signed off .* for this row; these days charge/);
    const toWednesday = await put(row, { '2030-05-04': 2, '2030-05-05': 2, '2030-05-06': 2, '2030-05-08': 2 });
    expect(toWednesday.statusCode).toBe(200);
    await install('POST', url(`/venues/${nar}/plan/reopen`), { version: v });
  });

  it('keeps day prices on supplier rates and costs each day type', async () => {
    const director = await ctx.as('director@example.com');
    const rates = (await director('GET', url('/supplier-rates'))).json();
    const nar = await venueId('NAR');
    const plan = (await director('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.discipline === 'labor' && r.phase === 'Install');
    const supplierRate = rates.find((r: any) => r.itemCode === labor.code && r.status !== 'Expired');
    expect(supplierRate).toBeDefined();
    const res = await director('PATCH', url(`/supplier-rates/${supplierRate.id}`), { dayPrices: { hol: supplierRate.rate * 2 }, version: supplierRate.version });
    expect(res.statusCode).toBe(200);
    expect((await director('GET', url('/supplier-rates'))).json().find((r: any) => r.id === supplierRate.id).dayPrices).toEqual({ hol: supplierRate.rate * 2 });
    // Saturday and Wednesday at the quote, Sunday with the program's 50% supplier uplift, the holiday at its own price.
    const line = (await director('GET', url(`/lines/${labor.lineId}`))).json();
    const row = line.rows.find((r: any) => r.id === labor.id);
    expect(row.cost).toBeCloseTo(2 * supplierRate.rate * (1 + 1.5 + 2 + 1), 4);
  });

  it('retires the per-row uplift when day types are set up', async () => {
    const director = await ctx.as('director@example.com');
    const nar = await venueId('NAR');
    const plan = (await director('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.discipline === 'labor' && r.phase !== 'Install');
    const line = (await director('GET', url(`/lines/${labor.lineId}`))).json();
    const lineRow = line.rows.find((r: any) => r.id === labor.id);
    expect((await director('PATCH', url(`/lines/${labor.lineId}/rows/${labor.id}`), { uplift: 0.2, version: lineRow.version })).statusCode).toBe(200);
    const current = (await director('GET', url('/day-rates'))).json();
    expect((await director('PUT', url('/day-rates'), { dayRates: current.dayRates, version: current.version })).statusCode).toBe(200);
    const cleared = (await director('GET', url(`/lines/${labor.lineId}`))).json().rows.find((r: any) => r.id === labor.id);
    expect(cleared.uplift).toBe(0);
    expect(cleared.note).toMatch(/Uplift 20% retired/);
  });
});

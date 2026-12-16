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
    { name: 'Sunday', weekdays: [0], holidays: false, supplierUpliftId: 'A-001' },
    { name: 'Public holiday', weekdays: [], holidays: true },
  ],
  holidays: [{ date: '2030-05-06', name: 'Spring holiday' }],
};

/** The stored settings, ready to send back with changes. */
async function settings() {
  const director = await ctx.as('director@example.com');
  const got = (await director('GET', url('/day-rates'))).json();
  const id = (list: any[], name: string) => list.find((x: any) => x.name === name)?.id as string;
  return { ...got, dayType: (name: string) => id(got.dayRates.dayTypes, name), shift: (name: string) => id(got.dayRates.shifts, name) };
}
const save = async (dayRates: unknown, version: number) => (await ctx.as('director@example.com'))('PUT', url('/day-rates'), { dayRates, version });

describe('day-type rates', () => {
  it('starts every program with its shifts, keeps the calendar for rate managers only, and checks uplift assumptions', async () => {
    const director = await ctx.as('director@example.com');
    const install = await ctx.as('install@example.com');
    const empty = (await install('GET', url('/day-rates'))).json();
    expect(empty).toMatchObject({ dayRates: { dayTypes: [], holidays: [] }, canEdit: false });
    expect(empty.dayRates.shifts.map((x: any) => [x.name, x.standard])).toEqual([['Day', true], ['Overnight', false]]);
    const shifts = empty.dayRates.shifts;
    const set = { ...calendar, shifts };
    expect((await install('PUT', url('/day-rates'), { dayRates: set, version: empty.version })).statusCode).toBe(403);

    const bad = await save(set, empty.version);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/A-001/);
    const refused = async (dayTypes: unknown[], why: RegExp) => {
      const res = await save({ dayTypes, holidays: [], shifts }, empty.version);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatch(why);
    };
    await refused([{ name: 'Nothing', weekdays: [] }], /covers no days/);
    // No order to manage: a weekday belongs to one day type and one day type covers holidays.
    await refused([{ name: 'Weekend', weekdays: [0, 6] }, { name: 'Sunday', weekdays: [0] }], /Sunday is covered by both Weekend and Sunday/);
    await refused([{ name: 'Holiday', holidays: true }, { name: 'Bank holiday', holidays: true }], /Holidays are covered by both/);
    await refused([{ name: 'Sunday', weekdays: [0] }, { name: ' sunday ', weekdays: [6] }], /Two day types are named/);

    expect((await director('POST', url('/assumptions'), { value: 0.5, purpose: 'Labor uplift', description: 'Supplier Sunday uplift' })).json()).toMatchObject({ key: 'A-001' });
    // An uplift takes an assumption whose purpose is Labor uplift, and no other.
    const margin = (await director('POST', url('/assumptions'), { value: 0.3, purpose: 'Margin', description: 'Not an uplift' })).json().key;
    const wrong = await save({ ...calendar, shifts: shifts.map((x: any) => (x.standard ? x : { ...x, clientUpliftId: margin })) }, empty.version);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toMatch(/purpose is Margin/);
    // The standard shift prices at the rate itself: no uplift, no retiring, no removing.
    expect((await save({ ...calendar, shifts: shifts.map((x: any) => (x.standard ? { ...x, clientUpliftId: 'A-001' } : x)) }, empty.version)).json().error).toMatch(/standard one/);
    expect((await save({ ...calendar, shifts: shifts.filter((x: any) => !x.standard) }, empty.version)).json().error).toMatch(/cannot be removed/);

    const saved = await save(set, empty.version);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().dayRates.dayTypes.map((d: any) => [d.name, d.supplierUpliftId ?? null, d.retired, d.prices])).toEqual([['Sunday', 'A-001', false, 0], ['Public holiday', null, false, 0]]);
    expect(saved.json().dayRates.holidays).toEqual([{ date: '2030-05-06', name: 'Spring holiday' }]);
    // The uplift is a link, so the assumption shows as used and cannot be retired.
    const uplift = (await director('GET', url('/assumptions'))).json().find((a: any) => a.key === 'A-001');
    expect(uplift.uses.uplift).toBe(1);
    // A save by someone who read an older version is refused.
    expect((await save(set, empty.version)).statusCode).toBe(409);
  });

  it('prices labor by day type and shift, and locks the signed-off charge in money', async () => {
    const director = await ctx.as('director@example.com');
    const install = await ctx.as('install@example.com');
    const nar = await venueId('NAR');
    const now = await settings();
    const [sun, hol, night] = [now.dayType('Sunday'), now.dayType('Public holiday'), now.shift('Overnight')];
    let plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.shape === 'labor' && r.phase === 'Install');
    const catalog = (await director('GET', url('/catalog'))).json();
    const item = catalog.find((i: any) => i.code === labor.code);
    const base = item.clientRate;
    expect(base).toBeGreaterThan(0);

    // Only labor items take a price by day type or shift.
    const prices = { [sun]: base * 1.5, [hol]: base * 1.5, [night]: base * 1.4 };
    if (item.pricing !== 'Labor') {
      const early = await director('POST', url('/client-rates/proposals'), { note: 'day prices', items: [{ itemId: item.id, rate: base, dayPrices: prices }] });
      expect(early.statusCode).toBe(400);
      expect(early.json().error).toMatch(/only labor items/);
      expect((await director('PATCH', url(`/catalog/${item.id}`), { pricing: 'Labor', version: item.version })).statusCode).toBe(200);
    }
    // A price is filed under a day type or shift of the program, never the standard shift.
    const stray = await director('POST', url('/client-rates/proposals'), { note: 'x', items: [{ itemId: item.id, rate: base, dayPrices: { [now.shift('Day')]: base } }] });
    expect(stray.json().error).toMatch(/standard one/);
    const unknown = await director('POST', url('/client-rates/proposals'), { note: 'x', items: [{ itemId: item.id, rate: base, dayPrices: { [item.id]: base } }] });
    expect(unknown.json().error).toMatch(/not set up/);

    // The client card gives a Sunday/holiday price and an overnight price.
    const proposal = await director('POST', url('/client-rates/proposals'), { note: 'day prices', items: [{ itemId: item.id, rate: base, dayPrices: prices }] });
    expect(proposal.statusCode).toBe(201);
    expect((await director('POST', url('/client-rates/adopt'), { note: 'adopt', itemIds: [item.id] })).statusCode).toBe(200);
    const after = (await director('GET', url('/catalog'))).json().find((i: any) => i.id === item.id);
    expect(after.clientDay).toMatchObject(prices);
    expect(after.active.dayPrices).toEqual(prices);
    // Marking the rate submitted or agreed keeps its day prices.
    expect((await director('POST', url('/client-rates/agreement'), { note: 'sent', agreement: 'Submitted', itemIds: [item.id] })).statusCode).toBe(200);
    const submitted = (await director('GET', url('/catalog'))).json().find((i: any) => i.id === item.id);
    expect(submitted.active).toMatchObject({ agreement: 'Submitted', dayPrices: prices });
    expect(submitted.clientDay).toMatchObject(prices);
    // A later proposal that leaves day prices out keeps them.
    await director('POST', url('/client-rates/proposals'), { note: 'base only', items: [{ itemId: item.id, rate: base }] });
    const history = (await director('GET', url(`/catalog/${item.id}/client-rates`))).json();
    expect(history[0]).toMatchObject({ lifecycle: 'Proposed', dayPrices: { [sun]: base * 1.5 } });
    // Each rate that holds a price is counted against the day type.
    expect((await settings()).dayRates.dayTypes.find((d: any) => d.id === sun).prices).toBeGreaterThanOrEqual(3);

    // Saturday 2, Sunday 2, holiday Monday 2, Tuesday 2: crew-days priced by their day.
    const put = (r: any, daily: Record<string, number>) => install('PUT', url(`/venues/${nar}/plan/rows/${r.id}/days`), { daily, version: r.version });
    const saved = await put(labor, { '2030-05-04': 2, '2030-05-05': 2, '2030-05-06': 2, '2030-05-07': 2 });
    expect(saved.statusCode).toBe(200);
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    let row = plan.rows.find((r: any) => r.id === labor.id);
    expect(row.revenue).toBeCloseTo(2 * base * (1 + 1.5 + 1.5 + 1), 4);
    expect(row.dayMix.map((m: any) => m.dayType)).toEqual(['', sun, hol]);
    for (const m of row.dayMix) for (const k of Object.keys(m)) expect(k).not.toMatch(/cost/i);

    // The same row on the overnight shift: the higher of the day and overnight prices.
    const line = (await director('GET', url(`/lines/${row.lineId}`))).json();
    const lineRow = line.rows.find((r: any) => r.id === row.id);
    expect(lineRow.shiftId).toBe(now.shift('Day'));
    expect((await director('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { shiftId: item.id, version: lineRow.version })).statusCode).toBe(400);
    const onNight = await director('PATCH', url(`/lines/${row.lineId}/rows/${row.id}`), { shiftId: night, version: lineRow.version });
    expect(onNight.statusCode).toBe(200);
    expect(onNight.json().shiftId).toBe(night);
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

    // The signed-off charge holds against the calendar too: a change that would reprice the row waits for the plan to be reopened.
    const cur = await settings();
    const withSaturday = { ...cur.dayRates, dayTypes: [...cur.dayRates.dayTypes, { name: 'Saturday', weekdays: [6], holidays: false }] };
    const preview = await director('POST', url('/day-rates/preview'), { dayRates: withSaturday });
    expect(preview.json().signedOff).toBeGreaterThanOrEqual(1);
    expect(preview.json().rows).toBeGreaterThanOrEqual(preview.json().signedOff);
    const blocked = await save(withSaturday, cur.version);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toMatch(/reprice \d+ labor rows? on venue plans the client has signed off/);
    // A rename reprices nothing and goes through.
    const renamed = { ...cur.dayRates, dayTypes: cur.dayRates.dayTypes.map((d: any) => (d.id === hol ? { ...d, name: 'Holiday' } : d)) };
    expect((await director('POST', url('/day-rates/preview'), { dayRates: renamed })).json()).toEqual({ rows: 0, signedOff: 0 });
    expect((await save(renamed, cur.version)).statusCode).toBe(200);
    await install('POST', url(`/venues/${nar}/plan/reopen`), { version: v });
  });

  it('keeps day prices on supplier rates and costs each day type', async () => {
    const director = await ctx.as('director@example.com');
    const now = await settings();
    const hol = now.dayType('Holiday');
    const rates = (await director('GET', url('/supplier-rates'))).json();
    const nar = await venueId('NAR');
    const plan = (await director('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.shape === 'labor' && r.phase === 'Install');
    const supplierRate = rates.find((r: any) => r.itemCode === labor.code && r.status !== 'Expired');
    expect(supplierRate).toBeDefined();
    const res = await director('PATCH', url(`/supplier-rates/${supplierRate.id}`), { dayPrices: { [hol]: supplierRate.rate * 2 }, version: supplierRate.version });
    expect(res.statusCode).toBe(200);
    expect((await director('GET', url('/supplier-rates'))).json().find((r: any) => r.id === supplierRate.id).dayPrices).toEqual({ [hol]: supplierRate.rate * 2 });
    // Saturday and Wednesday at the quote, Sunday with the program's 50% supplier uplift, the holiday at its own price.
    const line = (await director('GET', url(`/lines/${labor.lineId}`))).json();
    const row = line.rows.find((r: any) => r.id === labor.id);
    expect(row.cost).toBeCloseTo(2 * supplierRate.rate * (1 + 1.5 + 2 + 1), 4);
  });

  it('retires the per-row uplift when day types are set up', async () => {
    const director = await ctx.as('director@example.com');
    const nar = await venueId('NAR');
    const plan = (await director('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.shape === 'labor' && r.phase !== 'Install');
    const line = (await director('GET', url(`/lines/${labor.lineId}`))).json();
    const lineRow = line.rows.find((r: any) => r.id === labor.id);
    // The per-row uplift is no longer entered: a row from before can still hold one.
    expect((await director('PATCH', url(`/lines/${labor.lineId}/rows/${labor.id}`), { uplift: 0.2, version: lineRow.version })).statusCode).toBe(400);
    await ctx.client.query(`update quantity_rows set uplift = 0.2 where id = $1`, [labor.id]);
    expect((await director('GET', url(`/lines/${labor.lineId}`))).json().rows.find((r: any) => r.id === labor.id).uplift).toBe(0.2);
    const current = (await director('GET', url('/day-rates'))).json();
    expect((await director('PUT', url('/day-rates'), { dayRates: current.dayRates, version: current.version })).statusCode).toBe(200);
    const cleared = (await director('GET', url(`/lines/${labor.lineId}`))).json().rows.find((r: any) => r.id === labor.id);
    expect(cleared.uplift).toBe(0);
    expect(cleared.note).toMatch(/Uplift 20% retired/);
  });

  it('retires a day type that rates hold prices for, and removes one that none do', async () => {
    const director = await ctx.as('director@example.com');
    const nar = await venueId('NAR');
    let cur = await settings();
    const sun = cur.dayType('Sunday');
    const without = { ...cur.dayRates, dayTypes: cur.dayRates.dayTypes.filter((d: any) => d.id !== sun) };
    const blocked = await save(without, cur.version);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toMatch(/Sunday cannot be removed: \d+ rates hold a price for it\. Retire it instead/);

    const row = async () => (await director('GET', url(`/venues/${nar}/plan`))).json().rows.find((r: any) => r.shape === 'labor' && r.phase === 'Install');
    const before = (await row()).revenue;
    const retired = { ...cur.dayRates, dayTypes: cur.dayRates.dayTypes.map((d: any) => (d.id === sun ? { ...d, retired: true } : d)) };
    const effect = (await director('POST', url('/day-rates/preview'), { dayRates: retired })).json();
    expect(effect.rows).toBeGreaterThanOrEqual(1);
    expect(effect.signedOff).toBe(0);
    expect((await save(retired, cur.version)).statusCode).toBe(200);
    // Its days go back to the base price, and a retired day type frees its weekday for another.
    expect((await row()).revenue).toBeLessThan(before);
    cur = await settings();
    expect(cur.dayRates.dayTypes.find((d: any) => d.id === sun)).toMatchObject({ retired: true });
    const item = (await director('GET', url('/catalog'))).json().find((i: any) => i.active?.dayPrices?.[sun] !== undefined);
    expect(item).toBeDefined();
    // Its prices are kept, and a new price for it is refused while it is retired.
    const quote = (await director('GET', url('/supplier-rates'))).json().find((r: any) => r.itemId === item.id && r.status !== 'Expired');
    const late = await director('PATCH', url(`/supplier-rates/${quote.id}`), { dayPrices: { ...quote.dayPrices, [sun]: 1 }, version: quote.version });
    expect(late.statusCode).toBe(400);
    expect(late.json().error).toMatch(/Sunday is retired/);

    // Restoring it brings its prices back into the forecast.
    const restored = { ...cur.dayRates, dayTypes: cur.dayRates.dayTypes.map((d: any) => (d.id === sun ? { ...d, retired: false } : d)) };
    expect((await save(restored, cur.version)).statusCode).toBe(200);
    expect((await row()).revenue).toBeCloseTo(before, 4);

    // A day type no rate has a price for is simply removed, and each change has its own audit entry.
    cur = await settings();
    const added = await save({ ...cur.dayRates, dayTypes: [...cur.dayRates.dayTypes, { name: 'Friday', weekdays: [5], holidays: false }] }, cur.version);
    expect(added.statusCode).toBe(200);
    cur = await settings();
    const friday = cur.dayType('Friday');
    expect((await save({ ...cur.dayRates, dayTypes: cur.dayRates.dayTypes.filter((d: any) => d.id !== friday) }, cur.version)).statusCode).toBe(200);
    expect((await settings()).dayType('Friday')).toBeUndefined();
    const trail = await ctx.client.query(`select entity, action from audit_events where entity_id = '${friday}' order by id`);
    expect((trail as any).rows.map((r: any) => `${r.entity} ${r.action}`)).toEqual(['day_type create', 'day_type delete']);
  });

  it('lets a program add a shift, price it, and retire it once rows are on it', async () => {
    const director = await ctx.as('director@example.com');
    const nar = await venueId('NAR');
    let cur = await settings();
    expect((await save({ ...cur.dayRates, shifts: [...cur.dayRates.shifts, { name: 'overnight' }] }, cur.version)).json().error).toMatch(/Two shifts are named/);
    expect((await save({ ...cur.dayRates, shifts: [...cur.dayRates.shifts, { name: 'Evening' }] }, cur.version)).statusCode).toBe(200);
    cur = await settings();
    const evening = cur.shift('Evening');
    expect(cur.dayRates.shifts.find((x: any) => x.id === evening)).toMatchObject({ standard: false, retired: false, prices: 0, rows: 0 });

    // A labor row on a weekday: the Evening price where the card has one.
    const plan = (await director('GET', url(`/venues/${nar}/plan`))).json();
    const labor = plan.rows.find((r: any) => r.shape === 'labor' && r.phase === 'Install');
    const item = (await director('GET', url('/catalog'))).json().find((i: any) => i.code === labor.code);
    const base = item.clientRate;
    const line = (await director('GET', url(`/lines/${labor.lineId}`))).json();
    const lineRow = line.rows.find((r: any) => r.id === labor.id);
    const moved = await director('PATCH', url(`/lines/${labor.lineId}/rows/${labor.id}`), { shiftId: evening, version: lineRow.version });
    expect(moved.statusCode).toBe(200);
    const revenue = async () => (await director('GET', url(`/lines/${labor.lineId}`))).json().rows.find((r: any) => r.id === labor.id).revenue;
    // No Evening price yet: every day at its own price, as on the standard shift.
    const plain = await revenue();
    await director('POST', url('/client-rates/proposals'), { note: 'evening', items: [{ itemId: item.id, rate: base, dayPrices: { ...item.active.dayPrices, [evening]: base * 3 } }] });
    expect((await director('POST', url('/client-rates/adopt'), { note: 'adopt', itemIds: [item.id] })).statusCode).toBe(200);
    // Evening at three times the base beats every day's own price: 8 crew-days.
    expect(await revenue()).toBeCloseTo(8 * base * 3, 4);
    expect(await revenue()).toBeGreaterThan(plain);

    // In use, it cannot be removed; it can be retired, and the row keeps it and its price.
    cur = await settings();
    expect(cur.dayRates.shifts.find((x: any) => x.id === evening)).toMatchObject({ rows: 1 });
    const gone = await save({ ...cur.dayRates, shifts: cur.dayRates.shifts.filter((x: any) => x.id !== evening) }, cur.version);
    expect(gone.statusCode).toBe(409);
    expect(gone.json().error).toMatch(/Evening shift cannot be removed: 1 labor row is on it/);
    expect((await save({ ...cur.dayRates, shifts: cur.dayRates.shifts.map((x: any) => (x.id === evening ? { ...x, retired: true } : x)) }, cur.version)).statusCode).toBe(200);
    expect(await revenue()).toBeCloseTo(8 * base * 3, 4);
    // A retired shift is not offered: another row cannot be put on it.
    const other = (await director('GET', url(`/venues/${nar}/plan`))).json().rows.find((r: any) => r.shape === 'labor' && r.id !== labor.id);
    const otherRow = (await director('GET', url(`/lines/${other.lineId}`))).json().rows.find((r: any) => r.id === other.id);
    const late = await director('PATCH', url(`/lines/${other.lineId}/rows/${other.id}`), { shiftId: evening, version: otherRow.version });
    expect(late.statusCode).toBe(400);
    expect(late.json().error).toMatch(/Evening shift is retired/);
  });

  it('copies day types, holidays and shifts into a new program, with uplifts when assumptions come too', async () => {
    const admin = await ctx.as('admin@example.com');
    const body = { code: 'COPY-DAYS', name: 'Copy of days', currency: 'USD', asOfDate: '2030-01-01', phasingStart: '2030-01', phasingMonths: 12 };
    const made = await admin('POST', '/programs', { ...body, copyFrom: { programId: ctx.programId, parts: ['assumptions', 'dayTypes'] } });
    expect(made.statusCode).toBe(201);
    const copy = (await admin('GET', `/programs/${made.json().id}/day-rates`)).json().dayRates;
    expect(copy.dayTypes.map((d: any) => [d.name, d.weekdays, d.holidays, d.supplierUpliftId ?? null])).toEqual([['Sunday', [0], false, 'A-001'], ['Holiday', [], true, null]]);
    expect(copy.holidays).toEqual([{ date: '2030-05-06', name: 'Spring holiday' }]);
    // Retired shifts are left behind; the standard shift stays the standard one.
    expect(copy.shifts.map((x: any) => [x.name, x.standard])).toEqual([['Day', true], ['Overnight', false]]);

    const bare = await admin('POST', '/programs', { ...body, code: 'COPY-DAYS-2', copyFrom: { programId: ctx.programId, parts: ['dayTypes'] } });
    const plain = (await admin('GET', `/programs/${bare.json().id}/day-rates`)).json().dayRates;
    expect(plain.dayTypes.map((d: any) => d.supplierUpliftId ?? null)).toEqual([null, null]);
  });
});

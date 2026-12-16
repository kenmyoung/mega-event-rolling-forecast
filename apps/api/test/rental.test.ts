// Rental items through the API: the pricing model on items, hire periods and
// charges on client rates and supplier quotes, and rental rows in the forecast.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

const lift = async () => {
  const director = await ctx.as('director@example.com');
  return (await director('GET', url('/catalog'))).json().find((i: any) => i.code === 'EQP-LIFT');
};

describe('pricing models', () => {
  it('shows each item its pricing model, and lets rate managers change it', async () => {
    const director = await ctx.as('director@example.com');
    const install = await ctx.as('install@example.com');
    const catalog = (await director('GET', url('/catalog'))).json();
    expect(catalog.find((i: any) => i.code === 'EQP-LIFT').pricing).toBe('Rental');
    expect(catalog.find((i: any) => i.code === 'LAB-INST').pricing).toBe('Labor');
    expect((await install('GET', url('/catalog'))).json().find((i: any) => i.code === 'EQP-LIFT').pricing).toBe('Rental');

    const created = await director('POST', url('/catalog'), { code: 'VEH-TEST', description: 'Test sedan', unitId: await ctx.listId('unit', 'vehicle') });
    expect(created.statusCode).toBe(201);
    let item = (await director('GET', url('/catalog'))).json().find((i: any) => i.code === 'VEH-TEST');
    expect(item.pricing).toBe('Unit');
    expect((await director('PATCH', url(`/catalog/${item.id}`), { pricing: 'Rental', version: item.version })).statusCode).toBe(200);
    item = (await director('GET', url('/catalog'))).json().find((i: any) => i.code === 'VEH-TEST');
    expect(item.pricing).toBe('Rental');
    expect((await director('PATCH', url(`/catalog/${item.id}`), { pricing: 'Volume', version: item.version })).statusCode).toBe(400);
  });
});

describe('rental rates', () => {
  it('prices a rental row at the cheapest mix of periods, plus charges per unit, on both sides', async () => {
    const director = await ctx.as('director@example.com');
    const install = await ctx.as('install@example.com');
    const item = await lift();
    // Two lifts for 3 days, with a 5-day minimum hire: 5 days at 310 is 1,550, a week is 1,200.
    const rental = { periods: [{ name: 'Week', days: 7, price: 1200 }], dropOff: 100, pickUp: 100 };
    expect((await director('POST', url('/client-rates/proposals'), { note: 'fleet card', items: [{ itemId: item.id, rate: 310, rental }] })).statusCode).toBe(201);
    expect((await director('POST', url('/client-rates/adopt'), { note: 'adopt', itemIds: [item.id] })).statusCode).toBe(200);
    const adopted = await lift();
    expect(adopted.active.rental).toEqual(rental);

    // Marking it agreed, or a later proposal of the base price alone, keeps the periods.
    expect((await director('POST', url('/client-rates/agreement'), { note: 'agreed', agreement: 'Agreed', itemIds: [item.id] })).statusCode).toBe(200);
    expect((await lift()).active.rental).toEqual(rental);

    const quote = (await director('GET', url('/supplier-rates'))).json().find((r: any) => r.itemCode === 'EQP-LIFT' && r.status !== 'Expired');
    expect((await director('PATCH', url(`/supplier-rates/${quote.id}`), { rental: { periods: [], dropOff: 60, pickUp: 60 }, version: quote.version })).statusCode).toBe(200);

    const lines = (await director('GET', url('/lines'))).json();
    const lineId = (lines.lines ?? lines).find((l: any) => l.code === 'L-002').id;
    const line = (await director('GET', url(`/lines/${lineId}`))).json();
    const row = line.rows.find((r: any) => r.code === 'EQP-LIFT');
    expect(row.revenue).toBeCloseTo(2 * 1200 + 2 * 200);
    expect(row.cost).toBeCloseTo(2 * 5 * 190 + 2 * 120);
    expect(row.billableQuantity).toBe(10);
    expect(row.rental.client.mix).toEqual([{ name: 'Week', days: 7, price: 1200, count: 2 }]);
    expect(row.rental.cost.charges).toBeCloseTo(240);

    // Venue teams see the client side only.
    const nar = (await director('GET', url('/venues'))).json().find((v: any) => v.code === 'NAR').id;
    const plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    const planRow = plan.rows.find((r: any) => r.code === 'EQP-LIFT');
    expect(planRow.rental.client.charges).toBeCloseTo(400);
    expect(planRow.rental.cost).toBeUndefined();
    expect(JSON.stringify(planRow)).not.toMatch(/"cost/);
  });

  it('checks the signed-off charge in money when a rental row moves its days', async () => {
    const director = await ctx.as('director@example.com');
    const install = await ctx.as('install@example.com');
    const nar = (await director('GET', url('/venues'))).json().find((v: any) => v.code === 'NAR').id;
    let plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    let row = plan.rows.find((r: any) => r.code === 'EQP-LIFT');
    const put = (r: any, daily: Record<string, number>) => install('PUT', url(`/venues/${nar}/plan/rows/${r.id}/days`), { daily, version: r.version });
    const days = (from: number, n: number, qty: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`2030-05-${String(from + i).padStart(2, '0')}`, qty]));
    expect((await put(row, days(4, 3, 2))).statusCode).toBe(200);
    let v = plan.venue.version;
    v = (await install('POST', url(`/venues/${nar}/plan/submit`), { version: v })).json().version;
    v = (await install('POST', url(`/venues/${nar}/plan/sign-off`), { version: v })).json().version;
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    row = plan.rows.find((r: any) => r.code === 'EQP-LIFT');
    // Moving the same hires later keeps the charge; keeping one lift for 9 days does not.
    expect((await put(row, days(10, 3, 2))).statusCode).toBe(200);
    plan = (await install('GET', url(`/venues/${nar}/plan`))).json();
    row = plan.rows.find((r: any) => r.code === 'EQP-LIFT');
    const longer = await put(row, { ...days(10, 9, 1), ...days(10, 3, 2) });
    expect(longer.statusCode).toBe(409);
    expect(longer.json().error).toMatch(/signed off .* for this row; these days charge/);
    await install('POST', url(`/venues/${nar}/plan/reopen`), { version: v });
  });
});

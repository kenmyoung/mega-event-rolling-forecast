// Expense lines: cost only, from cost rows, on the program-wide venue or a
// real one. Values are fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (p: string) => `/programs/${ctx.programId}${p}`;

describe('expense lines', () => {
  let lineId = '';
  let lineCode = '';
  let before = { revenueEac: 0, costEac: 0 };

  it('creates an expense line on the program-wide venue and costs its rows', async () => {
    const director = await ctx.as('director@example.com');
    before = (await director('GET', url('/cockpit'))).json().kpis;
    const lines = (await director('GET', url('/lines'))).json();
    const { workstreamId, revenueCategoryId } = lines[0];
    const expenseCategoryId = await ctx.listId('expense_category', 'Freight');
    // A rate-card line still needs a venue.
    expect((await director('POST', url('/lines'), { workstreamId, revenueCategoryId })).statusCode).toBe(400);
    const res = await director('POST', url('/lines'), { workstreamId, expenseCategoryId, model: 'Expense', startMonth: '2029-04', endMonth: '2029-09' });
    expect(res.statusCode, res.body).toBe(201);
    lineId = res.json().id;
    lineCode = res.json().code;
    // A cost row's unit is a value of the Units list, or none.
    const [trip, user] = [await ctx.listId('unit', 'trip'), await ctx.listId('unit', 'user')];
    expect((await director('POST', url(`/lines/${lineId}/expense-rows`), { description: 'Bad unit', quantity: 1, unitId: workstreamId })).json().error).toMatch(/not in the Units list/);
    expect((await director('POST', url('/assumptions'), { value: 1800, purpose: 'Unit cost', description: 'Round trip' })).json()).toMatchObject({ key: 'A-001' });
    let r = await director('POST', url(`/lines/${lineId}/expense-rows`), { description: 'Site visits', quantity: 12, unitId: trip, unitCostAssumptionKey: 'A-001' });
    expect(r.statusCode, r.body).toBe(201);
    r = await director('POST', url(`/lines/${lineId}/expense-rows`), { description: 'Licences', quantity: 20, unitId: user, unitCost: 600, basis: 'Signed', month: '2029-05' });
    expect(r.statusCode, r.body).toBe(201);
    expect((await director('POST', url(`/lines/${lineId}/expense-rows`), { description: 'Bad', quantity: 1, unitCostAssumptionKey: 'NOPE' })).statusCode).toBe(400);
    expect((await director('POST', url(`/lines/${lineId}/rows`), { ...(await ctx.pick('PRN-001')), quantity: 1 })).json().error).toBe('An expense line takes cost rows, not quantities.');

    const line = (await director('GET', url(`/lines/${lineId}`))).json();
    expect(line.model).toBe('Expense');
    expect(line.venue).toBe((await director('GET', url('/venues'))).json().find((v: any) => v.isShared).name);
    expect(line.revenueEac).toBe(0);
    expect(line.costEac).toBe(21_600 + 12_000);
    expect(line.expenseRows.map((x: any) => [x.description, x.unit, x.unitCostAssumptionKey, x.appliedUnitCost, x.cost])).toEqual([['Site visits', 'trip', 'A-001', 1800, 21_600], ['Licences', 'user', '', 600, 12_000]]);
    expect(line).toMatchObject({ expenseCategory: 'Freight', revenueCategory: '' });

    const kpis = (await director('GET', url('/cockpit'))).json().kpis;
    expect(kpis.revenueEac).toBeCloseTo(before.revenueEac, 2);
    expect(kpis.costEac).toBeCloseTo(before.costEac + 33_600, 2);
  });

  it('counts POs against it and keeps it away from venue roles', async () => {
    const finance = await ctx.as('finance@example.com');
    const po = await finance('POST', url('/purchase-orders'), { poNumber: 'PO-X1', supplierId: await ctx.supplierId('Travel agent'), lineId, amount: 15_000 });
    expect(po.statusCode, po.body).toBe(201);
    const line = (await finance('GET', url(`/lines/${lineId}`))).json();
    expect(line.committedCost).toBe(15_000);
    expect(line.costEac).toBe(33_600);
    const install = await ctx.as('install@example.com');
    expect((await install('GET', url('/lines'))).json().some((l: any) => l.id === lineId)).toBe(false);
    expect((await install('GET', url(`/lines/${lineId}`))).statusCode).toBe(404);
    const production = await ctx.as('production@example.com');
    const row = (await production('GET', url(`/lines/${lineId}`))).json().expenseRows[0];
    const edit = await production('PATCH', url(`/lines/${lineId}/expense-rows/${row.id}`), { quantity: 10, version: row.version });
    expect(edit.statusCode, edit.body).toBe(200);
    expect((await production('GET', url(`/lines/${lineId}`))).json().costEac).toBe(18_000 + 12_000);
  });

  it('imports cost rows from a sheet: new rows, and changes to rows already there', async () => {
    const upload = async (csv: string, email = 'production@example.com') =>
      ctx.app.inject({
        method: 'POST', url: url('/imports/records?kind=expense_rows&fileName=travel.csv'), payload: Buffer.from(csv),
        headers: { 'content-type': 'text/csv' }, cookies: { rf_session: await ctx.cookie(email) },
      });
    expect((await upload('x\ny', 'install@example.com')).statusCode).toBe(403);
    // A unit in the file must be in the Units list, however it is capitalised.
    await ctx.listId('unit', 'night');
    const csv = ['Line,What,Qty,Unit,Each,Basis,Month', `${lineCode},Licences,20,User,650,Signed,2029-05`, `${lineCode},Hotels,30,night,200,Estimate,`, 'L-001,Hotels,1,,5,,', `${lineCode},Taxis,4,fortnight,50,,`].join('\n');
    const up = await upload(csv);
    expect(up.statusCode, up.body).toBe(201);
    const production = await ctx.as('production@example.com');
    const mapping = { sheet: 'CSV', headerRow: 1, columns: { line: 'A', description: 'B', quantity: 'C', unit: 'D', unitCost: 'E', basis: 'F', month: 'G' } };
    const preview = (await production('POST', url(`/imports/${up.json().id}/preview`), mapping)).json();
    expect(preview.summary).toMatchObject({ created: 1, updated: 1, errors: 2 });
    const errors = preview.log.filter((l: any) => l.level === 'error').map((l: any) => l.message);
    expect(errors[0]).toMatch(/L-001 is not an expense line/);
    expect(errors[1]).toMatch(/'fortnight' is not in the Units list/);
    const ok = await upload(csv.split('\n').slice(0, 3).join('\n'));
    const p2 = (await production('POST', url(`/imports/${ok.json().id}/preview`), mapping)).json();
    expect(p2.summary).toMatchObject({ created: 1, updated: 1, errors: 0 });
    expect((await production('POST', url(`/imports/${ok.json().id}/commit`), { version: p2.version })).json()).toMatchObject({ status: 'committed' });
    const line = (await production('GET', url(`/lines/${lineId}`))).json();
    expect(line.expenseRows.map((r: any) => [r.description, r.unit, r.cost, r.basis])).toEqual([['Site visits', 'trip', 18_000, 'Estimated'], ['Licences', 'user', 13_000, 'Signed'], ['Hotels', 'night', 6_000, 'Estimated']]);
  });

  it("won't switch a line with cost rows to a rate-card line, and deletes rows with the line", async () => {
    const director = await ctx.as('director@example.com');
    const line = (await director('GET', url(`/lines/${lineId}`))).json();
    expect((await director('PATCH', url(`/lines/${lineId}`), { model: 'Rate card', version: line.version })).statusCode).toBe(400);
    // The line stays while a purchase order points at it.
    const held = await director('DELETE', url(`/lines/${lineId}`), { reason: 'Test', version: line.version });
    expect(held.statusCode).toBe(409);
    expect(held.json().error).toMatch(/has 1 purchase order, so it cannot be deleted/);
    const po = (await director('GET', url('/purchase-orders'))).json().find((p: any) => p.poNumber === 'PO-X1');
    expect((await director('DELETE', url(`/purchase-orders/${po.id}`), { reason: 'Test', version: po.version })).statusCode).toBe(200);
    const del = await director('DELETE', url(`/lines/${lineId}`), { reason: 'Test', version: line.version });
    expect(del.statusCode, del.body).toBe(200);
    expect((await director('GET', url('/cockpit'))).json().kpis.costEac).toBeCloseTo(before.costEac, 2);
  });
});

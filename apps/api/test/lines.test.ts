import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../src/db/client.js';
import { loadForecastData } from '../src/forecast/lines-data.js';
import { loadRateData } from '../src/rates/book.js';
import { createReferenceProgram, setup, storable } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;
const byCode = (rows: any[]) => new Map(rows.map((r) => [r.code, r]));

/** Fields that must never reach a venue role (NFR-01). */
const INTERNAL = /cost|margin|gp|grossProfit|supplier|etc|committed|check|assumption/i;

describe('venue roles', () => {
  it('see only their venues, at client rates', async () => {
    const install = await ctx.as('install@example.com');
    const res = await install('GET', url('/lines'));
    expect(res.statusCode).toBe(200);
    const lines = res.json();
    expect(lines.map((l: any) => l.code)).toEqual(['L-001', 'L-002']);
    for (const l of lines) for (const k of Object.keys(l)) expect(k, `${l.code}.${k}`).not.toMatch(INTERNAL);

    const detail = (await install('GET', url(`/lines/${lines[1].id}`))).json();
    expect(detail.rows).toHaveLength(4);
    for (const r of detail.rows) for (const k of Object.keys(r)) expect(k, k).not.toMatch(INTERNAL);
    // 6 crew × 12 days at 620, 1 × 12 at 780; standby is not billable; lift charged for the 5-day minimum hire.
    expect(detail.rateCardRevenue).toBeCloseTo(6 * 12 * 620 + 12 * 780 + 2 * 5 * 310, 6);

    const cluster = await ctx.as('cluster@example.com');
    expect((await cluster('GET', url('/lines'))).json().map((l: any) => l.code)).toEqual(['L-001', 'L-002', 'L-003']);
  });

  it('cannot open, or add rows to, another venue’s line', async () => {
    const install = await ctx.as('install@example.com');
    const director = await ctx.as('director@example.com');
    const hst = byCode((await director('GET', url('/lines'))).json()).get('L-003');
    expect((await install('GET', url(`/lines/${hst.id}`))).statusCode).toBe(404);
    expect((await install('POST', url(`/lines/${hst.id}/rows`), { ...(await ctx.pick('PRN-001')), quantity: 1 })).statusCode).toBe(404);
  });

  it('can enter quantities on their own lines but not create lines', async () => {
    const install = await ctx.as('install@example.com');
    const nar = byCode((await install('GET', url('/lines'))).json()).get('L-001');
    const before = nar.rateCardRevenue;
    const res = await install('POST', url(`/lines/${nar.id}/rows`), { ...(await ctx.pick('PRN-003')), quantity: 100 });
    expect(res.statusCode).toBe(201);
    const after = byCode((await install('GET', url('/lines'))).json()).get('L-001');
    expect(after.rateCardRevenue - before).toBeCloseTo(100 * 28, 6);

    const row = res.json();
    expect((await install('PATCH', url(`/lines/${nar.id}/rows/${row.id}`), { quantity: 150, version: row.version })).statusCode).toBe(200);
    expect((await install('PATCH', url(`/lines/${nar.id}/rows/${row.id}`), { quantity: 160, version: row.version })).statusCode).toBe(409);
    expect((await install('DELETE', url(`/lines/${nar.id}/rows/${row.id}`), { reason: 'Entered in error', version: row.version + 1 })).statusCode).toBe(200);

    const venueId = nar.venueId;
    expect((await install('POST', url('/lines'), await ctx.lineBody({ venueId, workstream: 'Look', category: 'Production' }))).statusCode).toBe(403);
  });
});

describe('lines', () => {
  it('give cost roles the full figures, live from the engine', async () => {
    const finance = await ctx.as('finance@example.com');
    const lines = byCode((await finance('GET', url('/lines'))).json());
    const l1 = lines.get('L-001');
    expect(l1).toMatchObject({ revenueBasis: 'Rate card', marginSource: 'Rate cards', revenueAssumptionKey: 'R-NAR-LOOK' });
    expect(l1.rateCardRevenue).toBeCloseTo(800 * 82 + 1200 * 36, 6);
    expect(l1.costEac).toBeGreaterThan(0);
    expect(l1.grossProfit).toBeCloseTo(l1.revenueEac - l1.costEac, 6);
    // No quantities: revenue falls back to the assumption.
    expect(lines.get('L-004')).toMatchObject({ revenueBasis: 'Assumption', revenueEac: 90000 });

    const detail = (await finance('GET', url(`/lines/${l1.id}`))).json();
    // A row has no type of its own: its item's pricing model gives it its shape, and its item's discipline is shown beside it.
    expect(detail.rows[0]).toMatchObject({ shape: 'quantity', pricing: 'Unit', itemDiscipline: 'Print', code: 'PRN-001', inCatalog: true, quantity: 800, clientRate: 82, clientStatus: 'Agreed', supplierBasis: 'Quoted' });
    const install = (await finance('GET', url(`/lines/${lines.get('L-002').id}`))).json();
    expect(install.rows.map((r: any) => [r.code, r.shape, r.pricing, r.itemDiscipline])).toEqual([
      ['LAB-INST', 'labor', 'Labor', 'Labor'], ['LAB-SUP', 'labor', 'Labor', 'Labor'], ['LAB-INST', 'labor', 'Labor', 'Labor'], ['EQP-LIFT', 'rental', 'Rental', 'Equipment'],
    ]);
    // The line shows what its links point at: names from the lists, and its owner from the team.
    expect(l1).toMatchObject({ description: '', workstream: 'Look', revenueCategory: 'Production', expenseCategory: '', expenseCategoryId: null, owner: 'Pat Production', ownerLeft: false });
    expect(l1.workstreamId).toBe(await ctx.listId('workstream', 'Look'));
  });

  it('price proposed client rates in preview only', async () => {
    const finance = await ctx.as('finance@example.com');
    const item = (await finance('GET', url('/catalog'))).json().find((i: any) => i.code === 'PRN-001');
    await finance('POST', url('/client-rates/proposals'), { items: [{ itemId: item.id, rate: 90 }] });
    const active = byCode((await finance('GET', url('/lines'))).json()).get('L-001');
    const preview = byCode((await finance('GET', url('/lines?set=preview'))).json()).get('L-001');
    expect(preview.rateCardRevenue - active.rateCardRevenue).toBeCloseTo(800 * 8, 6);
    const forecast = (await finance('GET', url('/forecast/preview'))).json();
    expect(forecast.proposals.clientRates).toBe(1);
    // L-001 uses the item directly; L-003's standard mix is half that item.
    expect(forecast.kpiDelta.revenueEac).toBeCloseTo(800 * 8 + 2500 * 0.5 * 8, 6);
  });

  it('number new lines and check their venue, list picks and months', async () => {
    const director = await ctx.as('director@example.com');
    const venueId = byCode((await director('GET', url('/lines'))).json()).get('L-001').venueId;
    const base = await ctx.lineBody({ venueId, workstream: 'Look', category: 'Production' });
    // A pick must be a value of the list its field takes.
    expect((await director('POST', url('/lines'), { ...base, workstreamId: base.revenueCategoryId })).json().error).toMatch(/not in the Workstreams list/);
    expect((await director('POST', url('/lines'), { ...base, venueId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(400);
    expect((await director('POST', url('/lines'), { ...base, startMonth: '2030-06', endMonth: '2030-05' })).statusCode).toBe(400);
    // The app gives the code: the demo program has L-001 to L-004, and a code that is sent is not read.
    const created = await director('POST', url('/lines'), { ...base, code: 'MINE', description: 'Concourse banners', startMonth: '2030-04', endMonth: '2030-06' });
    expect(created.statusCode).toBe(201);
    const line = created.json();
    expect(line.code).toBe('L-005');
    // Whoever adds a line owns it to start with.
    expect((await director('GET', url(`/lines/${line.id}`))).json()).toMatchObject({ code: 'L-005', description: 'Concourse banners', owner: 'Dana Director', ownerLeft: false });
    // The code never changes.
    await director('PATCH', url(`/lines/${line.id}`), { code: 'OTHER', description: 'Concourse banners, level 2', version: line.version });
    expect((await director('GET', url(`/lines/${line.id}`))).json()).toMatchObject({ code: 'L-005', description: 'Concourse banners, level 2' });

    expect((await director('POST', url(`/lines/${line.id}/rows`), { itemId: '00000000-0000-4000-8000-000000000000', quantity: 1 })).json().error).toMatch(/not in the catalog/);
    const mixRow = await director('POST', url(`/lines/${line.id}/rows`), { ...(await ctx.pick('MIX-STD')), quantity: 10 });
    expect(mixRow.statusCode).toBe(201);
    // A mix is a plain quantity with no pricing model of its own. A row has no tier: the tier is the line's.
    expect(mixRow.json()).toMatchObject({ shape: 'quantity', code: 'MIX-STD', pricing: null, quantity: 10 });
    expect(mixRow.json()).not.toHaveProperty('tier');
    expect((await director('GET', url(`/lines/${line.id}`))).json()).toMatchObject({ tier: 'Allowance', revision: null, onPlan: true });
    expect((await director('PATCH', url(`/lines/${line.id}`), { endMonth: '2030-01', version: line.version + 1 })).statusCode).toBe(400);

    // Deleting a line removes its rows from the forecast, and its code is not handed out again.
    expect((await director('DELETE', url(`/lines/${line.id}`), { reason: 'Duplicate line', version: line.version + 1 })).statusCode).toBe(200);
    expect((await director('GET', url(`/lines/${line.id}`))).statusCode).toBe(404);
    expect((await director('POST', url('/lines'), base)).json().code).toBe('L-006');
  });

  it('take the category their commercial model needs, and no revenue assumption on an Expense line', async () => {
    const director = await ctx.as('director@example.com');
    const venueId = byCode((await director('GET', url('/lines'))).json()).get('L-001').venueId;
    const workstreamId = await ctx.listId('workstream', 'Look');
    const production = await ctx.listId('revenue_category', 'Production');
    const materials = await ctx.listId('expense_category', 'Materials');
    const post = (body: object) => director('POST', url('/lines'), { venueId, workstreamId, ...body });
    expect((await post({})).statusCode).toBe(400);
    // A value of the Expense categories list is not a revenue category.
    expect((await post({ revenueCategoryId: materials })).json().error).toMatch(/not in the Revenue categories list/);
    expect((await post({ model: 'Expense' })).statusCode).toBe(400);
    expect((await post({ model: 'Expense', expenseCategoryId: materials, revenueCategoryId: production })).statusCode).toBe(400);
    expect((await post({ model: 'Expense', expenseCategoryId: materials, revenueAssumptionKey: 'R-NAR-LOOK' })).statusCode).toBe(400);
    // A Rate card or Fixed line can have an expense category as well.
    const fixed = await post({ model: 'Fixed', revenueCategoryId: production, expenseCategoryId: materials, revenueAssumptionKey: 'R-NAR-LOOK', marginAssumptionKey: 'M-PRINT' });
    expect(fixed.statusCode).toBe(201);
    const line = fixed.json();
    expect((await director('GET', url(`/lines/${line.id}`))).json()).toMatchObject({ revenueCategory: 'Production', expenseCategory: 'Materials', revenueAssumptionKey: 'R-NAR-LOOK', marginAssumptionKey: 'M-PRINT' });
    // An assumption is picked by its purpose: a margin is not a revenue estimate.
    expect((await director('PATCH', url(`/lines/${line.id}`), { revenueAssumptionKey: 'M-PRINT', version: line.version })).statusCode).toBe(400);
    // Its revenue category cannot be taken away while it is not an Expense line.
    expect((await director('PATCH', url(`/lines/${line.id}`), { revenueCategoryId: null, version: line.version })).json().error).toBe('Pick a revenue category');
    // Becoming an Expense line gives up the revenue category and the revenue assumption.
    const turned = await director('PATCH', url(`/lines/${line.id}`), { model: 'Expense', version: line.version });
    expect(turned.statusCode).toBe(200);
    const expense = (await director('GET', url(`/lines/${line.id}`))).json();
    expect(expense).toMatchObject({ model: 'Expense', revenueCategory: '', revenueCategoryId: null, expenseCategory: 'Materials', revenueAssumptionKey: '', marginAssumptionKey: 'M-PRINT' });
    expect((await director('PATCH', url(`/lines/${line.id}`), { revenueAssumptionKey: 'R-NAR-LOOK', version: expense.version })).json().error).toMatch(/takes no revenue assumption/);
    // And back: it needs a revenue category again.
    expect((await director('PATCH', url(`/lines/${line.id}`), { model: 'Rate card', version: expense.version })).json().error).toBe('Pick a revenue category');
    expect((await director('PATCH', url(`/lines/${line.id}`), { model: 'Rate card', revenueCategoryId: production, version: expense.version })).statusCode).toBe(200);
    // The database holds the same rules.
    await expect(ctx.client.query(`update forecast_lines set model = 'Lump sum' where id = $1`, [line.id])).rejects.toThrow(/forecast_lines_model_listed/);
    await expect(ctx.client.query(`update forecast_lines set revenue_category_id = null where id = $1`, [line.id])).rejects.toThrow(/forecast_lines_category_fits/);
  });

  it('have an owner from the team, or nobody, and say when the owner has left', async () => {
    const director = await ctx.as('director@example.com');
    const venueId = byCode((await director('GET', url('/lines'))).json()).get('L-001').venueId;
    const base = await ctx.lineBody({ venueId, workstream: 'Look', category: 'Production' });
    const nobody = (await director('POST', url('/lines'), { ...base, ownerId: null })).json();
    expect((await director('GET', url(`/lines/${nobody.id}`))).json()).toMatchObject({ ownerId: null, owner: '', ownerLeft: false });
    // Someone who is not on the program's team cannot own a line.
    const [outsider] = (await ctx.client.query<{ id: string }>(`insert into users (email, display_name) values ('outsider@example.com', 'Olly Outsider') returning id`)).rows;
    expect((await director('PATCH', url(`/lines/${nobody.id}`), { ownerId: outsider!.id, version: nobody.version })).json().error).toMatch(/someone on the program's team/);
    const given = await director('PATCH', url(`/lines/${nobody.id}`), { ownerId: ctx.userId('hr@example.com'), version: nobody.version });
    expect(given.statusCode).toBe(200);
    expect((await director('GET', url(`/lines/${nobody.id}`))).json()).toMatchObject({ owner: 'Harper HR', ownerLeft: false });
    // The owner leaving the team is not refused: the line keeps the name and says so, and can still be saved.
    await ctx.client.query(`delete from program_members where program_id = $1 and user_id = $2`, [ctx.programId, ctx.userId('hr@example.com')]);
    const left = (await director('GET', url(`/lines/${nobody.id}`))).json();
    expect(left).toMatchObject({ owner: 'Harper HR', ownerLeft: true });
    expect((await director('PATCH', url(`/lines/${nobody.id}`), { ownerId: left.ownerId, note: 'Waiting for a new owner', version: left.version })).statusCode).toBe(200);
    const listed = (await director('GET', url('/lines'))).json().filter((l: any) => l.ownerLeft).map((l: any) => l.code);
    expect(listed).toEqual([left.code]);
  });

  it('add several at once from a paste, all or none', async () => {
    const director = await ctx.as('director@example.com');
    const before = (await director('GET', url('/lines'))).json().length;
    const lines = [
      { description: 'Pasted banners', venue: 'nar', workstream: 'look', model: 'Rate card', revenueCategory: 'production', expenseCategory: '', startMonth: '2030-03', endMonth: '2030-04' },
      { description: 'Pasted freight', venue: '', workstream: 'Shared', model: 'Expense', revenueCategory: '', expenseCategory: 'Freight', startMonth: null, endMonth: null },
    ];
    const bad = await director('POST', url('/lines/paste'), { lines: [...lines, { ...lines[0], workstream: 'Fireworks' }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('Row 3: "Fireworks" is not in the Workstreams list. Nothing was added.');
    expect((await director('GET', url('/lines'))).json()).toHaveLength(before);
    const ok = await director('POST', url('/lines/paste'), { lines });
    expect(ok.statusCode).toBe(201);
    const added = ok.json().added as { id: string; code: string }[];
    // Each gets the next code, in the order pasted.
    expect(Number(added[1]!.code.slice(2)) - Number(added[0]!.code.slice(2))).toBe(1);
    const all = byCode((await director('GET', url('/lines'))).json());
    expect(all.get(added[0]!.code)).toMatchObject({ description: 'Pasted banners', venue: 'North Arena', workstream: 'Look', model: 'Rate card', revenueCategory: 'Production', startMonth: '2030-03', owner: 'Dana Director' });
    // An Expense line with no venue goes on the program-wide venue.
    expect(all.get(added[1]!.code)).toMatchObject({ description: 'Pasted freight', model: 'Expense', revenueCategory: '', expenseCategory: 'Freight', startMonth: null });
    expect((await (await ctx.as('install@example.com'))('POST', url('/lines/paste'), { lines })).statusCode).toBe(403);
  });

  it('stay while something points at them, and while the client has their venue plan', async () => {
    const director = await ctx.as('director@example.com');
    const all = () => director('GET', url('/lines')).then((r) => byCode(r.json()));
    // The demo data has a risk on L-001.
    const l1 = (await all()).get('L-001');
    const refused = await director('DELETE', url(`/lines/${l1.id}`), { reason: 'Try', version: l1.version });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/^L-001 has 1 risk, so it cannot be deleted/);

    // A line at Riverside Park: free to move and to delete while the plan is a draft.
    const l4 = (await all()).get('L-004');
    const base = await ctx.lineBody({ venueId: l4.venueId, workstream: 'Signage', category: 'Production' });
    const line = (await director('POST', url('/lines'), base)).json();
    const po = await director('POST', url('/purchase-orders'), { poNumber: 'PO-HOLD', supplierId: await ctx.supplierId('Hold supplier'), lineId: line.id, amount: 100 });
    expect(po.statusCode).toBe(201);
    expect((await director('DELETE', url(`/lines/${line.id}`), { reason: 'Try', version: line.version })).json().error).toMatch(/has 1 purchase order, so it cannot be deleted/);
    expect((await director('DELETE', url(`/purchase-orders/${po.json().id}`), { reason: 'Raised in error', version: po.json().version })).statusCode).toBe(200);

    // Once the plan is with the client, its lines stay where they are.
    const venue = (await director('GET', url(`/venues/${l4.venueId}/plan`))).json().venue;
    expect((await director('POST', url(`/venues/${l4.venueId}/plan/submit`), { version: venue.version })).statusCode).toBe(200);
    const held = await director('DELETE', url(`/lines/${line.id}`), { reason: 'Try', version: line.version });
    expect(held.statusCode).toBe(409);
    expect(held.json().error).toMatch(/The plan for Riverside Park is submitted to the client, so its lines stay/);
    const moved = await director('PATCH', url(`/lines/${line.id}`), { venueId: l1.venueId, version: line.version });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error).toMatch(/The plan for Riverside Park is submitted to the client, so its lines stay where they are/);
    // And a plan the client has takes no more lines.
    const hst = (await all()).get('L-003');
    const into = await director('PATCH', url(`/lines/${hst.id}`), { venueId: l4.venueId, version: hst.version });
    expect(into.statusCode).toBe(409);
    expect(into.json().error).toMatch(/takes no more lines/);
    // An Expense line is not on a venue plan, so the plan does not hold it.
    const expense = (await director('POST', url('/lines'), await ctx.lineBody({ venueId: l4.venueId, workstream: 'Signage', category: 'Freight', model: 'Expense' }))).json();
    expect((await director('DELETE', url(`/lines/${expense.id}`), { reason: 'Not needed', version: expense.version })).statusCode).toBe(200);
  });
});

describe('quantity rows', () => {
  it('take the figures their item’s pricing model asks for, and keep their shape', async () => {
    const director = await ctx.as('director@example.com');
    const hstVenue = byCode((await director('GET', url('/lines'))).json()).get('L-003').venueId;
    const line = (await director('POST', url('/lines'), await ctx.lineBody({ venueId: hstVenue, workstream: 'Look', category: 'Installation' }))).json();
    const rows = url(`/lines/${line.id}/rows`);
    const [print, labor, lift, costOnly] = await Promise.all([ctx.pick('PRN-001'), ctx.pick('LAB-INST'), ctx.pick('EQP-LIFT'), ctx.pick('CMP-001')]);
    expect((await director('POST', rows, { ...print, crew: 2, days: 3 })).json().error).toBe('PRN-001 is priced per unit, so its row takes a quantity.');
    expect((await director('POST', rows, { ...labor, quantity: 5 })).json().error).toBe('LAB-INST is a Labor item, so its row takes a crew and a number of days.');
    expect((await director('POST', rows, { ...lift, units: 2 })).json().error).toBe('EQP-LIFT is a Rental item, so its row takes a number of units and a number of days.');
    // A row takes an item the client is charged for.
    expect((await director('POST', rows, { ...costOnly, quantity: 5 })).json().error).toMatch(/CMP-001 is a cost-only item/);
    expect((await director('POST', rows, { ...print, quantity: 5, phaseId: await ctx.listId('phase', 'Install') })).json().error).toBe('Only a labor row has a phase or is placed on a window.');

    // A new labor row is on the standard shift, billable, on no window; it can hold a phase from the list.
    const shifts = (await director('GET', url('/day-rates'))).json().dayRates.shifts as { id: string; standard: boolean }[];
    const made = await director('POST', rows, { ...labor, crew: 2, days: 3, phaseId: await ctx.listId('phase', 'Derig'), uplift: 0.5 });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ shape: 'labor', code: 'LAB-INST', crew: 2, days: 3, billable: true, windowId: null, phase: 'Derig', uplift: 0, shiftId: shifts.find((x) => x.standard)!.id });
    expect((await director('POST', rows, { ...labor, crew: 2, days: 3, phaseId: await ctx.listId('workstream', 'Look') })).json().error).toMatch(/not in the Phases list/);

    // Its item changes only to one priced the same way.
    const row = made.json();
    expect((await director('PATCH', `${rows}/${row.id}`, { ...print, version: row.version })).json().error).toMatch(/This is a labor row and a row keeps its shape: add a new row for PRN-001 instead/);
    const swapped = await director('PATCH', `${rows}/${row.id}`, { ...(await ctx.pick('LAB-SUP')), version: row.version });
    expect(swapped.json()).toMatchObject({ shape: 'labor', code: 'LAB-SUP', crew: 2, days: 3, phase: 'Derig' });
    const plain = (await director('POST', rows, { ...print, quantity: 5 })).json();
    expect((await director('PATCH', `${rows}/${plain.id}`, { ...(await ctx.pick('MIX-STD')), version: plain.version })).json()).toMatchObject({ shape: 'quantity', code: 'MIX-STD', itemId: null, quantity: 5 });
    // The database keeps a row to one item or one mix, and windows and phases to labor rows.
    await expect(ctx.client.query(`update quantity_rows set item_id = $2 where id = $1`, [plain.id, (print as { itemId: string }).itemId])).rejects.toThrow(/quantity_rows_one_target/);
    await expect(ctx.client.query(`update quantity_rows set phase_id = $2 where id = $1`, [plain.id, await ctx.listId('phase', 'Derig')])).rejects.toThrow(/quantity_rows_labor_window/);
  });
});

// Parity: the reference cases' lines and quantities, stored and read back
// through the API, price exactly as the workbook does. The full line results,
// with commitments and POs stored too, are checked in commitments.test.ts.
const ROOT = join(__dirname, '../../../test-data/reference');
const cases = existsSync(ROOT) ? readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, 'input.json'))) : [];

describe.each(cases)('reference lines through the API: %s', (name) => {
  it('prices every line like the workbook', async () => {
    const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8')) as ProgramInput;
    const expected = JSON.parse(readFileSync(join(ROOT, name, 'expected.json'), 'utf8'));
    const admin = await ctx.as('admin@example.com');
    const template = (await admin('GET', url(''))).json();
    const program = await createReferenceProgram(admin, { ...template, code: `LN-${name}`.slice(0, 32), name }, input);
    await ctx.db.transaction(async (tx) => {
      await loadRateData(tx as Db, program.id, null, input, name);
      await loadForecastData(tx as Db, program.id, null, storable(input));
    });
    const set = input.settings.assumptionSet === 'preview' ? '?set=preview' : '';
    const lines = byCode((await admin('GET', `/programs/${program.id}/lines${set}`)).json());
    const pairs: [string, string][] = [['rateCardRevenue', 'rcRevenue'], ['rateCardCost', 'rcCost'], ['downsideRevenue', 'rcDownsideRevenue'], ['upsideRevenue', 'rcUpsideRevenue'], ['downsideCost', 'rcDownsideCost'], ['upsideCost', 'rcUpsideCost'], ['rateCardRevenueAgreed', 'rcRevenueAgreed'], ['assumedRevenue', 'assumedRevenue']];
    expect(lines.size).toBe(expected.lines.length);
    for (const e of expected.lines) {
      const a = lines.get(e.id);
      for (const [mine, theirs] of pairs) expect(Math.abs(a[mine] - e[theirs]), `${e.id}.${mine}: ${a[mine]} vs ${e[theirs]}`).toBeLessThan(0.005);
    }
  });
});

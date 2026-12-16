// The catalog as records that hold together: an item links to its unit,
// discipline, estimated cost margin and parent; nothing in use is deleted;
// items, mixes and suppliers are retired and restored; a supplier has one
// live quote for an item; recipes cannot loop.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (path: string) => `/programs/${ctx.programId}${path}`;
const finance = () => ctx.as('finance@example.com');
type Send = Awaited<ReturnType<typeof finance>>;
const catalog = async (send: Send) => new Map<string, any>(((await send('GET', url('/catalog'))).json() as any[]).map((i) => [i.code, i]));
const item = async (send: Send, code: string) => (await catalog(send)).get(code);
const listRow = async (send: Send, list: string, value: string) => ((await send('GET', url(`/reference?list=${list}&usage=1`))).json() as any[]).find((r) => r.value === value);

describe('an item and its links', () => {
  it('links to its unit and discipline, and shows the name they have now', async () => {
    const send = await finance();
    const unitId = await ctx.listId('unit', 'each');
    const disciplineId = await ctx.listId('discipline', 'Print');
    const made = await send('POST', url('/catalog'), { code: 'LNK-001', description: 'Linked item', unitId, disciplineId });
    expect(made.statusCode).toBe(201);
    expect(await item(send, 'LNK-001')).toMatchObject({ unit: 'each', unitId, discipline: 'Print', disciplineId, retired: false, uses: 0 });

    // The list counts the item through the link, and a rename needs nothing from the item.
    const each = await listRow(send, 'unit', 'each');
    expect(each.usedBy).toMatch(/catalog item/);
    const admin = await ctx.as('admin@example.com');
    expect((await admin('PATCH', url(`/reference/${each.id}`), { value: 'Each', version: each.version })).statusCode).toBe(200);
    expect((await item(send, 'LNK-001')).unit).toBe('Each');
    expect((await admin('DELETE', url(`/reference/${each.id}`), { reason: 'Not needed', version: each.version + 1 })).statusCode).toBe(409);
  });

  it('needs a description and a unit from the Units list, and refuses a retired list value', async () => {
    const send = await finance();
    const unitId = await ctx.listId('unit', 'each');
    expect((await send('POST', url('/catalog'), { code: 'LNK-002', unitId })).statusCode).toBe(400);
    expect((await send('POST', url('/catalog'), { code: 'LNK-002', description: 'No unit' })).statusCode).toBe(400);
    // A value of another list is not a unit.
    const notAUnit = await ctx.listId('discipline', 'Print');
    expect((await send('POST', url('/catalog'), { code: 'LNK-002', description: 'Wrong list', unitId: notAUnit })).statusCode).toBe(400);

    const admin = await ctx.as('admin@example.com');
    const pallet = (await admin('POST', url('/reference'), { list: 'unit', value: 'pallet' })).json();
    expect((await send('POST', url('/catalog'), { code: 'LNK-PAL', description: 'On a pallet', unitId: pallet.id })).statusCode).toBe(201);
    expect((await admin('PATCH', url(`/reference/${pallet.id}`), { retired: true, version: pallet.version })).statusCode).toBe(200);
    const refused = await send('POST', url('/catalog'), { code: 'LNK-PAL2', description: 'Also on a pallet', unitId: pallet.id });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/retired/);
    // The item that already has it keeps it and can still be saved.
    const kept = await item(send, 'LNK-PAL');
    expect(kept.unit).toBe('pallet');
    expect((await send('PATCH', url(`/catalog/${kept.id}`), { description: 'Still on a pallet', unitId: pallet.id, version: kept.version })).statusCode).toBe(200);
  });

  it('keeps codes unique ignoring capitals, across items and mixes together', async () => {
    const send = await finance();
    const unitId = await ctx.listId('unit', 'each');
    const body = (code: string) => ({ code, description: 'Clash', unitId });
    expect((await send('POST', url('/catalog'), body('prn-001'))).statusCode).toBe(409);
    expect((await send('POST', url('/catalog'), body('mix-std'))).statusCode).toBe(409);
    const prn2 = await item(send, 'PRN-002');
    expect((await send('PATCH', url(`/catalog/${prn2.id}`), { code: 'Prn-001', version: prn2.version })).statusCode).toBe(409);
    const mix = await send('POST', url('/mixes'), { code: 'prn-002', components: [{ itemId: prn2.id, share: 1 }] });
    expect(mix.statusCode).toBe(409);
    // The database holds the same line for items among themselves.
    await expect(ctx.client.query(`insert into catalog_items (program_id, code, unit_id) values ($1, 'PRN-001 ', $2)`, [ctx.programId, unitId])).rejects.toThrow(/catalog_code_live/);
  });

  it('links to its estimated cost margin, which the assumption counts and cannot then be retired', async () => {
    const send = await finance();
    const panel = await item(send, 'PRN-001');
    expect(panel.fallbackMarginKey).toBe('M-PRINT');
    const stored = await ctx.client.query<{ key: string }>(`select d.key from catalog_items c join assumption_defs d on d.id = c.estimated_margin_id where c.id = $1`, [panel.id]);
    expect(stored.rows[0]!.key).toBe('M-PRINT');
    const assumptions = (await send('GET', url('/assumptions'))).json() as any[];
    const margin = assumptions.find((a) => a.key === 'M-PRINT');
    expect(margin.uses.fallbackMargin).toBe(4);
    // A key that is not a Margin assumption is refused; clearing the pick is allowed.
    const notMargin = assumptions.find((a) => a.purpose !== 'Margin');
    expect((await send('PATCH', url(`/catalog/${panel.id}`), { fallbackMarginKey: notMargin.key, version: panel.version })).statusCode).toBe(400);
    expect((await send('PATCH', url(`/catalog/${panel.id}`), { fallbackMarginKey: '', version: panel.version })).statusCode).toBe(200);
    expect((await item(send, 'PRN-001')).fallbackMarginKey).toBe('');
    const again = await item(send, 'PRN-001');
    expect((await send('PATCH', url(`/catalog/${again.id}`), { fallbackMarginKey: 'M-PRINT', version: again.version })).statusCode).toBe(200);
    expect((await item(send, 'PRN-001')).fallbackMarginKey).toBe('M-PRINT');
  });

  it('links a variant to its parent, which cannot be itself, one of its own variants, or deleted', async () => {
    const send = await finance();
    const unitId = await ctx.listId('unit', 'each');
    const parent = (await send('POST', url('/catalog'), { code: 'VAR-P', description: 'Parent', unitId })).json();
    const child = await send('POST', url('/catalog'), { code: 'VAR-C', description: 'Child', unitId, variant: 'Eco', parentId: parent.id });
    expect(child.statusCode).toBe(201);
    expect(await item(send, 'VAR-C')).toMatchObject({ parentId: parent.id, parentCode: 'VAR-P', variant: 'Eco' });
    const c = await item(send, 'VAR-C');
    expect((await send('PATCH', url(`/catalog/${c.id}`), { parentId: c.id, version: c.version })).statusCode).toBe(400);
    const p = await item(send, 'VAR-P');
    expect((await send('PATCH', url(`/catalog/${p.id}`), { parentId: c.id, version: p.version })).statusCode).toBe(400);
    // A new code on the parent follows through the link.
    expect((await send('PATCH', url(`/catalog/${p.id}`), { code: 'VAR-PARENT', version: p.version })).statusCode).toBe(200);
    expect((await item(send, 'VAR-C')).parentCode).toBe('VAR-PARENT');
    const renamed = await item(send, 'VAR-PARENT');
    expect(renamed).toMatchObject({ uses: 1, usedBy: '1 variant' });
    const del = await send('DELETE', url(`/catalog/${renamed.id}`), { reason: 'Not needed', version: renamed.version });
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toMatch(/1 variant/);
  });

  it('holds side and pricing model to their lists in the database', async () => {
    const unitId = await ctx.listId('unit', 'each');
    await expect(ctx.client.query(`insert into catalog_items (program_id, code, unit_id, side) values ($1, 'DB-SIDE', $2, 'Buy')`, [ctx.programId, unitId])).rejects.toThrow(/catalog_items_side_listed/);
    await expect(ctx.client.query(`insert into catalog_items (program_id, code, unit_id, pricing) values ($1, 'DB-PRICING', $2, 'Volume')`, [ctx.programId, unitId])).rejects.toThrow(/catalog_items_pricing_listed/);
    await expect(ctx.client.query(`update client_rates set lifecycle = 'Draft' where program_id = $1`, [ctx.programId])).rejects.toThrow(/client_rates_lifecycle_listed/);
    await expect(ctx.client.query(`update supplier_rates set status = 'Pending' where program_id = $1`, [ctx.programId])).rejects.toThrow(/supplier_rates_status_listed/);
  });
});

describe('removing an item', () => {
  it('deletes an item nothing uses, and refuses one in use, saying what uses it', async () => {
    const send = await finance();
    const unitId = await ctx.listId('unit', 'each');
    const spare = (await send('POST', url('/catalog'), { code: 'DEL-001', description: 'Spare', unitId })).json();
    expect((await send('DELETE', url(`/catalog/${spare.id}`), { reason: 'Added by mistake', version: spare.version })).statusCode).toBe(200);
    expect(await item(send, 'DEL-001')).toBeUndefined();

    const panel = await item(send, 'PRN-001');
    expect(panel.uses).toBeGreaterThan(0);
    expect(panel.usedBy).toMatch(/client rate/);
    expect(panel.usedBy).toMatch(/supplier quote/);
    expect(panel.usedBy).toMatch(/mix/);
    expect(panel.usedBy).toMatch(/quantity row/);
    const del = await send('DELETE', url(`/catalog/${panel.id}`), { reason: 'Clearing up', version: panel.version });
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toMatch(/Retire it instead/);
    // A component of a recipe is in use too.
    const component = await item(send, 'CMP-001');
    expect(component.usedBy).toMatch(/recipe line/);
    expect((await send('DELETE', url(`/catalog/${component.id}`), { reason: 'Clearing up', version: component.version })).statusCode).toBe(409);
  });

  it('retires an item: it keeps pricing its rows, is refused for new ones, and can be restored', async () => {
    const send = await finance();
    const before = await item(send, 'PRN-002');
    const lines = (await send('GET', url('/lines'))).json() as any[];
    const totalBefore = lines.reduce((s, l) => s + (l.revenueEac ?? 0), 0);
    const retired = await send('POST', url(`/catalog/${before.id}/retire`), { retired: true, version: before.version });
    expect(retired.json()).toMatchObject({ retired: true });
    const now = await item(send, 'PRN-002');
    expect(now).toMatchObject({ retired: true, clientRate: before.clientRate, cost: before.cost });
    const after = (await send('GET', url('/lines'))).json() as any[];
    expect(after.reduce((s, l) => s + (l.revenueEac ?? 0), 0)).toBe(totalBefore);

    // Not for a new row, a new mix or a new recipe line.
    const line = lines.find((l) => l.model === 'Rate card');
    const row = await send('POST', url(`/lines/${line.id}/rows`), { ...(await ctx.pick('PRN-002')), tier: 'Estimate', quantity: 5 });
    expect(row.statusCode).toBe(400);
    expect(row.json().error).toMatch(/retired item/);
    const panel = await item(send, 'PRN-001');
    expect((await send('POST', url('/mixes'), { code: 'MIX-RET', components: [{ itemId: panel.id, share: 0.5 }, { itemId: now.id, share: 0.5 }] })).statusCode).toBe(400);

    expect((await send('POST', url(`/catalog/${now.id}/retire`), { retired: false, version: now.version })).json()).toMatchObject({ retired: false });
    expect((await send('POST', url(`/lines/${line.id}/rows`), { ...(await ctx.pick('PRN-002')), tier: 'Estimate', quantity: 5 })).statusCode).toBe(201);
  });

  it('changes the pricing model only while no quantity row or team position uses the item', async () => {
    const send = await finance();
    const labor = await item(send, 'LAB-INST');
    expect(labor.rowUses).toBeGreaterThan(0);
    const res = await send('PATCH', url(`/catalog/${labor.id}`), { pricing: 'Unit', version: labor.version });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/pricing model cannot change/);
    // Other details still save.
    expect((await send('PATCH', url(`/catalog/${labor.id}`), { description: 'Installer, day rate', pricing: 'Labor', version: labor.version })).statusCode).toBe(200);
  });

  it('keeps an item on a side its records need', async () => {
    const send = await finance();
    const panel = await item(send, 'PRN-001');
    const toCost = await send('PATCH', url(`/catalog/${panel.id}`), { side: 'Cost', version: panel.version });
    expect(toCost.statusCode).toBe(409);
    expect(toCost.json().error).toMatch(/has a client rate/);
    const component = await item(send, 'CMP-001');
    const toSell = await send('PATCH', url(`/catalog/${component.id}`), { side: 'Sell', version: component.version });
    expect(toSell.statusCode).toBe(409);
    expect(toSell.json().error).toMatch(/component in a recipe/);
    expect((await send('PATCH', url(`/catalog/${component.id}`), { side: 'Both', version: component.version })).statusCode).toBe(200);
  });
});

describe('suppliers', () => {
  it('are records of their own: name, description and address, named once ignoring capitals', async () => {
    const send = await finance();
    const made = await send('POST', url('/suppliers'), { name: 'Delta Rigging', description: 'Truss and rigging hire', address: '12 Dock Road\nPort City' });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ name: 'Delta Rigging', description: 'Truss and rigging hire', address: '12 Dock Road\nPort City', retired: false, quotes: 0 });
    const clash = await send('POST', url('/suppliers'), { name: ' delta rigging ' });
    expect(clash.statusCode).toBe(409);
    await expect(ctx.client.query(`insert into suppliers (program_id, name) values ($1, 'DELTA RIGGING')`, [ctx.programId])).rejects.toThrow(/suppliers_name_live/);

    // A rename is the same supplier: its quotes follow.
    const all = (await send('GET', url('/suppliers'))).json() as any[];
    const north = all.find((s) => s.name === 'Northwind Print');
    expect(north.quotes).toBe(2);
    expect((await send('PATCH', url(`/suppliers/${north.id}`), { name: 'Delta rigging', version: north.version })).statusCode).toBe(409);
    const renamed = await send('PATCH', url(`/suppliers/${north.id}`), { name: 'Northwind Print Ltd', address: '1 Mill Lane', version: north.version });
    expect(renamed.json()).toMatchObject({ name: 'Northwind Print Ltd', address: '1 Mill Lane', quotes: 2 });
    const quotes = (await send('GET', url('/supplier-rates'))).json() as any[];
    expect(quotes.filter((q) => q.supplierId === north.id).every((q) => q.supplier === 'Northwind Print Ltd')).toBe(true);
    const trail = await ctx.client.query<{ action: string }>(`select action from audit_events where entity = 'supplier' and entity_id = $1 order by id`, [north.id]);
    expect(trail.rows.map((r) => r.action)).toContain('update');
  });

  it('are deleted only with no quotes, otherwise retired, and a retired one takes no new quote', async () => {
    const send = await finance();
    const all = (await send('GET', url('/suppliers'))).json() as any[];
    const delta = all.find((s) => s.name === 'Delta Rigging');
    const lift = all.find((s) => s.name === 'Liftco');
    const refused = await send('DELETE', url(`/suppliers/${lift.id}`), { reason: 'No longer used', version: lift.version });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/1 supplier quote/);
    const retired = await send('POST', url(`/suppliers/${lift.id}/retire`), { retired: true, version: lift.version });
    expect(retired.json()).toMatchObject({ retired: true });
    // Its quote stays and still prices the item.
    expect((await item(send, 'EQP-LIFT')).supplierRate).toBe(190);
    const panel = await item(send, 'PRN-003');
    const quote = await send('POST', url('/supplier-rates'), { supplierId: lift.id, itemId: panel.id, status: 'Quoted', rate: 12 });
    expect(quote.statusCode).toBe(400);
    expect(quote.json().error).toMatch(/retired/);
    expect((await send('POST', url(`/suppliers/${lift.id}/retire`), { retired: false, version: retired.json().version })).json()).toMatchObject({ retired: false });

    expect((await send('DELETE', url(`/suppliers/${delta.id}`), { reason: 'Added by mistake', version: delta.version })).statusCode).toBe(200);
    expect(((await send('GET', url('/suppliers'))).json() as any[]).some((s) => s.name === 'Delta Rigging')).toBe(false);
  });

  it('have one live quote for an item: a second is refused, or replaces the first, which is kept as Expired', async () => {
    const send = await finance();
    const all = (await send('GET', url('/suppliers'))).json() as any[];
    const harbour = all.find((s) => s.name === 'Harbour Graphics');
    const panel = await item(send, 'PRN-001');
    const body = { supplierId: harbour.id, itemId: panel.id, status: 'Signed', rate: 42, share: 0.4 };
    const second = await send('POST', url('/supplier-rates'), body);
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toMatch(/already has a live quote/);
    const replaced = await send('POST', url('/supplier-rates'), { ...body, replace: true });
    expect(replaced.statusCode).toBe(201);
    const mine = ((await send('GET', url('/supplier-rates'))).json() as any[]).filter((q) => q.supplierId === harbour.id && q.itemId === panel.id);
    expect(mine.map((q) => [q.status, q.rate]).sort()).toEqual([['Expired', 44], ['Signed', 42]]);
    // The expired one cannot come back while the new one is live, by the API or in the database.
    const old = mine.find((q) => q.status === 'Expired');
    expect((await send('PATCH', url(`/supplier-rates/${old.id}`), { status: 'Quoted', version: old.version })).statusCode).toBe(409);
    await expect(ctx.client.query(`update supplier_rates set status = 'Quoted' where id = $1`, [old.id])).rejects.toThrow(/supplier_rates_one_live/);
    // An expired quote can be added beside a live one, for the record.
    expect((await send('POST', url('/supplier-rates'), { ...body, status: 'Expired', rate: 50 })).statusCode).toBe(201);
  });
});

describe('recipes and mixes', () => {
  it('refuses a recipe that loops, and a component with no cost side', async () => {
    const send = await finance();
    const unitId = await ctx.listId('unit', 'each');
    const make = async (code: string, side: string) => (await send('POST', url('/catalog'), { code, description: code, unitId, side })).json().id as string;
    const [a, b, c] = [await make('RCP-A', 'Both'), await make('RCP-B', 'Both'), await make('RCP-C', 'Both')];
    const sell = await make('RCP-S', 'Sell');
    const line = (clientItemId: string, componentItemId: string) => send('POST', url('/recipes'), { clientItemId, componentItemId, factor: 1 });
    expect((await line(a, b)).statusCode).toBe(201);
    expect((await line(b, c)).statusCode).toBe(201);
    const loop = await line(c, a);
    expect(loop.statusCode).toBe(400);
    expect(loop.json().error).toMatch(/loop/);
    expect((await line(b, a)).statusCode).toBe(400);
    const noCost = await line(a, sell);
    expect(noCost.statusCode).toBe(400);
    expect(noCost.json().error).toMatch(/no cost side/);
  });

  it('changes a mix, shows a new code on its rows, and deletes it only when no row uses it', async () => {
    const send = await finance();
    const mixes = async () => (await send('GET', url('/mixes'))).json() as any[];
    const std = (await mixes()).find((m) => m.code === 'MIX-STD');
    expect(std).toMatchObject({ unit: 'm²', retired: false, uses: 1, usedBy: '1 quantity row' });
    const [p1, p2] = [await item(send, 'PRN-001'), await item(send, 'PRN-003')];
    const bad = await send('PATCH', url(`/mixes/${std.id}`), { components: [{ itemId: p1.id, share: 0.5 }], version: std.version });
    expect(bad.statusCode).toBe(400);
    const changed = await send('PATCH', url(`/mixes/${std.id}`), { code: 'MIX-STANDARD', description: 'Standard mix, two ways', components: [{ itemId: p1.id, share: 0.5 }, { itemId: p2.id, share: 0.5 }], version: std.version });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().recoded).toEqual({ from: 'MIX-STD', to: 'MIX-STANDARD' });
    // The row links to the mix, so it shows the new code and prices as before with nothing carried.
    const l3 = ((await send('GET', url('/lines'))).json() as any[]).find((l) => l.code === 'L-003');
    expect((await send('GET', url(`/lines/${l3.id}`))).json().rows.map((r: any) => [r.code, r.inCatalog])).toEqual([['MIX-STANDARD', true]]);
    const now = (await mixes()).find((m) => m.code === 'MIX-STANDARD');
    expect(now.components.map((c: any) => c.code).sort()).toEqual(['PRN-001', 'PRN-003']);
    expect(now.uses).toBe(1);

    const del = await send('DELETE', url(`/mixes/${now.id}`), { reason: 'Clearing up', version: now.version });
    expect(del.statusCode).toBe(409);
    const retired = await send('POST', url(`/mixes/${now.id}/retire`), { retired: true, version: now.version });
    expect(retired.json()).toMatchObject({ retired: true });
    const lines = (await send('GET', url('/lines'))).json() as any[];
    const line = lines.find((l) => l.model === 'Rate card');
    const row = await send('POST', url(`/lines/${line.id}/rows`), { ...(await ctx.pick('MIX-STANDARD')), tier: 'Estimate', quantity: 5 });
    expect(row.statusCode).toBe(400);
    expect(row.json().error).toMatch(/retired mix/);

    const spare = (await send('POST', url('/mixes'), { code: 'MIX-SPARE', unitId: await ctx.listId('unit', 'each'), components: [{ itemId: p1.id, share: 1 }] })).json();
    expect((await send('DELETE', url(`/mixes/${spare.id}`), { reason: 'Added by mistake', version: spare.version })).statusCode).toBe(200);
  });
});

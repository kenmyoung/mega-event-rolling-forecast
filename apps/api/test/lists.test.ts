// Program lists: seven lists whose values a program names for itself. Values
// can be renamed, reordered, retired and restored, and are deleted only when
// nothing uses them.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIST_PASTE_MAX, REFERENCE_LISTS, splitPasted, STARTER_LIST_VALUES } from '@rolling-forecast/domain';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (path = '') => `/programs/${ctx.programId}${path}`;
type Item = { id: string; list: string; value: string; sortOrder: number; retired: boolean; version: number; uses?: number; usedBy?: string };
type Send = Awaited<ReturnType<typeof ctx.as>>;
const director = () => ctx.as('director@example.com');
const items = async (send: Send, list: string, usage = false) => (await send('GET', url(`/reference?list=${list}${usage ? '&usage=1' : ''}`))).json() as Item[];
const named = async (send: Send, list: string, value: string) => (await items(send, list, true)).find((r) => r.value === value)!;
async function add(send: Send, list: string, value: string) {
  const res = await send('POST', url('/reference'), { list, value });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Item;
}

describe('the lists', () => {
  it('are the seven the app knows, each in its own order', async () => {
    const send = await director();
    const all = (await send('GET', url('/reference'))).json() as Item[];
    expect([...new Set(all.map((r) => r.list))].sort()).toEqual([...REFERENCE_LISTS].sort());
    expect((await items(send, 'revenue_category')).map((r) => r.value)).toEqual(['Production', 'Installation', 'Logistics', 'Programme Mgmt']);
    expect((await items(send, 'phase')).map((r) => r.value)).toEqual(['Install', 'Maintenance', 'Derig', 'Travel / standby']);
    expect(all.every((r) => r.retired === false && r.uses === undefined)).toBe(true);
  });

  it('have no place for subcategories or any other list', async () => {
    const send = await director();
    expect((await send('GET', url('/reference?list=subcategory'))).statusCode).toBe(400);
    expect((await send('POST', url('/reference'), { list: 'subcategory', value: 'General' })).statusCode).toBe(400);
    expect((await send('POST', url('/reference'), { list: 'labor_phase', value: 'Install' })).statusCode).toBe(400);
    // The database refuses them too, whatever wrote the row.
    await expect(ctx.client.query(`insert into reference_items (program_id, list, value) values ($1, 'subcategory', 'General')`, [ctx.programId])).rejects.toThrow(/reference_items_list_known/);
    await expect(ctx.client.query(`insert into reference_items (program_id, list, value) values ($1, 'colours', 'Red')`, [ctx.programId])).rejects.toThrow(/reference_items_list_known/);
  });

  it('say what uses each value when asked', async () => {
    const send = await director();
    const ws = await items(send, 'workstream', true);
    expect(ws.find((r) => r.value === 'Look')).toMatchObject({ uses: 3, usedBy: '3 forecast lines' });
    expect(ws.find((r) => r.value === 'Signage')).toMatchObject({ uses: 1, usedBy: '1 forecast line' });
    expect(ws.find((r) => r.value === 'Wayfinding')).toMatchObject({ uses: 0, usedBy: '' });
    // A phase is used by labor rows and by the venue windows tied to it.
    expect(await named(send, 'phase', 'Install')).toMatchObject({ uses: 3, usedBy: '2 labor rows and 1 venue window' });
    expect(await named(send, 'unit', 'm²')).toMatchObject({ usedBy: '5 catalog items and 1 mix profile' });
    expect(await named(send, 'discipline', 'Print')).toMatchObject({ usedBy: '5 catalog items' });
    expect(await named(send, 'cluster', 'North')).toMatchObject({ usedBy: '1 venue' });
  });

  it('can only be changed with the right to maintain the program lists', async () => {
    const send = await director();
    const item = await add(send, 'cluster', 'Guarded');
    const finance = await ctx.as('finance@example.com');
    expect((await finance('GET', url('/reference'))).statusCode).toBe(200);
    expect((await finance('POST', url('/reference'), { list: 'cluster', value: 'Nope' })).statusCode).toBe(403);
    expect((await finance('POST', url('/reference/bulk'), { list: 'cluster', values: ['Nope'] })).statusCode).toBe(403);
    expect((await finance('PATCH', url(`/reference/${item.id}`), { value: 'Nope', version: item.version })).statusCode).toBe(403);
    expect((await finance('PUT', url('/reference/order'), { list: 'cluster', ids: [item.id] })).statusCode).toBe(403);
    expect((await finance('DELETE', url(`/reference/${item.id}`), { reason: 'No right to', version: item.version })).statusCode).toBe(403);
  });
});

describe('adding values', () => {
  it('puts a new value at the end and refuses a name the list already has, ignoring capitals and spaces', async () => {
    const send = await director();
    const made = await add(send, 'workstream', '  Overlay ');
    expect(made).toMatchObject({ value: 'Overlay', retired: false });
    expect((await items(send, 'workstream')).at(-1)!.value).toBe('Overlay');
    const again = await send('POST', url('/reference'), { list: 'workstream', value: 'OVERLAY' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('"OVERLAY" is already in the Workstreams list.');
    // The same name in another list is a different value.
    await add(send, 'revenue_category', 'Shared');
    await add(send, 'expense_category', 'Shared');
    await expect(ctx.client.query(`insert into reference_items (program_id, list, value) values ($1, 'workstream', ' overlay')`, [ctx.programId])).rejects.toThrow(/reference_live/);
  });

  it('adds many at once, in order, and reports the names it skipped', async () => {
    const send = await director();
    const res = await send('POST', url('/reference/bulk'), { list: 'expense_category', values: ['Travel', 'materials', 'Insurance', 'travel'] });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().added.map((r: Item) => r.value)).toEqual(['Travel', 'Insurance']);
    expect(res.json().skipped).toEqual(['materials', 'travel']);
    expect((await items(send, 'expense_category')).map((r) => r.value).slice(-2)).toEqual(['Travel', 'Insurance']);
    expect((await send('POST', url('/reference/bulk'), { list: 'expense_category', values: [] })).statusCode).toBe(400);
    expect((await send('POST', url('/reference/bulk'), { list: 'expense_category', values: Array.from({ length: LIST_PASTE_MAX + 1 }, (_, i) => `V${i}`) })).statusCode).toBe(400);
  });

  it('reads pasted text one value per line', () => {
    expect(splitPasted(' Travel \n\nFreight\r\ntravel\n  \nPer diem')).toEqual(['Travel', 'Freight', 'Per diem']);
    expect(splitPasted('')).toEqual([]);
  });
});

describe('renaming', () => {
  it('reaches every record that holds the old name', async () => {
    const send = await director();
    const look = await named(send, 'workstream', 'Look');
    const res = await send('PATCH', url(`/reference/${look.id}`), { value: 'Look & Feel', version: look.version });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ value: 'Look & Feel', version: look.version + 1 });
    const lines = (await send('GET', url('/lines'))).json() as { code: string; workstream: string }[];
    expect(lines.filter((l) => l.workstream === 'Look & Feel').map((l) => l.code).sort()).toEqual(['L-001', 'L-002', 'L-003']);
    expect(lines.some((l) => l.workstream === 'Look')).toBe(false);
    expect(await named(send, 'workstream', 'Look & Feel')).toMatchObject({ uses: 3 });
    // The forecast still calculates on the renamed lines.
    expect((await send('GET', url('/cockpit'))).statusCode).toBe(200);
  });

  it('carries a phase to labor rows and to the windows tied to it, and a unit to items and mixes', async () => {
    const send = await director();
    const install = await named(send, 'phase', 'Install');
    expect((await send('PATCH', url(`/reference/${install.id}`), { value: 'Build', version: install.version })).statusCode).toBe(200);
    expect(await named(send, 'phase', 'Build')).toMatchObject({ usedBy: '2 labor rows and 1 venue window' });
    // A window keeps its own name; its phase is a link, so it reads the new name at once.
    const venues = (await send('GET', url('/venues'))).json() as { windows: { label: string; phase: string }[] }[];
    expect(venues.flatMap((v) => v.windows.map((w) => [w.label, w.phase]))).toEqual([['Exclusive use', ''], ['Install', 'Build'], ['Event', ''], ['Rehearsals', ''], ['Transition', ''], ['Derig', 'Derig']]);

    const sqm = await named(send, 'unit', 'm²');
    expect((await send('PATCH', url(`/reference/${sqm.id}`), { value: 'sqm', version: sqm.version })).statusCode).toBe(200);
    const catalog = (await send('GET', url('/catalog'))).json() as { code: string; unit: string }[];
    expect(catalog.filter((i) => i.unit === 'sqm').length).toBe(5);
    expect(catalog.some((i) => i.unit === 'm²')).toBe(false);
  });

  it('refuses a name another value has, a stale version, and lets capitals be corrected', async () => {
    const send = await director();
    const a = await add(send, 'cluster', 'East');
    const b = await add(send, 'cluster', 'West');
    const clash = await send('PATCH', url(`/reference/${b.id}`), { value: ' east', version: b.version });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toBe('"East" is already in the Clusters list.');
    const fixed = await send('PATCH', url(`/reference/${a.id}`), { value: 'EAST', version: a.version });
    expect(fixed.json()).toMatchObject({ value: 'EAST' });
    expect((await send('PATCH', url(`/reference/${a.id}`), { value: 'Eastern', version: a.version })).statusCode).toBe(409);
    expect((await send('PATCH', url(`/reference/${a.id}`), { version: fixed.json().version })).statusCode).toBe(400);
  });
});

describe('deleting and retiring', () => {
  it('deletes a value nothing uses and refuses one that is in use', async () => {
    const send = await director();
    const spare = await add(send, 'workstream', 'Spare');
    expect((await send('DELETE', url(`/reference/${spare.id}`), { reason: 'Added by mistake', version: spare.version })).statusCode).toBe(200);
    expect((await items(send, 'workstream')).some((r) => r.value === 'Spare')).toBe(false);
    // Once deleted, the name is free again.
    await add(send, 'workstream', 'Spare');

    const signage = await named(send, 'workstream', 'Signage');
    const res = await send('DELETE', url(`/reference/${signage.id}`), { reason: 'Not needed', version: signage.version });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe(`"Signage" is used by 1 forecast line, so it can't be deleted. Retire it instead: it leaves the pickers and stays on the records that have it.`);
    expect((await items(send, 'workstream')).some((r) => r.value === 'Signage')).toBe(true);
  });

  it('retires a value: it stays on the records that have it and cannot be picked anew, until restored', async () => {
    const send = await director();
    const signage = await named(send, 'workstream', 'Signage');
    const retired = await send('PATCH', url(`/reference/${signage.id}`), { retired: true, version: signage.version });
    expect(retired.statusCode, retired.body).toBe(200);
    expect(retired.json()).toMatchObject({ value: 'Signage', retired: true });
    expect(await named(send, 'workstream', 'Signage')).toMatchObject({ retired: true, uses: 1 });

    const lines = (await send('GET', url('/lines'))).json() as { id: string; code: string; venueId: string; workstream: string; version: number }[];
    const l4 = lines.find((l) => l.code === 'L-004')!;
    expect(l4.workstream).toBe('Signage');
    // The line that has it can still be saved with it.
    const saved = await send('PATCH', url(`/lines/${l4.id}`), { workstream: 'Signage', note: 'Still on a retired workstream', version: l4.version });
    expect(saved.statusCode, saved.body).toBe(200);
    // A new line can't pick it.
    const fresh = await send('POST', url('/lines'), { code: 'L-RET', venueId: l4.venueId, workstream: 'Signage', category: 'Production' });
    expect(fresh.statusCode).toBe(400);
    expect(fresh.json().error).toMatch(/'Signage' is retired in the Workstreams list/);
    // Adding the name again points to the retired value instead of making a second one.
    const dupe = await send('POST', url('/reference'), { list: 'workstream', value: 'signage' });
    expect(dupe.json().error).toBe('"signage" is in the Workstreams list but retired. Restore it instead.');

    const again = await named(send, 'workstream', 'Signage');
    expect((await send('PATCH', url(`/reference/${again.id}`), { retired: false, version: again.version })).json()).toMatchObject({ retired: false });
    expect((await send('POST', url('/lines'), { code: 'L-RET', venueId: l4.venueId, workstream: 'Signage', category: 'Production' })).statusCode).toBe(201);
  });

  it('checks a line against the Revenue categories, and no longer against subcategories', async () => {
    const send = await director();
    const venueId = ((await send('GET', url('/lines'))).json() as { venueId: string }[])[0]!.venueId;
    const base = { code: 'L-CAT', venueId, workstream: 'Wayfinding' };
    const bad = await send('POST', url('/lines'), { ...base, category: 'Fireworks' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe(`'Fireworks' is not in the Revenue categories list`);
    // An expense category is not a revenue category.
    expect((await send('POST', url('/lines'), { ...base, category: 'Materials' })).statusCode).toBe(400);
    expect((await send('POST', url('/lines'), { ...base, category: 'installation', subcategory: 'Anything at all' })).statusCode).toBe(201);
  });
});

describe('ordering', () => {
  it('sets the order of a whole list and refuses a list that changed underneath', async () => {
    const send = await director();
    const before = await items(send, 'unit');
    const ids = before.map((r) => r.id);
    const flipped = [...ids].reverse();
    const res = await send('PUT', url('/reference/order'), { list: 'unit', ids: flipped });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as Item[]).map((r) => r.id)).toEqual(flipped);
    expect((await items(send, 'unit')).map((r) => r.value)).toEqual(before.map((r) => r.value).reverse());

    expect((await send('PUT', url('/reference/order'), { list: 'unit', ids: flipped.slice(1) })).statusCode).toBe(409);
    expect((await send('PUT', url('/reference/order'), { list: 'unit', ids: [...flipped.slice(1), flipped[1]] })).statusCode).toBe(409);
    const other = (await items(send, 'phase'))[0]!.id;
    expect((await send('PUT', url('/reference/order'), { list: 'unit', ids: [...flipped.slice(1), other] })).statusCode).toBe(409);
  });
});

describe('a new program', () => {
  const create = async (body: Record<string, unknown>) => {
    const admin = await ctx.as('admin@example.com');
    const res = await admin('POST', '/programs', { name: 'Lists check', client: 'Client', currency: 'USD', asOfDate: '2030-01-01', phasingStart: '2030-01', phasingMonths: 12, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return { admin, id: res.json().id as string };
  };

  it('starts with the unit starters and nothing in any other list', async () => {
    const { admin, id } = await create({ code: 'LISTS-NEW' });
    const all = (await admin('GET', `/programs/${id}/reference`)).json() as Item[];
    expect(all.map((r) => [r.list, r.value])).toEqual(STARTER_LIST_VALUES.unit.map((v) => ['unit', v]));
    expect(STARTER_LIST_VALUES.unit).toEqual(['Each', 'Hour', 'Day', 'Week', 'Month', 'sqm', 'sqft']);
  });

  it('can copy another program\'s lists: names and order, without retired values', async () => {
    const send = await director();
    const derig = await named(send, 'phase', 'Derig');
    await send('PATCH', url(`/reference/${derig.id}`), { retired: true, version: derig.version });
    const { admin, id } = await create({ code: 'LISTS-COPY', copyFrom: { programId: ctx.programId, parts: ['lists'] } });
    const copied = (await admin('GET', `/programs/${id}/reference`)).json() as Item[];
    const source = ((await send('GET', url('/reference'))).json() as Item[]).filter((r) => !r.retired);
    expect(copied.map((r) => [r.list, r.value])).toEqual(source.map((r) => [r.list, r.value]));
    expect(copied.some((r) => r.value === 'Derig')).toBe(false);
    // The copy takes the source's units, not the starters on top of them.
    expect(copied.filter((r) => r.list === 'unit').map((r) => r.value)).toEqual(source.filter((r) => r.list === 'unit').map((r) => r.value));
  });
});

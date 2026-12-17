// Supplier assignments: a quote says what a supplier charges, an assignment
// says who does the work. A row is costed from the assignment closest to it
// (its line, then its venue, then the whole program); with none, from the
// item's one quote, or its dearest when it has several.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUPPLY_NO_QUOTE, SUPPLY_UNASSIGNED } from '@rolling-forecast/engine';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (path: string) => `/programs/${ctx.programId}${path}`;
const finance = () => ctx.as('finance@example.com');
type Send = Awaited<ReturnType<typeof finance>>;
const assignments = async (send: Send) => (await send('GET', url('/supplier-assignments'))).json() as any[];
const item = async (send: Send, code: string) => ((await send('GET', url('/catalog'))).json() as any[]).find((i) => i.code === code);
const line = async (send: Send, code: string) => {
  const l = ((await send('GET', url('/lines'))).json() as any[]).find((x) => x.code === code);
  return (await send('GET', url(`/lines/${l.id}`))).json();
};
const row = (l: any, code: string) => l.rows.find((r: any) => r.code === code);
const venue = async (send: Send, name: string) => ((await send('GET', url('/venues'))).json() as any[]).find((v) => v.name === name);
const attention = async (send: Send) => (await send('GET', url('/cockpit'))).json().attention;

describe('supplier assignments', () => {
  it('start with the split the demo quotes had, for the whole program', async () => {
    const send = await finance();
    const all = await assignments(send);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ place: 'program', venue: null, line: null, cover: 'item', item: { code: 'PRN-001' }, withoutQuote: [] });
    expect(all[0].suppliers.map((s: any) => [s.supplier, s.share])).toEqual([['Harbour Graphics', 0.4], ['Northwind Print', 0.6]]);
    // 60% at 40 and 40% at 44.
    expect(await item(send, 'PRN-001')).toMatchObject({ supplierRate: 41.6, costedVia: 'program', costedFrom: ['Harbour Graphics', 'Northwind Print'], check: 'OK' });
    // One quote needs no assignment.
    expect(await item(send, 'PRN-002')).toMatchObject({ supplierRate: 19, costedVia: 'quote', costedFrom: ['Northwind Print'] });
    const l1 = await line(send, 'L-001');
    expect(row(l1, 'PRN-001')).toMatchObject({ costRate: 41.6, costedVia: 'program', supplyFlag: '' });
    // A quote no longer carries a share.
    const quotes = (await send('GET', url('/supplier-rates'))).json() as any[];
    expect(quotes.every((q) => !('share' in q))).toBe(true);
  });

  it('cost a row from the assignment closest to it: the line, then the venue, then the program', async () => {
    const send = await finance();
    const suppliers = (await send('GET', url('/suppliers'))).json() as any[];
    const id = (name: string) => suppliers.find((s) => s.name === name).id;
    const arena = await venue(send, 'North Arena');
    const print = await ctx.listId('discipline', 'Print');
    const before = await line(send, 'L-001');
    const elsewhere = await line(send, 'L-003');

    // All Print at one venue goes to one supplier.
    const atVenue = await send('POST', url('/supplier-assignments'), { venueId: arena.id, disciplineId: print, suppliers: [{ supplierId: id('Harbour Graphics'), share: 1 }] });
    expect(atVenue.statusCode, atVenue.body).toBe(201);
    expect(atVenue.json()).toMatchObject({ place: 'venue', venue: { name: 'North Arena' }, cover: 'discipline', discipline: { name: 'Print' } });
    let l1 = await line(send, 'L-001');
    expect(row(l1, 'PRN-001')).toMatchObject({ costRate: 44, costedVia: 'venue', suppliers: ['Harbour Graphics'], supplyFlag: '' });
    // Harbour Graphics has no quote for the second item, so that row falls back to the item's estimated cost margin, flagged.
    expect(row(l1, 'PRN-002')).toMatchObject({ costedVia: 'venue', supplyFlag: SUPPLY_NO_QUOTE, supplierBasis: 'Estimated' });
    expect(row(l1, 'PRN-002').costRate).toBeCloseTo(36 * (1 - 0.45), 6);
    expect((await attention(send)).suppliersWithoutQuote).toEqual(['PRN-002']);
    // The venue's assignment reaches only its own rows: the catalog and the other venues keep the program's split.
    expect(await item(send, 'PRN-001')).toMatchObject({ supplierRate: 41.6, costedVia: 'program' });
    const l3 = await line(send, 'L-003');
    expect(l3.rateCardCost).toBeCloseTo(elsewhere.rateCardCost, 6);
    expect(row(l3, 'MIX-STD').costedVia).toBe('several');

    // One item on one line goes to another supplier: the line wins over its venue.
    const onLine = await send('POST', url('/supplier-assignments'), { lineId: l1.id, itemId: (await item(send, 'PRN-001')).id, suppliers: [{ supplierId: id('Northwind Print'), share: 1 }] });
    expect(onLine.statusCode, onLine.body).toBe(201);
    l1 = await line(send, 'L-001');
    expect(row(l1, 'PRN-001')).toMatchObject({ costRate: 40, costedVia: 'line', suppliers: ['Northwind Print'], supplierBasis: 'Signed' });
    expect(row(l1, 'PRN-002').costedVia).toBe('venue');

    // Changing who gets the work: a split on the line.
    const made = onLine.json();
    const half = [{ supplierId: id('Northwind Print'), share: 0.5 }, { supplierId: id('Harbour Graphics'), share: 0.5 }];
    expect((await send('PATCH', url(`/supplier-assignments/${made.id}`), { suppliers: half, version: made.version + 1 })).statusCode).toBe(409);
    const changed = await send('PATCH', url(`/supplier-assignments/${made.id}`), { suppliers: half, version: made.version });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(row(await line(send, 'L-001'), 'PRN-001')).toMatchObject({ costRate: 42, costedVia: 'line' });

    // Removing both puts the line back where it was.
    expect((await send('DELETE', url(`/supplier-assignments/${made.id}`), { reason: 'Test over', version: changed.json().version })).statusCode).toBe(200);
    expect((await send('DELETE', url(`/supplier-assignments/${atVenue.json().id}`), { reason: 'Test over', version: atVenue.json().version })).statusCode).toBe(200);
    const after = await line(send, 'L-001');
    expect(after.rateCardCost).toBeCloseTo(before.rateCardCost, 6);
    expect((await attention(send)).suppliersWithoutQuote).toEqual([]);
    expect(await assignments(send)).toHaveLength(1);
  });

  it('cost an item with several quotes and nobody assigned at its dearest quote, flagged until someone is', async () => {
    const send = await finance();
    const [split] = await assignments(send);
    expect((await send('DELETE', url(`/supplier-assignments/${split.id}`), { reason: 'To show the fallback', version: split.version })).statusCode).toBe(200);
    expect(await item(send, 'PRN-001')).toMatchObject({ supplierRate: 44, costedVia: 'dearest', costedFrom: ['Harbour Graphics'], check: SUPPLY_UNASSIGNED });
    expect(row(await line(send, 'L-001'), 'PRN-001')).toMatchObject({ costRate: 44, costedVia: 'dearest', supplyFlag: SUPPLY_UNASSIGNED });
    expect((await attention(send)).suppliersUnassigned).toEqual(['PRN-001']);

    // Assigning everything in the program to one supplier settles it, and items that supplier has not quoted fall back, flagged.
    const suppliers = (await send('GET', url('/suppliers'))).json() as any[];
    const northwind = suppliers.find((s) => s.name === 'Northwind Print');
    const all = await send('POST', url('/supplier-assignments'), { suppliers: [{ supplierId: northwind.id, share: 1 }] });
    expect(all.statusCode, all.body).toBe(201);
    expect(all.json()).toMatchObject({ place: 'program', cover: 'everything' });
    expect(await item(send, 'PRN-001')).toMatchObject({ supplierRate: 40, costedVia: 'program', check: 'OK' });
    expect((await attention(send)).suppliersUnassigned).toEqual([]);
    expect((await attention(send)).suppliersWithoutQuote).toEqual(expect.arrayContaining(['LAB-INST', 'EQP-LIFT']));

    // An assignment for the item wins over one for everything, at the same place.
    const forItem = await send('POST', url('/supplier-assignments'), { itemId: split.item.id, suppliers: split.suppliers.map((s: any) => ({ supplierId: s.supplierId, share: s.share })) });
    expect(forItem.statusCode, forItem.body).toBe(201);
    expect(await item(send, 'PRN-001')).toMatchObject({ supplierRate: 41.6, costedVia: 'program' });
    expect((await send('DELETE', url(`/supplier-assignments/${all.json().id}`), { reason: 'Test over', version: all.json().version })).statusCode).toBe(200);
    expect((await attention(send)).suppliersWithoutQuote).toEqual([]);
  });

  it('are checked: shares that add up to 100%, one per place and cover, a rate-card line, nobody retired', async () => {
    const send = await finance();
    const suppliers = (await send('GET', url('/suppliers'))).json() as any[];
    const id = (name: string) => suppliers.find((s) => s.name === name).id;
    const arena = await venue(send, 'North Arena');
    const l1 = await line(send, 'L-001');
    const post = (body: unknown) => send('POST', url('/supplier-assignments'), body);
    const one = [{ supplierId: id('Crewline'), share: 1 }];

    expect((await post({ suppliers: [] })).json().error).toMatch(/at least one supplier/);
    expect((await post({ suppliers: [{ supplierId: id('Crewline'), share: 0.5 }, { supplierId: id('Liftco'), share: 0.4 }] })).json().error).toMatch(/add up to 90%/);
    expect((await post({ suppliers: [{ supplierId: id('Crewline'), share: 0.5 }, { supplierId: id('Crewline'), share: 0.5 }] })).json().error).toMatch(/named once/);
    expect((await post({ suppliers: [{ supplierId: id('Crewline'), share: 1 }, { supplierId: id('Liftco'), share: 0 }] })).json().error).toMatch(/above 0%/);
    expect((await post({ venueId: arena.id, lineId: l1.id, suppliers: one })).json().error).toMatch(/a venue or to a line, not both/);
    expect((await post({ itemId: (await item(send, 'PRN-002')).id, disciplineId: await ctx.listId('discipline', 'Print'), suppliers: one })).json().error).toMatch(/an item or a discipline, not both/);
    expect((await post({ venueId: ctx.programId, suppliers: one })).statusCode).toBe(404);

    // One assignment for each place and cover.
    const labor = await ctx.listId('discipline', 'Labor');
    const first = await post({ venueId: arena.id, disciplineId: labor, suppliers: one });
    expect(first.statusCode, first.body).toBe(201);
    const again = await post({ venueId: arena.id, disciplineId: labor, suppliers: one });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/already an assignment/);
    await expect(
      ctx.client.query(`insert into supplier_assignments (program_id, venue_id, discipline_id) values ($1, $2, $3)`, [ctx.programId, arena.id, labor]),
    ).rejects.toThrow(/supplier_assignments_one_live/);

    // Only a rate-card line has rows to cost.
    const director = await ctx.as('director@example.com');
    const fixed = await director('POST', url('/lines'), { ...(await ctx.lineBody({ venueId: arena.id, workstream: 'Assignments', category: 'Assignments', model: 'Fixed' })), description: 'Fixed for the test' });
    expect(fixed.statusCode, fixed.body).toBe(201);
    expect((await post({ lineId: fixed.json().id, suppliers: one })).json().error).toMatch(/Fixed line/);

    // A retired supplier is not offered for new work, and stays on the assignments it has.
    const crew = suppliers.find((s) => s.name === 'Crewline');
    const retired = await send('POST', url(`/suppliers/${crew.id}/retire`), { retired: true, version: crew.version });
    expect(retired.statusCode).toBe(200);
    expect((await post({ venueId: arena.id, suppliers: one })).json().error).toMatch(/Crewline is retired/);
    const kept = (await assignments(send)).find((a) => a.id === first.json().id);
    expect(kept.suppliers[0]).toMatchObject({ supplier: 'Crewline', retired: true });
    expect((await send('PATCH', url(`/supplier-assignments/${kept.id}`), { suppliers: one, version: kept.version })).statusCode).toBe(200);
    expect((await send('POST', url(`/suppliers/${crew.id}/retire`), { retired: false, version: retired.json().version })).statusCode).toBe(200);
  });

  it('are read by people who see costs and changed by people who maintain the catalog', async () => {
    const install = await ctx.as('install@example.com');
    expect((await install('GET', url('/supplier-assignments'))).statusCode).toBe(403);
    const steering = await ctx.as('steering@example.com');
    expect((await steering('GET', url('/supplier-assignments'))).statusCode).toBe(200);
    const send = await finance();
    const crew = ((await send('GET', url('/suppliers'))).json() as any[]).find((s) => s.name === 'Crewline');
    expect((await steering('POST', url('/supplier-assignments'), { suppliers: [{ supplierId: crew.id, share: 1 }] })).statusCode).toBe(403);
  });

  it('hold what they link to: a supplier, an item and a discipline with an assignment are not deleted, and a line takes its own with it', async () => {
    const send = await finance();
    const admin = await ctx.as('admin@example.com');
    const director = await ctx.as('director@example.com');
    const unitId = await ctx.listId('unit', 'each');
    const disc = (await admin('POST', url('/reference'), { list: 'discipline', value: 'Assigned discipline' })).json();
    const sup = (await send('POST', url('/suppliers'), { name: 'Assigned Supply' })).json();
    const made = (await send('POST', url('/catalog'), { code: 'ASG-001', description: 'Assigned item', unitId, disciplineId: disc.id })).json();
    const one = [{ supplierId: sup.id, share: 1 }];
    const forItem = await send('POST', url('/supplier-assignments'), { itemId: made.id, suppliers: one });
    expect(forItem.statusCode, forItem.body).toBe(201);
    // The supplier has no quote for the item yet, which the assignment says where it is made.
    expect(forItem.json().withoutQuote).toEqual(['Assigned Supply']);
    const forDiscipline = await send('POST', url('/supplier-assignments'), { disciplineId: disc.id, suppliers: one });
    expect(forDiscipline.statusCode, forDiscipline.body).toBe(201);

    const supplier = ((await send('GET', url('/suppliers'))).json() as any[]).find((s) => s.id === sup.id);
    expect(supplier).toMatchObject({ assignments: 2, quotes: 0, orders: 0 });
    const noSupplier = await send('DELETE', url(`/suppliers/${sup.id}`), { reason: 'Not needed', version: supplier.version });
    expect(noSupplier.statusCode).toBe(409);
    expect(noSupplier.json().error).toMatch(/2 supplier assignments/);
    const it1 = await item(send, 'ASG-001');
    expect(it1.usedBy).toMatch(/1 supplier assignment/);
    expect((await send('DELETE', url(`/catalog/${made.id}`), { reason: 'Not needed', version: it1.version })).statusCode).toBe(409);
    const value = ((await admin('GET', url('/reference?list=discipline&usage=1'))).json() as any[]).find((r) => r.id === disc.id);
    expect(value.usedBy).toMatch(/supplier assignment/);
    expect((await admin('DELETE', url(`/reference/${disc.id}`), { reason: 'Not needed', version: value.version })).statusCode).toBe(409);

    // A line's own assignments go when the line is deleted.
    const arena = await venue(send, 'North Arena');
    const spare = (await director('POST', url('/lines'), { ...(await ctx.lineBody({ venueId: arena.id, workstream: 'Assignments', category: 'Assignments' })), description: 'Spare for the test' })).json();
    const onLine = await send('POST', url('/supplier-assignments'), { lineId: spare.id, suppliers: one });
    expect(onLine.statusCode, onLine.body).toBe(201);
    expect((await director('DELETE', url(`/lines/${spare.id}`), { reason: 'Test over', version: spare.version })).statusCode).toBe(200);
    expect((await assignments(send)).some((a) => a.id === onLine.json().id)).toBe(false);
    const stored = (await ctx.client.query<{ deleted_at: Date | null; delete_reason: string }>(`select deleted_at, delete_reason from supplier_assignments where id = $1`, [onLine.json().id])).rows[0]!;
    expect(stored.deleted_at).not.toBeNull();
    expect(stored.delete_reason).toMatch(/Line deleted/);
  });

  it('do not bind a purchase order: one placed with another supplier shows as a note on the line', async () => {
    const send = await finance();
    const l1 = await line(send, 'L-001');
    expect(l1.orderNotes).toEqual([]);
    const liftco = await ctx.supplierId('Liftco');
    const northwind = await ctx.supplierId('Northwind Print');
    expect((await send('POST', url('/purchase-orders'), { poNumber: 'ASG-PO-1', supplierId: northwind, lineId: l1.id, amount: 100 })).statusCode).toBe(201);
    expect((await line(send, 'L-001')).orderNotes).toEqual([]);
    const other = await send('POST', url('/purchase-orders'), { poNumber: 'ASG-PO-2', supplierId: liftco, lineId: l1.id, amount: 100 });
    expect(other.statusCode, other.body).toBe(201);
    const notes = (await line(send, 'L-001')).orderNotes;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/Purchase order ASG-PO-2 is with Liftco/);
    expect(notes[0]).toMatch(/Harbour Graphics and Northwind Print/);
    // People who do not see costs do not see suppliers.
    const install = await ctx.as('install@example.com');
    const theirs = (await install('GET', url(`/lines/${l1.id}`))).json();
    expect(theirs.orderNotes).toBeUndefined();
    expect(theirs.rows[0].suppliers).toBeUndefined();
  });
});

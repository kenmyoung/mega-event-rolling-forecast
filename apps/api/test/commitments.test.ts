import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../src/db/client.js';
import { loadCommitmentData } from '../src/forecast/commitments-data.js';
import { loadRiskData } from '../src/forecast/risks-data.js';
import { loadForecastData } from '../src/forecast/lines-data.js';
import { parseAmount, parseDate, planRecords } from '../src/imports/records.js';
import { readCsv } from '../src/imports/csv.js';
import { loadRateData } from '../src/rates/book.js';
import { createReferenceProgram, setup, storable } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

async function lineByCode(code: string) {
  const director = await ctx.as('director@example.com');
  return (await director('GET', url('/lines'))).json().find((l: any) => l.code === code);
}

/** A supplier record with this name, added if the program lacks it. */
async function supplier(name: string) {
  const finance = await ctx.as('finance@example.com');
  const have = (await finance('GET', url('/suppliers'))).json().find((x: any) => x.name === name);
  if (have) return have;
  const made = await finance('POST', url('/suppliers'), { name });
  expect(made.statusCode, made.body).toBe(201);
  return made.json();
}

/** An Expense line on the program-wide venue, made once. */
let expenseLineMade: { id: string; code: string } | null = null;
async function expenseLine() {
  if (expenseLineMade) return expenseLineMade;
  const director = await ctx.as('director@example.com');
  const { workstreamId } = (await director('GET', url('/lines'))).json()[0];
  const res = await director('POST', url('/lines'), { workstreamId, expenseCategoryId: await ctx.listId('expense_category', 'Freight'), model: 'Expense', startMonth: '2029-04', endMonth: '2029-09' });
  expect(res.statusCode, res.body).toBe(201);
  return (expenseLineMade = res.json() as { id: string; code: string });
}

/** Uploads a CSV as a record import and returns the response body. */
async function uploadCsv(kind: string, csv: string, email = 'finance@example.com') {
  const value = await ctx.cookie(email);
  return ctx.app.inject({
    method: 'POST', url: url(`/imports/records?kind=${kind}&fileName=${kind}.csv`), payload: Buffer.from(csv),
    headers: { 'content-type': 'text/csv' }, cookies: { rf_session: value },
  });
}

describe('reading finance files', () => {
  it('parses CSV with quotes, commas and blank lines', () => {
    const [sheet] = readCsv(Buffer.from('﻿PO,Supplier,Value\r\n"PO-1","Acme, Inc.",1250\n"PO-2","Say ""hi""", "(300)"\n\n'), 'x.csv');
    expect(sheet!.rows).toEqual([['PO', 'Supplier', 'Value'], ['PO-1', 'Acme, Inc.', '1250'], ['PO-2', 'Say "hi"', '(300)']]);
  });
  it('reads amounts and dates in common export forms', () => {
    expect([parseAmount('1,250.50'), parseAmount('$1,250'), parseAmount('(300)'), parseAmount(42), parseAmount('n/a')]).toEqual([1250.5, 1250, -300, 42, null]);
    expect([parseDate('2030-04-01'), parseDate('2030-04-01T00:00:00Z'), parseDate(47574), parseDate(null), parseDate('04/05/2030')]).toEqual(['2030-04-01', '2030-04-01', '2030-04-01', null, undefined]);
  });
});

describe('purchase orders and invoices by hand', () => {
  it('keeps them from venue roles and area managers can only read', async () => {
    const cluster = await ctx.as('cluster@example.com');
    for (const path of ['/commitments', '/purchase-orders']) expect((await cluster('GET', url(path))).statusCode, path).toBe(403);
    const production = await ctx.as('production@example.com');
    expect((await production('GET', url('/purchase-orders'))).statusCode).toBe(200);
    const line = await lineByCode('L-001');
    expect((await production('POST', url('/purchase-orders'), { poNumber: 'X-1', lineId: line.id, amount: 1 })).statusCode).toBe(403);
    // Venue roles never see commitment figures on lines either.
    const lines = (await cluster('GET', url('/lines'))).json();
    for (const l of lines) for (const k of ['committedCost', 'supplierInvoiced', 'budgetApproved', 'sellValueCovered']) expect(l).not.toHaveProperty(k);
  });

  it('records a PO for a supplier record, with its invoices, and feeds the line', async () => {
    const finance = await ctx.as('finance@example.com');
    const line = await lineByCode('L-002');
    const costBefore = line.costEac;
    const [print, rental] = [await supplier('Hand Print Co'), await supplier('Hand Rental')];
    // A purchase order needs a supplier, picked from the supplier records.
    expect((await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T1', lineId: line.id, amount: 1000 })).statusCode).toBe(400);
    expect((await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T1', supplierId: line.id, lineId: line.id, amount: 1000 })).json().error).toBe('Unknown supplier');
    const po = await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T1', supplierId: print.id, description: 'Fence scrim, first run', lineId: line.id, amount: 1000, sellValueCovered: 1500 });
    expect(po.statusCode, po.body).toBe(201);
    expect(po.json()).toMatchObject({ supplierId: print.id, supplier: 'Hand Print Co', supplierRetired: false, description: 'Fence scrim, first run', status: 'Open' });
    const { id, version } = po.json();
    // PO numbers are compared ignoring capitals and end spaces.
    const again = await finance('POST', url('/purchase-orders'), { poNumber: ' po-t1 ', supplierId: print.id, lineId: line.id, amount: 5 });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/already a purchase order numbered PO-T1/);
    expect((await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T2', supplierId: print.id, lineId: '00000000-0000-0000-0000-000000000000', amount: 5 })).statusCode).toBe(400);

    expect((await finance('POST', url(`/purchase-orders/${id}/invoices`), { invoiceNumber: 'INV-1', amount: 700 })).statusCode).toBe(201);
    expect((await finance('POST', url(`/purchase-orders/${id}/invoices`), { invoiceNumber: 'INV-2', amount: 450 })).statusCode).toBe(201);
    expect((await finance('POST', url(`/purchase-orders/${id}/invoices`), { invoiceNumber: 'inv-1', amount: 1 })).json().error).toMatch(/already on this purchase order/);
    const detail = (await finance('GET', url(`/purchase-orders/${id}`))).json();
    expect(detail).toMatchObject({ invoiced: 1150, remaining: -150, overInvoiced: true, lineCode: 'L-002' });
    expect(detail.invoices.map((i: any) => i.invoiceNumber)).toEqual(['INV-1', 'INV-2']);

    // One supplier's invoice number is entered once, whichever of its orders it is on. Another supplier can use the same number.
    const second = (await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T2', supplierId: print.id, lineId: line.id, amount: 10 })).json();
    const clash = await finance('POST', url(`/purchase-orders/${second.id}/invoices`), { invoiceNumber: 'Inv-1', amount: 1 });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toMatch(/Invoice INV-1 is already on PO-T1, another order for Hand Print Co/);
    const other = (await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T3', supplierId: rental.id, lineId: line.id, amount: 10 })).json();
    expect((await finance('POST', url(`/purchase-orders/${other.id}/invoices`), { invoiceNumber: 'INV-1', amount: 1 })).statusCode).toBe(201);
    // An order cannot move to a supplier that already has one of its invoice numbers.
    expect((await finance('PATCH', url(`/purchase-orders/${other.id}`), { supplierId: print.id, version: other.version })).json().error).toMatch(/already on PO-T1/);

    const after = await lineByCode('L-002');
    expect(after).toMatchObject({ committedCost: 1150 + 10 + 10, supplierInvoiced: 1151, sellValueCovered: 1500 });
    expect(after.costEac).not.toBe(costBefore);

    // A PO number can be corrected, but not to one the program has.
    expect((await finance('PATCH', url(`/purchase-orders/${second.id}`), { poNumber: 'po-t1', version: second.version })).statusCode).toBe(409);
    const renamed = await finance('PATCH', url(`/purchase-orders/${second.id}`), { poNumber: 'PO-T2A', version: second.version });
    expect(renamed.json()).toMatchObject({ poNumber: 'PO-T2A', supplier: 'Hand Print Co' });

    // A supplier with purchase orders is retired, not removed. A retired supplier stays on its orders and is not taken by a new one.
    const suppliers = async () => (await finance('GET', url('/suppliers'))).json();
    const listed = (await suppliers()).find((x: any) => x.id === rental.id);
    expect(listed).toMatchObject({ orders: 1, quotes: 0 });
    const refused = await finance('DELETE', url(`/suppliers/${rental.id}`), { reason: 'Not used', version: listed.version });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/used by 1 purchase order.*Retire it instead/);
    expect((await finance('POST', url(`/suppliers/${rental.id}/retire`), { retired: true, version: listed.version })).statusCode).toBe(200);
    expect((await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T4', supplierId: rental.id, lineId: line.id, amount: 5 })).json().error).toMatch(/Hand Rental is retired/);
    expect((await finance('PATCH', url(`/purchase-orders/${second.id}`), { supplierId: rental.id, version: renamed.json().version })).json().error).toMatch(/Hand Rental is retired/);
    const kept = await finance('PATCH', url(`/purchase-orders/${other.id}`), { note: 'Still theirs', version: other.version });
    expect(kept.json()).toMatchObject({ supplier: 'Hand Rental', supplierRetired: true, note: 'Still theirs' });

    // Closing the PO commits only what was invoiced; a stale version is refused.
    expect((await finance('PATCH', url(`/purchase-orders/${id}`), { status: 'Closed', version: version + 5 })).statusCode).toBe(409);
    expect((await finance('PATCH', url(`/purchase-orders/${id}`), { status: 'Closed', version })).json()).toMatchObject({ status: 'Closed', invoiced: 1150 });
    await expect(ctx.client.query(`update purchase_orders set status = 'Paid' where id = $1`, [id])).rejects.toThrow(/purchase_orders_status_listed/);

    // A PO with supplier invoices is not deleted: it is cancelled or closed, or its invoices are removed first.
    const current = (await finance('GET', url(`/purchase-orders/${id}`))).json();
    const blocked = await finance('DELETE', url(`/purchase-orders/${id}`), { reason: 'Raised in error', version: current.version });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe('PO-T1 has 2 supplier invoices. Cancel or close the order instead, or remove its invoices first.');
    for (const i of current.invoices) expect((await finance('DELETE', url(`/purchase-orders/${id}/invoices/${i.id}`), { reason: 'Raised in error', version: i.version })).statusCode).toBe(200);
    expect((await finance('DELETE', url(`/purchase-orders/${id}`), { reason: 'Raised in error', version: current.version })).statusCode).toBe(200);
    expect((await lineByCode('L-002')).committedCost).toBe(20);
    const director = await ctx.as('director@example.com');
    const audit = (await director('GET', url('/audit?entity=purchase_order'))).json().filter((a: any) => a.entityId === id);
    expect(audit.map((a: any) => a.action)).toEqual(['delete', 'update', 'create']);
  });

  it('covers no revenue with a PO on an Expense line', async () => {
    const finance = await ctx.as('finance@example.com');
    const expense = await expenseLine();
    const print = await supplier('Hand Print Co');
    const po = await finance('POST', url('/purchase-orders'), { poNumber: 'PO-X1', supplierId: print.id, lineId: expense.id, amount: 300, sellValueCovered: 900 });
    expect(po.json()).toMatchObject({ sellValueCovered: 0, lineCode: expense.code });
    expect((await finance('PATCH', url(`/purchase-orders/${po.json().id}`), { sellValueCovered: 500, version: po.json().version })).json().sellValueCovered).toBe(0);
  });

  it('gives an order from before suppliers were linked a supplier with its first edit', async () => {
    const finance = await ctx.as('finance@example.com');
    const line = await lineByCode('L-002');
    const [old] = (await ctx.client.query<{ id: string }>(`insert into purchase_orders (program_id, po_number, line_id, status, amount) values ($1, 'PO-OLD', $2, 'Open', 40) returning id`, [ctx.programId, line.id])).rows;
    const listed = (await finance('GET', url('/purchase-orders'))).json().find((p: any) => p.id === old!.id);
    expect(listed).toMatchObject({ supplierId: null, supplier: '' });
    expect((await finance('PATCH', url(`/purchase-orders/${old!.id}`), { note: 'Checked', version: listed.version })).json().error).toBe('Pick a supplier for this purchase order.');
    const print = await supplier('Hand Print Co');
    expect((await finance('PATCH', url(`/purchase-orders/${old!.id}`), { supplierId: print.id, version: listed.version })).json()).toMatchObject({ supplier: 'Hand Print Co' });
  });

  it('records client invoices on lines that earn revenue, and they never set a line’s revenue', async () => {
    const finance = await ctx.as('finance@example.com');
    const line = await lineByCode('L-003');
    // The only client record is an invoice: a budget, a contract or a change order is not entered.
    const res = await finance('POST', url('/commitments'), { reference: 'CC-T1', lineId: line.id, amount: 25000 });
    expect(res.statusCode).toBe(201);
    expect(res.json()).not.toHaveProperty('type');
    for (const type of ['Budget Approved', 'Fixed Contract', 'CO Approved', 'CO Pending', 'Handshake']) {
      expect((await finance('POST', url('/commitments'), { reference: 'CC-T2', lineId: line.id, type, amount: 1 })).statusCode, type).toBe(400);
    }
    await expect(ctx.client.query(`update client_commitments set type = 'Fixed Contract' where id = $1`, [res.json().id])).rejects.toThrow(/client_commitments_invoice_only/);
    // References are compared ignoring capitals and end spaces.
    expect((await finance('POST', url('/commitments'), { reference: ' cc-t1', lineId: line.id, amount: 1 })).json().error).toMatch(/already a client invoice numbered CC-T1/);
    // An Expense line earns no revenue, so it takes no client invoice, new or moved.
    const expense = await expenseLine();
    expect((await finance('POST', url('/commitments'), { reference: 'CC-T3', lineId: expense.id, amount: 1 })).json().error).toMatch(/is an Expense line, which earns no revenue/);
    expect((await finance('PATCH', url(`/commitments/${res.json().id}`), { lineId: expense.id, version: res.json().version })).statusCode).toBe(400);
    // What is invoiced shows on the line, and its revenue stays what its quantities make it.
    expect(await lineByCode('L-003')).toMatchObject({ clientInvoiced: 25000, revenueEac: line.revenueEac, revenueBasis: 'Rate card' });
    const c = res.json();
    expect((await finance('PATCH', url(`/commitments/${c.id}`), { amount: 26000, version: c.version })).json()).toMatchObject({ amount: 26000, lineCode: 'L-003' });
    expect((await finance('GET', url(`/commitments?lineId=${line.id}`))).json()).toHaveLength(1);
    expect((await finance('DELETE', url(`/commitments/${c.id}`), { reason: 'Superseded', version: c.version + 1 })).statusCode).toBe(200);
    expect((await lineByCode('L-003')).clientInvoiced).toBe(0);
  });

  it('flags a line the client has been invoiced more on than it is worth, without changing its figures', async () => {
    const finance = await ctx.as('finance@example.com');
    const director = await ctx.as('director@example.com');
    const line = (await director('GET', url('/lines'))).json().find((l: any) => l.check === 'OK' && l.model !== 'Expense' && l.revenueEac > 0 && !l.clientInvoiced);
    const attention = async () => (await director('GET', url('/cockpit'))).json().attention;
    const before = await attention();
    const res = await finance('POST', url('/commitments'), { reference: 'CC-OVER', lineId: line.id, amount: line.revenueEac + 100 });
    expect(res.statusCode).toBe(201);
    const flagged = await lineByCode(line.code);
    expect(flagged).toMatchObject({ check: 'Client invoiced above revenue', revenueEac: line.revenueEac, costEac: line.costEac, clientInvoiced: line.revenueEac + 100 });
    const after = await attention();
    expect(after.linesInvoicedAboveRevenue).toBe(before.linesInvoicedAboveRevenue + 1);
    expect(after.flaggedLines).toContainEqual({ code: line.code, check: 'Client invoiced above revenue' });
    // A line with client invoices cannot become an Expense line.
    expect((await finance('DELETE', url(`/commitments/${res.json().id}`), { reason: 'Test over', version: res.json().version })).statusCode).toBe(200);
    expect((await lineByCode(line.code)).check).toBe('OK');
  });
});

describe('importing finance-system exports', () => {
  const poMapping = { sheet: 'CSV', headerRow: 1, columns: { poNumber: 'A', supplier: 'B', line: 'C', amount: 'D', status: 'E', sellValueCovered: 'F', issuedOn: 'G' } };

  it('is for finance and the director only', async () => {
    const res = await uploadCsv('purchase_orders', 'PO\nX', 'production@example.com');
    expect(res.statusCode).toBe(403);
    expect((await uploadCsv('nonsense', 'PO\nX')).statusCode).toBe(400);
    const production = await ctx.as('production@example.com');
    // Area managers import expense-line cost rows, so they see that kind of import only.
    const seen = await production('GET', url('/imports'));
    expect(seen.statusCode).toBe(200);
    expect(seen.json().every((i: any) => i.kind === 'expense_rows')).toBe(true);
    const install = await ctx.as('install@example.com');
    expect((await install('GET', url('/imports'))).statusCode).toBe(403);
  });

  it('previews purchase orders with a load log and blocks commit on errors', async () => {
    const csv = [
      'PO Number,Vendor,Line,Value,Status,Sell covered,Issued',
      'PO-I1,Sample Print Co,L-001,"12,000.00",Open,20000,2030-01-15',
      'PO-I2,Sample Print Co,L-999,500,Open,0,',
      'PO-I3,Sample Rental,L-004,abc,open,0,',
      'PO-I4,Sample Rental,L-004,800,Pending,0,',
      'PO-I1,Sample Print Co,L-001,12000,Open,20000,',
      'PO-I5,Sample Rental,L-004,900,closed,0,15/01/2030',
      ',,,,,,',
    ].join('\n');
    const upload = await uploadCsv('purchase_orders', csv);
    expect(upload.statusCode).toBe(201);
    const up = upload.json();
    expect(up.sheets[0].columns.map((c: any) => c.heading)).toContain('Vendor');
    expect(up.fields.map((f: any) => f.field)).toContain('sellValueCovered');

    const finance = await ctx.as('finance@example.com');
    expect((await finance('POST', url(`/imports/${up.id}/preview`), { ...poMapping, columns: { ...poMapping.columns, colour: 'H' } })).json().log[0].message).toMatch(/'colour' is not a field/);
    const preview = (await finance('POST', url(`/imports/${up.id}/preview`), poMapping)).json();
    expect(preview.summary).toMatchObject({ rowsRead: 6, created: 1, skipped: 5, errors: 5 });
    // The preview lists each supplier the load would add, so a typing slip is seen first. Rows with errors add none.
    expect(preview.newSuppliers).toEqual(['Sample Print Co']);
    expect(preview.log.find((l: any) => l.type === 'new_supplier').message).toBe('Sample Print Co is not in Suppliers. Loading adds it as a supplier.');
    const messages = preview.log.map((l: any) => l.message).join('\n');
    expect(messages).toMatch(/L-999 does not exist/);
    expect(messages).toMatch(/'abc' is not a number/);
    expect(messages).toMatch(/'Pending' is not one of Open, Closed, Cancelled/);
    expect(messages).toMatch(/PO-I1 appears twice/);
    expect(messages).toMatch(/'15\/01\/2030' is not a date/);
    expect((await finance('POST', url(`/imports/${up.id}/commit`), { version: preview.version })).statusCode).toBe(422);
    expect((await finance('POST', url(`/imports/${up.id}/discard`), {})).statusCode).toBe(200);
  });

  it('creates, then updates only what changed, and refuses a stale preview', async () => {
    const finance = await ctx.as('finance@example.com');
    const csv = (amountI2: string) => ['PO Number,Vendor,Line,Value,Status,Sell covered,Issued', 'PO-I1,Sample Print Co,L-001,12000,Open,20000,2030-01-15', `PO-I2,Sample Rental,L-004,${amountI2},Open,1500,`].join('\n');
    const first = (await uploadCsv('purchase_orders', csv('1000'))).json();
    const p1 = (await finance('POST', url(`/imports/${first.id}/preview`), poMapping)).json();
    expect(p1.summary).toMatchObject({ created: 2, updated: 0, errors: 0, total: 13000 });
    expect(p1.newSuppliers).toEqual(['Sample Print Co', 'Sample Rental']);
    expect((await finance('POST', url(`/imports/${first.id}/commit`), { version: p1.version })).json()).toMatchObject({ status: 'committed' });
    expect((await lineByCode('L-001')).committedCost).toBe(12000);
    // The load added the two suppliers as records, each with its own audit entry, and linked the orders to them.
    const added = (await finance('GET', url('/suppliers'))).json().filter((x: any) => x.name.startsWith('Sample '));
    expect(added.map((x: any) => [x.name, x.orders])).toEqual([['Sample Print Co', 1], ['Sample Rental', 1]]);
    const loaded = (await finance('GET', url('/purchase-orders'))).json().find((x: any) => x.poNumber === 'PO-I1');
    expect(loaded).toMatchObject({ supplier: 'Sample Print Co', supplierId: added[0].id });
    const trail = (await (await ctx.as('director@example.com'))('GET', url('/audit?entity=supplier'))).json();
    expect(trail.filter((a: any) => a.action === 'create' && added.some((x: any) => x.id === a.entityId))).toHaveLength(2);
    expect((await (await ctx.as('director@example.com'))('GET', url('/audit?entity=record_import'))).json()[0].after.suppliersAdded).toEqual(['Sample Print Co', 'Sample Rental']);

    // A file that spells a number or a supplier with other capitals matches what the program has.
    const loose = (await uploadCsv('purchase_orders', ['PO Number,Vendor,Line,Value,Status,Sell covered,Issued', ' po-i1 ,SAMPLE PRINT CO,L-001,12000,Open,20000,2030-01-15'].join('\n'))).json();
    const pl = (await finance('POST', url(`/imports/${loose.id}/preview`), poMapping)).json();
    expect(pl.summary).toMatchObject({ created: 0, updated: 0, unchanged: 1, errors: 0 });
    expect(pl.newSuppliers).toEqual([]);
    await finance('POST', url(`/imports/${loose.id}/discard`), {});

    // The same file again changes nothing; the mapping is suggested from last time.
    const again = (await uploadCsv('purchase_orders', csv('1000'))).json();
    expect(again.suggestedMapping).toMatchObject({ kind: 'purchase_orders', columns: poMapping.columns });
    // Reopening an upload gives the screen what it needs to resume: sheets, fields and the suggested mapping.
    const reopened = (await finance('GET', url(`/imports/${again.id}`))).json();
    expect(reopened).toMatchObject({ status: 'uploaded', mapping: { columns: poMapping.columns }, sheets: [{ name: 'CSV', headerRow: 1 }] });
    expect(reopened.fields.map((f: any) => f.field)).toContain('poNumber');
    expect((await finance('POST', url(`/imports/${again.id}/preview`), again.suggestedMapping)).json().summary).toMatchObject({ created: 0, updated: 0, unchanged: 2 });

    // A changed value updates that PO only.
    const changed = (await uploadCsv('purchase_orders', csv('"1,100"'))).json();
    const p2 = (await finance('POST', url(`/imports/${changed.id}/preview`), poMapping)).json();
    expect(p2.summary).toMatchObject({ updated: 1, unchanged: 1 });
    expect(p2.log.find((l: any) => l.type === 'changed').message).toBe('PO-I2: amount 1000 → 1100');
    // A previewed import still carries its sheets and the mapping used.
    expect((await finance('GET', url(`/imports/${changed.id}`))).json()).toMatchObject({ status: 'previewed', mapping: { columns: poMapping.columns }, sheets: [{ name: 'CSV' }], log: expect.any(Array) });

    // Someone edits PO-I2 by hand after the preview: commit is refused.
    const po = (await finance('GET', url('/purchase-orders'))).json().find((p: any) => p.poNumber === 'PO-I2');
    await finance('PATCH', url(`/purchase-orders/${po.id}`), { note: 'Checked', version: po.version });
    expect((await finance('POST', url(`/imports/${changed.id}/commit`), { version: p2.version })).statusCode).toBe(200);
    // (A note is not in the file, so the plan is unchanged and commit goes ahead.)
    const p3 = (await uploadCsv('purchase_orders', csv('1200'))).json();
    const prev3 = (await finance('POST', url(`/imports/${p3.id}/preview`), poMapping)).json();
    const latest = (await finance('GET', url('/purchase-orders'))).json().find((p: any) => p.poNumber === 'PO-I2');
    await finance('PATCH', url(`/purchase-orders/${latest.id}`), { amount: 1150, version: latest.version });
    expect((await finance('POST', url(`/imports/${p3.id}/commit`), { version: prev3.version })).statusCode).toBe(409);
    const final = (await finance('GET', url('/purchase-orders'))).json().find((p: any) => p.poNumber === 'PO-I2');
    expect(final).toMatchObject({ amount: 1150, note: 'Checked' });
  });

  it('needs a supplier on a new order, refuses a retired one and holds rows back from someone who cannot add suppliers', async () => {
    const sheets = readCsv(Buffer.from(['PO,Supplier,Line,Value,What', 'P-1,New Vendor,L-001,10,Banners', 'P-2,,L-001,10,', 'P-3,Old Vendor,L-001,10,', 'P-4,old vendor,L-001,11,', 'P-5,Known,L-001,10,' + 'x'.repeat(121)].join('\n')), 'po.csv');
    const mapping = { kind: 'purchase_orders' as const, sheet: sheets[0]!.name, headerRow: 1, columns: { poNumber: 'A', supplier: 'B', line: 'C', amount: 'D', description: 'E' }, defaults: {}, note: '' };
    const existing = new Map([['p-4', { id: 'x', version: 1, fields: { poNumber: 'P-4', line: 'L-001', amount: 10, supplier: 'Old Vendor', description: '', status: 'Open', sellValueCovered: 0, issuedOn: null, note: '' } }]]);
    const suppliers = new Map([['old vendor', { id: 's1', name: 'Old Vendor', retired: true }], ['known', { id: 's2', name: 'Known', retired: false }]]);
    const current = { lines: new Map([['l-001', { id: 'l1', code: 'L-001' }]]), existing, pos: new Map(), suppliers };
    const held = planRecords(sheets, mapping, { ...current, maySuppliers: false });
    expect(held.log.map((l) => [l.level, l.message])).toEqual([
      ['warning', 'P-1: New Vendor is not in Suppliers, and adding a supplier needs the right to maintain the catalog. This row is held back.'],
      ['error', 'P-2: a new purchase order needs a supplier'],
      ['error', 'P-3: Old Vendor is retired. Restore it on Suppliers to use it on a purchase order.'],
      // An order that already has the retired supplier keeps it, and its other fields still load.
      ['info', 'P-4: amount 10 → 11'],
      ['error', "P-5: 'description' is longer than 120 characters"],
    ]);
    expect(held.newSuppliers).toEqual([]);
    expect(held.records.map((r) => [r.key, r.action])).toEqual([['P-4', 'update']]);
    const allowed = planRecords(sheets, mapping, { ...current, maySuppliers: true });
    expect(allowed.newSuppliers).toEqual(['New Vendor']);
    expect(allowed.records.map((r) => [r.key, r.action, r.fields.supplier])).toEqual([['P-1', 'create', 'New Vendor'], ['P-4', 'update', 'Old Vendor']]);
    expect(allowed.records[0]!.fields.description).toBe('Banners');
  });

  it('imports invoices against POs and warns on over-invoicing', async () => {
    const finance = await ctx.as('finance@example.com');
    const csv = ['Invoice,PO,Amount,Date', 'SI-1,PO-I1,8000,2030-02-01', 'SI-2,PO-I1,"5,000",2030-03-01', 'SI-3,PO-NOPE,10,'].join('\n');
    const up = (await uploadCsv('supplier_invoices', csv)).json();
    const mapping = { sheet: 'CSV', headerRow: 1, columns: { invoiceNumber: 'A', poNumber: 'B', amount: 'C', invoicedOn: 'D' } };
    const preview = (await finance('POST', url(`/imports/${up.id}/preview`), mapping)).json();
    expect(preview.summary).toMatchObject({ created: 2, errors: 1, warnings: 1 });
    expect(preview.log.map((l: any) => l.message)).toEqual(expect.arrayContaining(['SI-3: purchase order PO-NOPE does not exist', 'PO-I1 is invoiced 13,000 against a PO value of 12,000']));

    const fixed = (await uploadCsv('supplier_invoices', csv.split('\n').slice(0, 3).join('\n'))).json();
    const p = (await finance('POST', url(`/imports/${fixed.id}/preview`), mapping)).json();
    expect(p.summary).toMatchObject({ created: 2, errors: 0, warnings: 1 });
    expect((await finance('POST', url(`/imports/${fixed.id}/commit`), { version: p.version })).statusCode).toBe(200);
    const line = await lineByCode('L-001');
    expect(line).toMatchObject({ supplierInvoiced: 13000, committedCost: 13000 });
    const director = await ctx.as('director@example.com');
    const audit = (await director('GET', url('/audit?entity=record_import'))).json();
    expect(audit[0].after).toMatchObject({ kind: 'supplier_invoices', summary: { created: 2 } });
    expect(audit[0].after.created).toHaveLength(2);

    // One supplier's invoice number is entered once: a file cannot put it on another of the supplier's orders. Capitals do not make it new.
    const print = (await finance('GET', url('/suppliers'))).json().find((x: any) => x.name === 'Sample Print Co');
    expect((await finance('POST', url('/purchase-orders'), { poNumber: 'PO-I9', supplierId: print.id, lineId: line.id, amount: 50 })).statusCode).toBe(201);
    const dup = (await uploadCsv('supplier_invoices', ['Invoice,PO,Amount,Date', 'si-1,PO-I9,5,', 'SI-7,po-i9,5,', 'SI-7,PO-I1,5,', 'si-2,po-i1,5000,2030-03-01'].join('\n'))).json();
    const pd = (await finance('POST', url(`/imports/${dup.id}/preview`), mapping)).json();
    expect(pd.summary).toMatchObject({ created: 1, unchanged: 1, errors: 2 });
    expect(pd.log.filter((l: any) => l.level === 'error').map((l: any) => l.message)).toEqual([
      'si-1 on PO-I9: this invoice number is already on PO-I1, another order for the same supplier',
      'SI-7 on PO-I1: this invoice number is already on PO-I9, another order for the same supplier',
    ]);
    await finance('POST', url(`/imports/${dup.id}/discard`), {});
  });

  it('imports client invoices, with no type column needed', async () => {
    const finance = await ctx.as('finance@example.com');
    const up = (await uploadCsv('client_commitments', ['Ref,Line,Amount', 'CC-I1,L-004,4000', 'CC-I2,L-004,1000'].join('\n'))).json();
    const mapping = { sheet: 'CSV', headerRow: 1, columns: { reference: 'A', line: 'B', amount: 'C' } };
    const p = (await finance('POST', url(`/imports/${up.id}/preview`), mapping)).json();
    expect(p.summary).toMatchObject({ created: 2, errors: 0, total: 5000 });
    expect((await finance('POST', url(`/imports/${up.id}/commit`), { version: p.version })).statusCode).toBe(200);
    expect((await lineByCode('L-004')).clientInvoiced).toBe(5000);
    const list = (await finance('GET', url('/imports'))).json();
    expect(list.map((i: any) => i.kind)).toContain('client_commitments');

    // A layout saved when a client record had a type still loads: the column is ignored. An Expense line is refused.
    const expense = await expenseLine();
    const old = (await uploadCsv('client_commitments', ['Ref,Line,Amount,Type', 'cc-i1,L-004,4000,Fixed Contract', `CC-I3,${expense.code},10,Invoice`].join('\n'))).json();
    expect(old.fields.map((f: any) => f.field)).not.toContain('type');
    const po = (await finance('POST', url(`/imports/${old.id}/preview`), { ...mapping, columns: { ...mapping.columns, type: 'D' }, defaults: { type: 'Invoice' } })).json();
    expect(po.summary).toMatchObject({ created: 0, unchanged: 1, errors: 1 });
    expect(po.log.find((l: any) => l.level === 'error').message).toBe(`CC-I3: ${expense.code} is an Expense line, which earns no revenue. Use a Rate card or Fixed line.`);
    await finance('POST', url(`/imports/${old.id}/discard`), {});
  });
});

// Parity: the reference cases stored entirely through the database (rates,
// lines, quantities, commitments and POs with their invoices) give every line
// result the workbook gives.
const ROOT = join(__dirname, '../../../test-data/reference');
const cases = existsSync(ROOT) ? readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, 'input.json'))) : [];
const FIELDS: [string, string][] = [
  ['revenueEac', 'revenueEac'], ['revenueBasis', 'revenueBasis'], ['costEac', 'costEac'], ['etc', 'etc'], ['grossProfit', 'grossProfit'], ['gpPct', 'gpPct'],
  ['committedCost', 'committedCost'], ['supplierInvoiced', 'supplierInvoiced'], ['sellValueCovered', 'sellValueCovered'], ['uncommittedRevenue', 'uncommittedRevenue'],
  ['clientInvoiced', 'invoiced'], ['uncountedRevenue', 'uncountedRevenue'], ['uncountedCost', 'uncountedCost'], ['tier', 'tier'],
  ['marginSource', 'marginSource'], ['check', 'check'],
];

describe.each(cases)('reference lines with commitments through the API: %s', (name) => {
  it('gives every line result the workbook gives', async () => {
    const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8')) as ProgramInput;
    const expected = JSON.parse(readFileSync(join(ROOT, name, 'expected.json'), 'utf8'));
    const admin = await ctx.as('admin@example.com');
    const template = (await admin('GET', url(''))).json();
    const s = input.settings;
    const program = await createReferenceProgram(
      admin,
      {
        ...template, code: `CM-${name}`.slice(0, 32), name, asOfDate: s.asOfDate, phasingStart: s.phasingStart, phasingMonths: s.phasingMonths,
        contingencyBudget: s.contingencyBudget, managementReservePct: s.managementReservePct,
      },
      input,
    );
    await ctx.db.transaction(async (tx) => {
      await loadRateData(tx as Db, program.id, null, input, name);
      await loadForecastData(tx as Db, program.id, null, storable(input));
      await loadCommitmentData(tx as Db, program.id, null, input);
      await loadRiskData(tx as Db, program.id, null, input);
    });
    const set = s.assumptionSet === 'preview' ? '?set=preview' : '';
    const lines = new Map<string, any>((await admin('GET', `/programs/${program.id}/lines${set}`)).json().map((l: any) => [l.code, l]));
    expect(lines.size).toBe(expected.lines.length);
    for (const e of expected.lines) {
      const a = lines.get(e.id);
      for (const [mine, theirs] of FIELDS) {
        // The workbook has no check for client invoices above a line's revenue; the app shows one where the forecast's own check is OK.
        const want = theirs === 'check' && e.check === 'OK' && e.invoiced > e.revenueEac + 0.005 ? 'Client invoiced above revenue' : e[theirs];
        if (typeof want === 'number') expect(Math.abs(a[mine] - want), `${e.id}.${mine}: ${a[mine]} vs ${want}`).toBeLessThan(Math.abs(want) < 2 ? 1e-7 : 0.005);
        else expect(a[mine], `${e.id}.${mine}`).toBe(want);
      }
    }
    // The stored commitments and POs read back as entered, each order linked to a supplier record with the name it came with.
    const pos = (await admin('GET', `/programs/${program.id}/purchase-orders`)).json();
    for (const p of input.purchaseOrders) expect(pos.find((x: any) => x.poNumber === p.poNumber).supplier, p.poNumber).toBe(p.supplier ?? '');
    expect(pos.map((p: any) => [p.poNumber, p.lineCode, p.amount, p.invoiced]).sort()).toEqual(input.purchaseOrders.map((p) => [p.poNumber, p.lineId, p.amount, p.supplierInvoiced]).sort());
    expect((await admin('GET', `/programs/${program.id}/commitments`)).json()).toHaveLength(input.commitments.length);
    // Risks and drawdowns stored in the register give the workbook's contingency and risk-adjusted GP.
    if (s.assumptionSet !== 'preview') {
      const c = (await admin('GET', `/programs/${program.id}/contingency`)).json();
      const d = expected.dashboard;
      for (const k of ['budget', 'drawn', 'remaining', 'requiredForOpenRisks', 'surplus', 'openRisks']) expect(c[k], k).toBeCloseTo(d.contingency[k], 4);
      expect(c.riskAdjustedGp).toBeCloseTo(d.atCompletion.expected.riskAdjustedGp, 4);
      expect(c.exposure.downside).toBeCloseTo(d.atCompletion.downside.openRisk, 4);
    }
  });
});

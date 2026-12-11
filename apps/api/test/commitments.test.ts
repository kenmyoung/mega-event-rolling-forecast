import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../src/db/client.js';
import { loadCommitmentData } from '../src/forecast/commitments-data.js';
import { loadRiskData } from '../src/forecast/risks-data.js';
import { loadForecastData } from '../src/forecast/lines-data.js';
import { parseAmount, parseDate } from '../src/imports/records.js';
import { readCsv } from '../src/imports/csv.js';
import { loadRateData } from '../src/rates/book.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;

async function lineByCode(code: string) {
  const director = await ctx.as('director@example.com');
  return (await director('GET', url('/lines'))).json().find((l: any) => l.code === code);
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

  it('records a PO and its invoices and feeds the line', async () => {
    const finance = await ctx.as('finance@example.com');
    const line = await lineByCode('L-002');
    const costBefore = line.costEac;
    const po = await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T1', supplier: 'Sample Supplier', lineId: line.id, amount: 1000, sellValueCovered: 1500 });
    expect(po.statusCode).toBe(201);
    const { id, version } = po.json();
    expect((await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T1', lineId: line.id, amount: 5 })).statusCode).toBe(409);
    expect((await finance('POST', url('/purchase-orders'), { poNumber: 'PO-T2', lineId: '00000000-0000-0000-0000-000000000000', amount: 5 })).statusCode).toBe(400);

    expect((await finance('POST', url(`/purchase-orders/${id}/invoices`), { invoiceNumber: 'INV-1', amount: 700 })).statusCode).toBe(201);
    expect((await finance('POST', url(`/purchase-orders/${id}/invoices`), { invoiceNumber: 'INV-2', amount: 450 })).statusCode).toBe(201);
    const detail = (await finance('GET', url(`/purchase-orders/${id}`))).json();
    expect(detail).toMatchObject({ invoiced: 1150, remaining: -150, overInvoiced: true, lineCode: 'L-002' });
    expect(detail.invoices.map((i: any) => i.invoiceNumber)).toEqual(['INV-1', 'INV-2']);

    const after = await lineByCode('L-002');
    expect(after).toMatchObject({ committedCost: 1150, supplierInvoiced: 1150, sellValueCovered: 1500 });
    expect(after.costEac).not.toBe(costBefore);

    // Closing the PO commits only what was invoiced; a stale version is refused.
    expect((await finance('PATCH', url(`/purchase-orders/${id}`), { status: 'Closed', version: version + 5 })).statusCode).toBe(409);
    expect((await finance('PATCH', url(`/purchase-orders/${id}`), { status: 'Closed', version })).json()).toMatchObject({ status: 'Closed', invoiced: 1150 });

    // Deleting the PO removes it and its invoices from the forecast.
    const current = (await finance('GET', url(`/purchase-orders/${id}`))).json();
    expect((await finance('DELETE', url(`/purchase-orders/${id}`), { reason: 'Raised in error', version: current.version })).statusCode).toBe(200);
    expect((await lineByCode('L-002')).committedCost).toBe(0);
    const director = await ctx.as('director@example.com');
    const audit = (await director('GET', url('/audit?entity=purchase_order'))).json();
    expect(audit.map((a: any) => a.action)).toEqual(['delete', 'update', 'create']);
  });

  it('records client commitments, which set the revenue basis', async () => {
    const finance = await ctx.as('finance@example.com');
    const line = await lineByCode('L-003');
    const res = await finance('POST', url('/commitments'), { reference: 'CC-T1', lineId: line.id, type: 'Fixed Contract', amount: 25000 });
    expect(res.statusCode).toBe(201);
    expect((await finance('POST', url('/commitments'), { reference: 'CC-T2', lineId: line.id, type: 'Handshake', amount: 1 })).statusCode).toBe(400);
    expect(await lineByCode('L-003')).toMatchObject({ fixedContract: 25000, revenueBasis: 'Rate card' });
    // On a fixed-price line the contract sets revenue.
    const director = await ctx.as('director@example.com');
    const fixed = (await director('PATCH', url(`/lines/${line.id}`), { model: 'Fixed', version: line.version })).json();
    expect(await lineByCode('L-003')).toMatchObject({ revenueEac: 25000, revenueBasis: 'Fixed contract' });
    await director('PATCH', url(`/lines/${line.id}`), { model: 'Rate card', version: fixed.version });
    const c = res.json();
    expect((await finance('PATCH', url(`/commitments/${c.id}`), { amount: 26000, version: c.version })).json()).toMatchObject({ amount: 26000, lineCode: 'L-003' });
    expect((await finance('GET', url(`/commitments?lineId=${line.id}`))).json()).toHaveLength(1);
    expect((await finance('DELETE', url(`/commitments/${c.id}`), { reason: 'Superseded', version: c.version + 1 })).statusCode).toBe(200);
    expect((await lineByCode('L-003')).fixedContract).toBe(0);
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
    expect((await finance('POST', url(`/imports/${first.id}/commit`), { version: p1.version })).json()).toMatchObject({ status: 'committed' });
    expect((await lineByCode('L-001')).committedCost).toBe(12000);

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
  });

  it('imports client commitments, with defaults for missing columns', async () => {
    const finance = await ctx.as('finance@example.com');
    const up = (await uploadCsv('client_commitments', ['Ref,Line,Amount', 'CC-I1,L-004,4000', 'CC-I2,L-004,1000'].join('\n'))).json();
    const mapping = { sheet: 'CSV', headerRow: 1, columns: { reference: 'A', line: 'B', amount: 'C' }, defaults: { type: 'Budget Approved' } };
    const p = (await finance('POST', url(`/imports/${up.id}/preview`), mapping)).json();
    expect(p.summary).toMatchObject({ created: 2, errors: 0, total: 5000 });
    expect((await finance('POST', url(`/imports/${up.id}/commit`), { version: p.version })).statusCode).toBe(200);
    expect((await lineByCode('L-004')).budgetApproved).toBe(5000);
    const list = (await finance('GET', url('/imports'))).json();
    expect(list.map((i: any) => i.kind)).toContain('client_commitments');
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
  ['budgetApproved', 'budgetApproved'], ['fixedContract', 'fixedContract'], ['clientInvoiced', 'invoiced'], ['pendingCOs', 'pendingCOs'],
  ['marginSource', 'marginSource'], ['check', 'check'],
];

describe.each(cases)('reference lines with commitments through the API: %s', (name) => {
  it('gives every line result the workbook gives', async () => {
    const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8')) as ProgramInput;
    const expected = JSON.parse(readFileSync(join(ROOT, name, 'expected.json'), 'utf8'));
    const admin = await ctx.as('admin@example.com');
    const template = (await admin('GET', url(''))).json();
    const toList = (r: Record<string, { low: number; high: number }>) => Object.entries(r).map(([tier, b]) => ({ tier, ...b }));
    const s = input.settings;
    const program = (
      await admin('POST', '/programs', {
        ...template, code: `CM-${name}`.slice(0, 32), name, asOfDate: s.asOfDate, phasingStart: s.phasingStart, phasingMonths: s.phasingMonths,
        contingencyBudget: s.contingencyBudget, managementReservePct: s.managementReservePct,
        bands: { quantity: toList(input.bands.quantity), clientRate: toList(input.bands.clientRate), supplierRate: toList(input.bands.supplierRate), lumpSum: toList(input.bands.lumpSum) },
      })
    ).json();
    await ctx.db.transaction(async (tx) => {
      await loadRateData(tx as Db, program.id, null, input, name);
      await loadForecastData(tx as Db, program.id, null, input);
      await loadCommitmentData(tx as Db, program.id, null, input);
      await loadRiskData(tx as Db, program.id, null, input);
    });
    const set = s.assumptionSet === 'preview' ? '?set=preview' : '';
    const lines = new Map<string, any>((await admin('GET', `/programs/${program.id}/lines${set}`)).json().map((l: any) => [l.code, l]));
    expect(lines.size).toBe(expected.lines.length);
    for (const e of expected.lines) {
      const a = lines.get(e.id);
      for (const [mine, theirs] of FIELDS) {
        if (typeof e[theirs] === 'number') expect(Math.abs(a[mine] - e[theirs]), `${e.id}.${mine}: ${a[mine]} vs ${e[theirs]}`).toBeLessThan(Math.abs(e[theirs]) < 2 ? 1e-7 : 0.005);
        else expect(a[mine], `${e.id}.${mine}`).toBe(e[theirs]);
      }
    }
    // The stored commitments and POs read back as entered.
    const pos = (await admin('GET', `/programs/${program.id}/purchase-orders`)).json();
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

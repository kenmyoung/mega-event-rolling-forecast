import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rateCardMappingSchema } from '@rolling-forecast/domain';
import { planRateCard, readPrice, type CurrentRates } from '../src/imports/rate-card.js';
import { readWorkbook } from '../src/imports/workbook.js';
import { setup } from './helpers.js';

// Fictional rate cards built in memory. Layouts mimic what real cards do:
// title rows above the header, section headings in the code column, variant
// price columns, volume-tier rows with a merged code cell, "N/A", "No Bid".

type Row = (string | number | null)[];
async function workbook(sheets: Record<string, { rows: Row[]; merges?: string[] }>) {
  const wb = new ExcelJS.Workbook();
  for (const [name, { rows, merges }] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    for (const r of rows) ws.addRow(r);
    for (const m of merges ?? []) ws.mergeCells(m);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const PRINT_CARD = {
  rows: [
    ['Print rate card'],
    [],
    ['Code', 'Product', 'Finish', 'Unit', 'Band', 'Price', 'Rental', 'Eco price'],
    ['PANELS'],
    ['PNL-001', 'Rigid panel', 'Clean cut', 'm²', null, 50, 0, 'N/A'],
    ['PNL-002', 'Rigid panel', 'Die cut', 'm²', null, '$55.50', 20, 60],
    ['PNL-003', 'Foam board', 'Clean cut', 'm²', null, 'No Bid', null, null],
    ['PNL-002', 'Rigid panel', 'Contour cut', 'm²', null, 58, null, null],
    ['PNL-001', 'Rigid panel', 'Clean cut', 'm²', null, 50, null, null],
    ['FENCES'],
    ['FEN-001', 'Fence wrap', 'Hemmed', 'each', '1 to 99', 200, null, 300],
    [null, null, null, null, '100 to 499', 190, null, 290],
    [null, null, null, null, '500+', 180, null, 280],
    ['SUR-001', 'Late order surcharge', null, '%', null, '01.05.30', null, null],
  ] as Row[],
  merges: ['A11:A13'],
};

const LABOR_CARD = {
  rows: [
    ['Code', 'Role', 'Day rate', 'Sunday rate', 'One-off price'],
    ['CRW-001', 'Installer', 600, 600, 'N/A'],
    ['CRW-002', 'Supervisor', 800, 950, 'N/A'],
    ['KIT-001', 'Toolkit', 'N/A', 'N/A', 250],
  ] as Row[],
};

const LABOR_CARD_2 = {
  rows: [
    ['Code', 'Role', 'Day rate', 'Sunday rate', 'One-off price'],
    ['CRW-001', 'Installer', 600, 600, null],
    ['CRW-002', 'Supervisor', 820, 950, null],
    ['CRW-003', 'Rigger', 900, null, null],
  ] as Row[],
};

const mapping = (overrides: Record<string, unknown> = {}) =>
  rateCardMappingSchema.parse({
    agreement: 'Submitted',
    sheets: [
      {
        file: 'print.xlsx', sheet: 'Print', label: 'Print card', headerRow: 3,
        columns: { code: 'A', description: ['B', 'C'], unit: 'D', tier: 'E' },
        codePattern: '^[A-Z]{3}-\\d+$', exclude: '^SUR-',
        defaults: { discipline: 'Print', fallbackMarginKey: 'M-PRINT' },
        rates: [{ column: 'F' }, { column: 'G', suffix: '-RENT', variant: 'Rental' }, { column: 'H', suffix: '-ECO', variant: 'Eco' }],
      },
      {
        file: 'labor.xlsx', sheet: 'Labor', label: 'Labor card A', headerRow: 1,
        columns: { code: 'A', description: 'B' },
        defaults: { discipline: 'Labor', unit: 'man-day', side: 'Both', fallbackMarginKey: 'M-LABOR' },
        rules: [{ match: '^KIT-', unit: 'each', fallbackMarginKey: 'M-EQUIP' }],
        rates: [{ column: 'C', orColumn: 'E' }, { column: 'D', suffix: '-SUN', variant: 'Sunday', onlyIfDifferent: true }, { column: 'E', suffix: '-ONE', variant: 'One-off' }],
      },
      {
        file: 'labor-2.xlsx', sheet: 'Labor', label: 'Labor card B', headerRow: 1,
        columns: { code: 'A', description: 'B' },
        defaults: { discipline: 'Labor', unit: 'man-day', side: 'Both', fallbackMarginKey: 'M-LABOR' },
        rates: [{ column: 'C' }, { column: 'D', suffix: '-SUN', variant: 'Sunday', onlyIfDifferent: true }],
      },
    ],
    ...overrides,
  });

const empty = (): CurrentRates => ({ items: new Map(), activeClient: new Map(), proposedClient: new Map(), supplierRates: new Map(), suppliers: new Set() });

async function allSheets() {
  return [
    ...(await readWorkbook(await workbook({ Print: PRINT_CARD }), 'print.xlsx')),
    ...(await readWorkbook(await workbook({ Labor: LABOR_CARD }), 'labor.xlsx')),
    ...(await readWorkbook(await workbook({ Labor: LABOR_CARD_2 }), 'labor-2.xlsx')),
  ];
}

describe('reading prices', () => {
  it('reads numbers, currency text, not-applicable and no-bid values', () => {
    expect(readPrice(12.5)).toEqual({ kind: 'number', value: 12.5 });
    expect(readPrice('$1,320.00')).toEqual({ kind: 'number', value: 1320 });
    expect(readPrice('N/A')).toEqual({ kind: 'empty' });
    expect(readPrice(null)).toEqual({ kind: 'empty' });
    expect(readPrice('No Bid')).toEqual({ kind: 'other', raw: 'No Bid' });
  });
});

describe('planning an import', () => {
  it('produces the expected items, rates and load log', async () => {
    const plan = planRateCard(await allSheets(), mapping(), empty());
    const rate = (code: string) => plan.clientRates.find((r) => r.code === code)?.rate;
    const types = (t: string) => plan.log.filter((l) => l.type === t);

    // Main and variant prices; 0 and N/A are "not offered".
    expect(rate('PNL-001')).toBe(50);
    expect(rate('PNL-001-RENT')).toBeUndefined();
    expect(rate('PNL-001-ECO')).toBeUndefined();
    expect(rate('PNL-002')).toBe(55.5);
    expect(rate('PNL-002-RENT')).toBe(20);
    const eco = plan.newItems.find((i) => i.code === 'PNL-002-ECO')!;
    expect(eco).toMatchObject({ parentCode: 'PNL-002', variant: 'Eco', description: 'Rigid panel – Die cut', fallbackMarginKey: 'M-PRINT' });

    // No bid: logged, not loaded.
    expect(rate('PNL-003')).toBeUndefined();
    expect(types('no_bid').map((l) => l.message)).toEqual(["No bid / no price: PNL-003 (Print card) Foam board – Clean cut – value 'No Bid' – not loaded"]);

    // A repeated code with different values loads under a suffix; an identical repeat is merged.
    expect(rate('PNL-002-B')).toBe(58);
    expect(types('duplicate_code')[0]!.message).toBe("Duplicate code PNL-002 on Print card ('Rigid panel – Contour cut') loaded as PNL-002-B");
    expect(types('duplicate_identical')).toHaveLength(1);

    // Volume tiers on rows under a merged code cell: first tier loaded, tiers logged.
    expect(rate('FEN-001')).toBe(200);
    expect(rate('FEN-001-ECO')).toBe(300);
    expect(types('tiers').map((l) => l.code)).toEqual(['FEN-001', 'FEN-001-ECO']);
    expect(types('tiers')[0]!.message).toBe('Volume tiers on FEN-001: 1 to 99 = 200; 100 to 499 = 190; 500+ = 180 – first tier loaded');

    // Headings ignored, excluded codes noted.
    expect(plan.newItems.some((i) => i.code === 'PANELS' || i.code === 'FENCES')).toBe(false);
    expect(types('excluded').map((l) => l.code)).toEqual(['SUR-001']);

    // Sunday rate only where it differs; a one-off price used where the day rate is not applicable.
    expect(rate('CRW-001-SUN')).toBeUndefined();
    expect(rate('CRW-002-SUN')).toBe(950);
    expect(rate('KIT-001')).toBe(250);
    expect(rate('KIT-001-ONE')).toBeUndefined();
    expect(plan.newItems.find((i) => i.code === 'KIT-001')).toMatchObject({ unit: 'each', fallbackMarginKey: 'M-EQUIP', side: 'Both' });

    // Across cards: the earlier card wins; same prices merge quietly at info level.
    expect(rate('CRW-002')).toBe(800);
    expect(types('conflict').map((l) => l.message)).toEqual(['CRW-002: Labor card A (800) vs Labor card B (820) – Labor card A value loaded']);
    expect(types('same_on_cards').map((l) => l.code)).toEqual(['CRW-001', 'CRW-002-SUN']);
    expect(rate('CRW-003')).toBe(900);

    expect(plan.summary).toMatchObject({ errors: 0, noBids: 1, duplicates: 1, conflicts: 1, proposedRates: 0 });
    expect(plan.clientRates.every((r) => r.mode === 'active')).toBe(true);
  });

  it('keeps only the first row of a duplicate when asked', async () => {
    const plan = planRateCard(await allSheets(), mapping({ onDuplicate: 'first' }), empty());
    expect(plan.clientRates.find((r) => r.code === 'PNL-002-B')).toBeUndefined();
    expect(plan.clientRates.find((r) => r.code === 'PNL-002')?.rate).toBe(55.5);
  });

  it('proposes changed prices, skips unchanged ones and rounds when asked', async () => {
    const current = empty();
    current.items.set('PNL-001', { side: 'Sell' }).set('PNL-002', { side: 'Sell' }).set('CMP-9', { side: 'Cost' });
    current.activeClient.set('PNL-001', 50).set('PNL-002', 55.4999);
    const plan = planRateCard(await allSheets(), mapping({ roundTo: 2 }), current);
    expect(plan.clientRates.find((r) => r.code === 'PNL-001')).toBeUndefined();
    expect(plan.clientRates.find((r) => r.code === 'PNL-002')).toEqual({ code: 'PNL-002', rate: 55.5, mode: 'proposed', from: 55.4999, replacesProposal: null });
    expect(plan.summary.unchanged).toBeGreaterThanOrEqual(1);
  });

  it('matches codes and supplier names ignoring capitals, and leaves a mix its code', async () => {
    const current = empty();
    current.items.set('pnl-001', { side: 'Sell' });
    current.itemCodes = new Map([['pnl-001', 'pnl-001']]);
    current.activeClient.set('pnl-001', 50);
    current.mixCodes = new Set(['fen-001']);
    const plan = planRateCard(await allSheets(), mapping(), current);
    // The card says PNL-001; the catalog has pnl-001 at the same price, so nothing changes and no second item appears.
    expect(plan.newItems.some((i) => i.code.toLowerCase() === 'pnl-001')).toBe(false);
    expect(plan.clientRates.some((r) => r.code.toLowerCase() === 'pnl-001')).toBe(false);
    expect(plan.log.some((l) => l.level === 'error' && l.code === 'FEN-001' && /code of a mix/.test(l.message))).toBe(true);

    const supplierCard = mapping({ sheets: [{ file: 'print.xlsx', sheet: 'Print', kind: 'supplier', supplier: 'NORTHWIND print', headerRow: 3, columns: { code: 'A' }, rates: [{ column: 'F' }] }] });
    const known = empty();
    known.items.set('PNL-001', { side: 'Sell' });
    known.suppliers.add('Northwind Print');
    known.supplierNames = new Map([['northwind print', 'Northwind Print']]);
    const quotes = planRateCard(await allSheets(), supplierCard, known);
    expect(quotes.newSuppliers).toEqual([]);
    expect(quotes.supplierRates.map((r) => r.supplier)).toEqual(['Northwind Print']);
    known.retiredSuppliers = new Set(['northwind print']);
    const refused = planRateCard(await allSheets(), supplierCard, known);
    expect(refused.supplierRates).toEqual([]);
    expect(refused.log.some((l) => l.level === 'error' && /retired supplier/.test(l.message))).toBe(true);
  });

  it('reports a missing sheet and refuses client rates on cost-only items', async () => {
    const current = empty();
    current.items.set('PNL-001', { side: 'Cost' });
    const m = mapping();
    const plan = planRateCard(await allSheets(), { ...m, sheets: [...m.sheets, { ...m.sheets[0]!, sheet: 'Nope' }] }, current);
    expect(plan.log.filter((l) => l.level === 'error').map((l) => l.type).sort()).toEqual(['cost_item', 'missing_sheet']);
    expect(plan.summary.errors).toBe(2);
  });

  it('names the units and disciplines the program\'s lists do not have yet', async () => {
    const lists = { units: new Map([['m²', 'm²'], ['man-day', 'MAN-DAY'], ['ea', 'Ea']]), disciplines: new Map([['print', 'Print'], ['crew', 'Crew']]) };
    const plan = planRateCard(await allSheets(), mapping(), { ...empty(), ...lists });
    expect(plan.newListValues).toEqual({ unit: ['each'], discipline: ['Labor'] });
    // With no lists to compare against, every value on a new item is new, each named once.
    expect(planRateCard(await allSheets(), mapping(), empty()).newListValues).toEqual({ unit: ['m²', 'each', 'man-day'], discipline: ['Print', 'Labor'] });

    // A value picked from the list in the preview settles it: nothing is added and the items take the pick.
    const picked = planRateCard(await allSheets(), { ...mapping(), listPicks: { unit: { each: 'ea' }, discipline: { labor: 'CREW' } } }, { ...empty(), ...lists });
    expect(picked.newListValues).toEqual({ unit: [], discipline: [] });
    expect(picked.pickedListValues).toEqual({ unit: [{ value: 'each', to: 'Ea' }], discipline: [{ value: 'Labor', to: 'Crew' }] });
    expect(picked.newItems.some((i) => i.unit === 'each' || i.discipline === 'Labor')).toBe(false);
    // Someone who may not maintain lists cannot load a value the list lacks: the load log says to pick one.
    const refused = planRateCard(await allSheets(), mapping(), { ...empty(), ...lists, mayAddListValues: false });
    expect(refused.log.filter((l) => l.level === 'error').map((l) => l.code)).toEqual(['each', 'Labor']);
  });

  it('loads a new item without a fallback margin when the mapping names an assumption that is not a live margin', async () => {
    const plan = planRateCard(await allSheets(), mapping(), { ...empty(), marginKeys: new Set(['M-PRINT', 'M-LABOR']) });
    expect(plan.newItems.find((i) => i.code === 'KIT-001')!.fallbackMarginKey).toBe('');
    expect(plan.newItems.find((i) => i.code === 'PNL-002-ECO')!.fallbackMarginKey).toBe('M-PRINT');
    expect(plan.log.filter((l) => /Estimated cost margin 'M-EQUIP'/.test(l.message))).toHaveLength(1);
  });
});

describe('import API', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { ctx = await setup(); });
  afterAll(async () => { await ctx.close(); });
  const url = (p: string) => `/programs/${ctx.programId}${p}`;
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  async function upload(as: string, file: Buffer, fileName: string, importId?: string) {
    return ctx.app.inject({
      method: 'POST',
      url: url(importId ? `/imports/${importId}/files?fileName=${fileName}` : `/imports/rate-card?fileName=${fileName}`),
      headers: { 'content-type': XLSX },
      payload: file,
      cookies: { rf_session: await ctx.cookie(as) },
    });
  }

  it('refuses roles that cannot maintain the catalog', async () => {
    for (const who of ['cluster@example.com', 'production@example.com']) {
      const res = await upload(who, await workbook({ Print: PRINT_CARD }), 'print.xlsx');
      expect(res.statusCode, who).toBe(403);
    }
  });

  it('lets someone who maintains the catalog load a supplier card, and keeps client cards for those who work on client rates', async () => {
    const admin = await ctx.as('admin@example.com');
    const role = (await admin('POST', url('/roles'), { name: 'Catalog keeper', rights: ['program.read', 'forecast.view', 'costs.view', 'catalog.manage'] })).json();
    const user = (await admin('POST', '/users', { email: 'keeper@example.com', displayName: 'Keeper' })).json();
    expect((await admin('POST', url('/members'), { userId: user.id, roleId: role.id })).statusCode).toBe(201);
    const login = await ctx.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { userId: user.id } });
    const cookies = { rf_session: login.cookies.find((c) => c.name === 'rf_session')!.value };
    const up = await ctx.app.inject({ method: 'POST', url: url('/imports/rate-card?fileName=print.xlsx'), headers: { 'content-type': XLSX }, payload: await workbook({ Print: PRINT_CARD }), cookies });
    expect(up.statusCode).toBe(201);
    const sheet = { file: 'print.xlsx', sheet: 'Print', headerRow: 3, columns: { code: 'A', description: ['B', 'C'], unit: 'D' }, codePattern: '^PNL-\\d+$', rates: [{ column: 'F' }] };
    const preview = (body: unknown) => ctx.app.inject({ method: 'POST', url: url(`/imports/${up.json().id}/preview`), payload: body as any, cookies });
    const client = await preview({ agreement: 'Submitted', sheets: [sheet] });
    expect(client.statusCode).toBe(403);
    expect(client.json().error).toMatch(/client rate card/);
    // The supplier is on file under other capitals: it is the same supplier, not a new one.
    const supplier = await preview({ agreement: 'Submitted', sheets: [{ ...sheet, kind: 'supplier', supplier: 'northwind PRINT' }] });
    expect(supplier.statusCode).toBe(200);
    expect(supplier.json().newSuppliers ?? []).toEqual([]);
  });

  it('rejects a file that is not a workbook', async () => {
    const res = await upload('finance@example.com', Buffer.from('not a workbook'), 'x.xlsx');
    expect(res.statusCode).toBe(400);
  });

  it('uploads several files, previews, commits, and re-imports with proposals only for changes', async () => {
    const finance = await ctx.as('finance@example.com');
    const first = await upload('finance@example.com', await workbook({ Print: PRINT_CARD }), 'print.xlsx');
    expect(first.statusCode).toBe(201);
    const imp = first.json();
    expect(imp.sheets[0]).toMatchObject({ name: 'Print', headerRow: 3 });
    expect(imp.sheets[0].columns.slice(0, 2)).toEqual([{ letter: 'A', heading: 'Code' }, { letter: 'B', heading: 'Product' }]);
    await upload('finance@example.com', await workbook({ Labor: LABOR_CARD }), 'labor.xlsx', imp.id);
    const added = await upload('finance@example.com', await workbook({ Labor: LABOR_CARD_2 }), 'labor-2.xlsx', imp.id);
    expect(added.json().sheets.map((s: any) => s.file)).toEqual(['print.xlsx', 'labor.xlsx', 'labor-2.xlsx']);

    const preview = await finance('POST', url(`/imports/${imp.id}/preview`), mapping());
    expect(preview.statusCode).toBe(200);
    const p = preview.json();
    expect(p.summary).toMatchObject({ errors: 0, conflicts: 1, noBids: 1 });
    expect(p.log.length).toBeGreaterThan(5);

    // Nothing written before commit.
    expect((await finance('GET', url('/catalog'))).json().some((i: any) => i.code === 'FEN-001')).toBe(false);

    const commit = await finance('POST', url(`/imports/${imp.id}/commit`), { version: p.version });
    expect(commit.statusCode).toBe(200);
    expect(commit.json()).toMatchObject({ status: 'committed' });
    const items = new Map((await finance('GET', url('/catalog'))).json().map((i: any) => [i.code, i]));
    expect(items.get('FEN-001')).toMatchObject({ clientRate: 200, clientAgreement: 'Submitted', unit: 'each' });
    expect(items.get('PNL-002-B')).toMatchObject({ clientRate: 58, parentCode: 'PNL-002' });
    expect(items.get('KIT-001')).toMatchObject({ clientRate: 250, fallbackMarginKey: 'M-EQUIP' });
    expect((await finance('GET', url('/rate-changes'))).json()[0]).toMatchObject({ kind: 'import' });
    // A committed import cannot be committed again.
    expect((await finance('POST', url(`/imports/${imp.id}/commit`), { version: commit.json().version })).statusCode).toBe(409);

    // Second round: one price changed. The previous mapping is suggested.
    const changed = { rows: PRINT_CARD.rows.map((r) => (r[0] === 'PNL-001' ? [...r.slice(0, 5), 52, ...r.slice(6)] : r)), merges: PRINT_CARD.merges };
    const again = (await upload('finance@example.com', await workbook({ Print: changed }), 'print-v2.xlsx')).json();
    await upload('finance@example.com', await workbook({ Labor: LABOR_CARD }), 'labor-v2.xlsx', again.id);
    const third = (await upload('finance@example.com', await workbook({ Labor: LABOR_CARD_2 }), 'labor-2-v2.xlsx', again.id)).json();
    expect(third.suggestedMapping.sheets.map((s: any) => s.file)).toEqual(['print-v2.xlsx', 'labor-v2.xlsx', 'labor-2-v2.xlsx']);
    const p2 = (await finance('POST', url(`/imports/${again.id}/preview`), third.suggestedMapping)).json();
    expect(p2.summary).toMatchObject({ newItems: 0, activeRates: 0, proposedRates: 1 });
    expect(p2.clientRates).toEqual([{ code: 'PNL-001', rate: 52, mode: 'proposed', from: 50, replacesProposal: null }]);

    // A change made after the preview makes the preview stale.
    const items2 = new Map((await finance('GET', url('/catalog'))).json().map((i: any) => [i.code, i]));
    await finance('POST', url('/client-rates/proposals'), { items: [{ itemId: (items2.get('PNL-001') as any).id, rate: 51 }] });
    const stale = await finance('POST', url(`/imports/${again.id}/commit`), { version: p2.version });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatch(/Preview again/);

    const p3 = (await finance('POST', url(`/imports/${again.id}/preview`), third.suggestedMapping)).json();
    expect((await finance('POST', url(`/imports/${again.id}/commit`), { version: p3.version })).statusCode).toBe(200);
    const history = (await finance('GET', url(`/catalog/${(items2.get('PNL-001') as any).id}/client-rates`))).json();
    expect(history.map((h: any) => [h.lifecycle, h.rate])).toEqual([['Proposed', 52], ['Superseded', 51], ['Active', 50]]);
  });

  it('shows new units and disciplines in the preview and adds them to the lists on commit', async () => {
    const finance = await ctx.as('finance@example.com');
    const lists = async (list: string) => (await finance('GET', url(`/reference?list=${list}`))).json().map((r: any) => r.value);
    const card = { rows: [['Code', 'Item', 'Unit', 'Price'], ['RIG-001', 'Truss section', 'Linear metre', 40], ['RIG-002', 'Chain hoist', 'EACH', 90], ['RIG-003', 'Shackle', 'linear metre', 5]] as Row[] };
    const imp = (await upload('director@example.com', await workbook({ Rigging: card }), 'rigging.xlsx')).json();
    const m = rateCardMappingSchema.parse({
      agreement: 'Submitted',
      sheets: [{ file: 'rigging.xlsx', sheet: 'Rigging', headerRow: 1, columns: { code: 'A', description: 'B', unit: 'C' }, defaults: { discipline: 'Rigging' }, rates: [{ column: 'D' }] }],
    });
    const director = await ctx.as('director@example.com');
    // Without the right to maintain lists, each new value must be picked from its list.
    const asFinance = (await finance('POST', url(`/imports/${imp.id}/preview`), m)).json();
    expect(asFinance.summary.errors).toBe(2);
    const p = (await director('POST', url(`/imports/${imp.id}/preview`), m)).json();
    // "EACH" is the list's "each"; the two spellings of linear metre are one new value.
    expect(p.newListValues).toEqual({ unit: ['Linear metre'], discipline: ['Rigging'] });
    expect(await lists('unit')).not.toContain('Linear metre');

    // Adding one of them by hand in the meantime does not make the preview stale.
    expect((await director('POST', url('/reference'), { list: 'discipline', value: 'rigging' })).statusCode).toBe(201);
    expect((await director('POST', url(`/imports/${imp.id}/commit`), { version: p.version })).statusCode).toBe(200);
    expect((await lists('unit')).at(-1)).toBe('Linear metre');
    expect((await lists('discipline')).filter((v: string) => v.toLowerCase() === 'rigging')).toEqual(['rigging']);
  });

  it('will not commit a preview whose load log has errors', async () => {
    const finance = await ctx.as('finance@example.com');
    const imp = (await upload('finance@example.com', await workbook({ Print: PRINT_CARD }), 'print.xlsx')).json();
    const m = mapping();
    const p = (await finance('POST', url(`/imports/${imp.id}/preview`), { ...m, sheets: [m.sheets[0], { ...m.sheets[1], file: 'missing.xlsx' }] })).json();
    expect(p.summary.errors).toBe(1);
    expect((await finance('POST', url(`/imports/${imp.id}/commit`), { version: p.version })).statusCode).toBe(422);
    expect((await finance('POST', url(`/imports/${imp.id}/discard`))).json()).toMatchObject({ status: 'discarded' });
  });
});

describe('day-type price columns', () => {
  // A card with a business-day price, one price for Sundays and public holidays, and an overnight price.
  const CARD = {
    rows: [
      ['Code', 'Role', 'Business day', 'Sunday and public holiday', 'Overnight'],
      ['CRW-001', 'Installer', 1000, 1500, 1500],
      ['CRW-002', 'Supervisor', 1200, 1200, 'TBC'],
      ['CRW-003', 'Rigger', null, 1800, null],
    ] as Row[],
  };
  const dayMapping = (kind: 'client' | 'supplier' = 'client') =>
    rateCardMappingSchema.parse({
      sheets: [{
        file: 'days.xlsx', sheet: 'Labor', headerRow: 1, kind, ...(kind === 'supplier' ? { supplier: 'Crew Co', supplierStatus: 'Quoted' } : {}),
        columns: { code: 'A', description: 'B' },
        defaults: { discipline: 'Labor', unit: 'man-day', side: 'Both' },
        rates: [{ column: 'C' }, { column: 'D', dayTypes: ['sun', 'hol'], variant: 'Sunday and public holiday' }, { column: 'E', dayTypes: ['overnight'] }],
      }],
    });
  const sheets = async () => readWorkbook(await workbook({ Labor: CARD }), 'days.xlsx');
  // The program's day types and its overnight shift, each a price column a labor card can carry.
  const withDays = (): CurrentRates => ({ ...empty(), dayTypeCodes: new Set(['sun', 'hol', 'sat', 'overnight']) });

  it('loads day-type columns onto the main item, not as variant items', async () => {
    const plan = planRateCard(await sheets(), dayMapping(), withDays());
    expect(plan.newItems.map((i) => i.code)).toEqual(['CRW-001', 'CRW-002']);
    expect(plan.clientRates).toEqual([
      expect.objectContaining({ code: 'CRW-001', rate: 1000, dayPrices: { sun: 1500, hol: 1500, overnight: 1500 } }),
      expect.objectContaining({ code: 'CRW-002', rate: 1200, dayPrices: { sun: 1200, hol: 1200 } }),
    ]);
    expect(plan.summary.dayPriced).toBe(2);
    expect(plan.log.map((l) => l.message).join('\n')).toMatch(/CRW-002.*'TBC'.*base price used/);
    expect(plan.log.some((l) => l.code === 'CRW-003' && /no base price/.test(l.message))).toBe(true);
  });

  it('refuses day types the program has not set up', async () => {
    const plan = planRateCard(await sheets(), dayMapping(), { ...empty(), dayTypeCodes: new Set(['sun', 'overnight']) });
    expect(plan.log.filter((l) => l.level === 'error').map((l) => l.message)).toEqual([expect.stringMatching(/Column D is mapped to a day type or shift that is not set up/)]);
    expect(plan.clientRates[0]!.dayPrices).toEqual({ sun: 1500, overnight: 1500 });
  });

  it('proposes a change when only the day prices differ, and keeps day prices when a card has no day columns', async () => {
    const current: CurrentRates = {
      ...withDays(),
      items: new Map([['CRW-001', { side: 'Both' }], ['CRW-002', { side: 'Both' }]]),
      activeClient: new Map([['CRW-001', 1000], ['CRW-002', 1200]]),
      activeClientDays: new Map<string, Record<string, number>>([['CRW-001', { sun: 1500, hol: 1500, overnight: 1400 }], ['CRW-002', { sun: 1200, hol: 1200 }]]),
    };
    const plan = planRateCard(await sheets(), dayMapping(), current);
    expect(plan.clientRates).toEqual([expect.objectContaining({ code: 'CRW-001', mode: 'proposed', dayPrices: { sun: 1500, hol: 1500, overnight: 1500 } })]);
    expect(plan.summary.unchanged).toBe(1);

    const plain = rateCardMappingSchema.parse({ sheets: [{ ...dayMapping().sheets[0], rates: [{ column: 'C' }] }] });
    const repriced = planRateCard(await sheets(), plain, { ...current, activeClient: new Map([['CRW-001', 900], ['CRW-002', 1200]]) });
    expect(repriced.clientRates).toEqual([expect.objectContaining({ code: 'CRW-001', rate: 1000, dayPrices: { sun: 1500, hol: 1500, overnight: 1400 } })]);
  });

  it('loads supplier day prices the same way', async () => {
    const current: CurrentRates = { ...withDays(), items: new Map([['CRW-001', { side: 'Both' }], ['CRW-002', { side: 'Both' }]]) };
    const plan = planRateCard(await sheets(), dayMapping('supplier'), current);
    expect(plan.supplierRates.map((r) => [r.code, r.rate, r.dayPrices])).toEqual([
      ['CRW-001', 1000, { sun: 1500, hol: 1500, overnight: 1500 }],
      ['CRW-002', 1200, { sun: 1200, hol: 1200 }],
    ]);
  });

  it('does not allow a code suffix on a day-type column', () => {
    const bad = { sheets: [{ ...dayMapping().sheets[0], rates: [{ column: 'C' }, { column: 'D', suffix: '-SUN', dayTypes: ['sun'] }] }] };
    expect(rateCardMappingSchema.safeParse(bad).success).toBe(false);
  });
});

describe('rental period and charge columns', () => {
  // A vehicle card with day, week and four-week prices and per-unit delivery and collection.
  const CARD = {
    rows: [
      ['Code', 'Vehicle', 'Daily', 'Weekly', '4 weeks', 'Delivery', 'Collection'],
      ['VEH-001', 'Sedan', 120, 600, 1800, 75, 75],
      ['VEH-002', 'Van', null, 700, null, 90, 'TBC'],
      ['VEH-003', 'Bus', null, null, null, null, null],
    ] as Row[],
  };
  const rentalMapping = (kind: 'client' | 'supplier' = 'client') =>
    rateCardMappingSchema.parse({
      sheets: [{
        file: 'fleet.xlsx', sheet: 'Fleet', headerRow: 1, kind, ...(kind === 'supplier' ? { supplier: 'Fleet Co', supplierStatus: 'Quoted' } : {}),
        columns: { code: 'A', description: 'B' },
        defaults: { discipline: 'Vehicles', unit: 'vehicle', side: 'Both' },
        rates: [
          { column: 'C' },
          { column: 'D', period: { name: 'Week', days: 7 } },
          { column: 'E', period: { name: '4 weeks', days: 28 } },
          { column: 'F', charge: 'dropOff' },
          { column: 'G', charge: 'pickUp' },
        ],
      }],
    });
  const sheets = async () => readWorkbook(await workbook({ Fleet: CARD }), 'fleet.xlsx');

  it('loads periods and charges onto the main item, which is priced as a rental', async () => {
    const plan = planRateCard(await sheets(), rentalMapping(), empty());
    expect(plan.newItems.map((i) => [i.code, i.pricing])).toEqual([['VEH-001', 'Rental'], ['VEH-002', 'Rental']]);
    expect(plan.clientRates).toEqual([
      expect.objectContaining({ code: 'VEH-001', rate: 120, rental: { periods: [{ name: 'Week', days: 7, price: 600 }, { name: '4 weeks', days: 28, price: 1800 }], dropOff: 75, pickUp: 75 } }),
      // No day price: the weekly price still loads, with no day rate.
      expect.objectContaining({ code: 'VEH-002', rate: 0, rental: { periods: [{ name: 'Week', days: 7, price: 700 }], dropOff: 90 } }),
    ]);
    expect(plan.summary.rentalPriced).toBe(2);
    expect(plan.log.some((l) => l.code === 'VEH-002' && /pick-up.*'TBC'/.test(l.message))).toBe(true);
  });

  it('proposes a change when only the periods differ, and loads supplier quotes the same way', async () => {
    const current: CurrentRates = {
      ...empty(),
      items: new Map([['VEH-001', { side: 'Both' }], ['VEH-002', { side: 'Both' }]]),
      activeClient: new Map([['VEH-001', 120], ['VEH-002', 0]]),
      activeClientRental: new Map([
        ['VEH-001', { periods: [{ name: 'Week', days: 7, price: 650 }, { name: '4 weeks', days: 28, price: 1800 }], dropOff: 75, pickUp: 75 }],
        ['VEH-002', { periods: [{ name: 'Week', days: 7, price: 700 }], dropOff: 90 }],
      ]),
    };
    const plan = planRateCard(await sheets(), rentalMapping(), current);
    expect(plan.clientRates.map((r) => [r.code, r.mode])).toEqual([['VEH-001', 'proposed']]);
    expect(plan.summary.unchanged).toBe(1);

    const quotes = planRateCard(await sheets(), rentalMapping('supplier'), current);
    expect(quotes.supplierRates.map((r) => [r.code, r.rate, r.rental?.periods?.length, r.rental?.dropOff])).toEqual([['VEH-001', 120, 2, 75], ['VEH-002', 0, 1, 90]]);
  });

  it('refuses two period columns of the same length, or a suffix on a period column', () => {
    const base = rentalMapping().sheets[0]!;
    expect(rateCardMappingSchema.safeParse({ sheets: [{ ...base, rates: [{ column: 'C' }, { column: 'D', period: { name: 'Week', days: 7 } }, { column: 'E', period: { name: 'Weekly', days: 7 } }] }] }).success).toBe(false);
    expect(rateCardMappingSchema.safeParse({ sheets: [{ ...base, rates: [{ column: 'C' }, { column: 'D', suffix: '-WK', period: { name: 'Week', days: 7 } }] }] }).success).toBe(false);
  });
});

describe('rental card with no one-day column', () => {
  it('loads periods and charges onto items with no day price', async () => {
    const sheets = await readWorkbook(await workbook({ Fleet: { rows: [['Code', 'Vehicle', 'Weekly', 'Monthly', 'Delivery'], ['VEH-001', 'Van', 700, 2100, 90]] } }), 'fleet.xlsx');
    const m = rateCardMappingSchema.parse({
      sheets: [{ sheet: 'Fleet', headerRow: 1, columns: { code: 'A', description: 'B' }, rates: [{ column: 'C', period: { name: 'Week', days: 7 } }, { column: 'D', period: { name: 'Month', days: 28 } }, { column: 'E', charge: 'dropOff' }, { column: 'E', charge: 'pickUp' }] }],
    });
    const plan = planRateCard(sheets, m, empty());
    expect(plan.newItems.map((i) => [i.code, i.pricing])).toEqual([['VEH-001', 'Rental']]);
    expect(plan.clientRates).toEqual([expect.objectContaining({ code: 'VEH-001', rate: 0, rental: { periods: [{ name: 'Week', days: 7, price: 700 }, { name: 'Month', days: 28, price: 2100 }], dropOff: 90, pickUp: 90 } })]);
  });
});

describe('upload templates', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { ctx = await setup(); });
  afterAll(async () => { await ctx.close(); });
  const url = (p: string) => `/programs/${ctx.programId}${p}`;
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  async function download(as: string, model: string) {
    return ctx.app.inject({ method: 'GET', url: url(`/imports/rate-card-template?model=${model}`), cookies: { rf_session: await ctx.cookie(as) } });
  }
  async function fill(file: Buffer, rows: Row[], supplier?: string) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    if (supplier) ws.getCell('B2').value = supplier;
    rows.forEach((r, i) => r.forEach((v, j) => (ws.getCell(6 + i, j + 1).value = v)));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  async function upload(file: Buffer, as = 'finance@example.com') {
    return ctx.app.inject({ method: 'POST', url: url('/imports/rate-card?fileName=filled.xlsx'), headers: { 'content-type': XLSX }, payload: file, cookies: { rf_session: await ctx.cookie(as) } });
  }

  it('builds labor templates from the program day types and refuses unknown models and other roles', async () => {
    const director = await ctx.as('director@example.com');
    const now = (await director('GET', url('/day-rates'))).json();
    const put = await director('PUT', url('/day-rates'), { dayRates: { ...now.dayRates, dayTypes: [{ name: 'Sunday', weekdays: [0] }] }, version: now.version });
    expect(put.statusCode).toBe(200);
    const res = await download('finance@example.com', 'labor');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/labor-rates-template\.xlsx/);
    const sheets = await readWorkbook(res.rawPayload, 'labor.xlsx');
    expect(sheets.map((s) => s.name)).toEqual(['Labor rates', 'Instructions', 'Lists']);
    expect(sheets[0]!.rows[4]).toEqual(['Code', 'Description', 'Unit', 'Discipline', 'Price', 'Sunday', 'Overnight']);
    // The dropdowns offer the program's Units and Disciplines lists, in the lists' own order.
    const list = async (name: string) => (await director('GET', url(`/reference?list=${name}`))).json().filter((r: any) => !r.retired).map((r: any) => r.value);
    const offered = (col: number) => sheets[2]!.rows.map((r) => r[col]).filter(Boolean);
    const units = await list('unit');
    expect(units.length).toBeGreaterThan(0);
    expect(offered(0).slice(1, units.length + 1)).toEqual(units);
    const disciplines = await list('discipline');
    expect(offered(1).slice(1, disciplines.length + 1)).toEqual(disciplines);
    expect((await download('finance@example.com', 'banana')).statusCode).toBe(400);
    expect((await download('cluster@example.com', 'unit')).statusCode).toBe(403);
  });

  it('goes straight to the preview when a filled-in template is uploaded', async () => {
    const blank = (await download('finance@example.com', 'rental')).rawPayload;
    const filled = await fill(blank, [['TPL-VAN', 'Cargo van', 'vehicle', 'Vehicles', 150, 700, 2000, 80, 80], ['TPL-LIFT', 'Forklift', 'each', 'Plant', null, 900, null, 'No Bid', null]]);
    // Someone who may not maintain the lists is asked to pick a unit and a discipline the lists have.
    const held = (await upload(filled)).json();
    expect(held.canAddListValues).toBe(false);
    expect(held.listChoices.unit.length).toBeGreaterThan(0);
    expect(held.log.filter((l: any) => l.level === 'error').map((l: any) => l.message)).toEqual(expect.arrayContaining([expect.stringMatching(/^vehicle is not in the Units list\. Pick a unit/), expect.stringMatching(/^Plant is not in the Disciplines list/)]));
    // The director may, so the same file loads and adds them.
    const res = await upload(filled, 'director@example.com');
    expect(res.statusCode).toBe(201);
    const d = res.json();
    expect(d.status).toBe('previewed');
    expect(d.sheets.map((s: any) => [s.name, s.template])).toEqual([['Rental rates', true], ['Instructions', false], ['Lists', false]]);
    expect(d.newItems.map((i: any) => [i.code, i.pricing, i.unit, i.discipline])).toEqual([['TPL-VAN', 'Rental', 'vehicle', 'Vehicles'], ['TPL-LIFT', 'Rental', 'each', 'Plant']]);
    expect(d.clientRates).toEqual([
      expect.objectContaining({ code: 'TPL-VAN', rate: 150, rental: { periods: [{ name: 'Week', days: 7, price: 700 }, { name: '4 weeks', days: 28, price: 2000 }], dropOff: 80, pickUp: 80 } }),
      expect.objectContaining({ code: 'TPL-LIFT', rate: 0, rental: { periods: [{ name: 'Week', days: 7, price: 900 }] } }),
    ]);
    expect(d.log.some((l: any) => l.type === 'no_bid' && l.code === 'TPL-LIFT')).toBe(true);
    expect(d.canAddListValues).toBe(true);
    const commit = await (await ctx.as('director@example.com'))('POST', url(`/imports/${d.id}/commit`), { version: d.version });
    expect(commit.statusCode).toBe(200);
  });

  it('reads a supplier name on the template as a supplier quote', async () => {
    const blank = (await download('finance@example.com', 'unit')).rawPayload;
    const d = (await upload(await fill(blank, [['TPL-VAN', 'Cargo van', 'vehicle', 'Vehicles', 120]], 'Van Hire Co'))).json();
    expect(d.status).toBe('previewed');
    expect(d.supplierRates).toEqual([expect.objectContaining({ supplier: 'Van Hire Co', code: 'TPL-VAN', rate: 120, status: 'Quoted' })]);
  });

  it('leaves a card in its own layout for mapping', async () => {
    const d = (await upload(await workbook({ Fleet: { rows: [['Code', 'Vehicle', 'Daily'], ['X-1', 'Van', 100]] } }))).json();
    expect(d.status).toBe('uploaded');
    expect(d.sheets[0].template).toBe(false);
    // The price columns a labor card can carry: the day types, then the shifts apart from the standard one.
    expect(d.dayTypes.map((x: any) => x.name)).toEqual(['Sunday', 'Overnight']);
    expect(d.dayTypes.every((x: any) => /^[0-9a-f-]{36}$/.test(x.code))).toBe(true);
  });
});

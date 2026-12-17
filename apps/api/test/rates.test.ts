import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadRateData } from '../src/rates/book.js';
import type { Db } from '../src/db/client.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (path: string) => `/programs/${ctx.programId}${path}`;
const byCode = (rows: any[]) => new Map(rows.map((r) => [r.code, r]));

/** Fields that must never reach a venue role (NFR-01). */
const INTERNAL = /supplier|cost|margin|recipe|check|fallback/i;

describe('catalog visibility', () => {
  it('shows venue roles client rates only, and hides cost-only components', async () => {
    const cluster = await ctx.as('cluster@example.com');
    const res = await cluster('GET', url('/catalog'));
    expect(res.statusCode).toBe(200);
    const rows = res.json();
    expect(rows.map((r: any) => r.code)).not.toContain('CMP-001');
    for (const r of rows) for (const k of Object.keys(r)) expect(k, `${r.code}.${k}`).not.toMatch(INTERNAL);
    expect(res.body).not.toMatch(INTERNAL);
    const panel = byCode(rows).get('PRN-001');
    expect(panel).toMatchObject({ clientRate: 82, clientAgreement: 'Agreed', active: { version: 1, rate: 82 } });
  });

  it('refuses venue roles the supplier, recipe and assumption lists', async () => {
    const install = await ctx.as('install@example.com');
    for (const path of ['/suppliers', '/supplier-rates', '/recipes', '/assumptions']) {
      expect((await install('GET', url(path))).statusCode, path).toBe(403);
    }
    const mixes = await install('GET', url('/mixes'));
    expect(mixes.statusCode).toBe(200);
    expect(mixes.body).not.toMatch(/"cost|costBasis|check/);
    expect(mixes.json()[0]).toMatchObject({ code: 'MIX-STD', clientRate: 0.5 * 82 + 0.3 * 36 + 0.2 * 28 });
  });

  it('resolves costs with the engine for roles that see costs', async () => {
    const finance = await ctx.as('finance@example.com');
    const items = byCode((await finance('GET', url('/catalog'))).json());
    // Two suppliers, one signed: blended rate, Quoted basis.
    expect(items.get('PRN-001')).toMatchObject({ supplierRate: 0.6 * 40 + 0.4 * 44, supplierBasis: 'Quoted', costBasis: 'Quoted' });
    // No supplier rate: cost from the fallback margin.
    expect(items.get('PRN-003')).toMatchObject({ costBasis: 'Estimated', fallbackMargin: 0.45 });
    expect(items.get('PRN-003').cost).toBeCloseTo(28 * 0.55, 10);
    // Recipe: 1.1 × component rate.
    expect(items.get('PRN-004').cost).toBeCloseTo(1.1 * 9.5, 10);
    expect(items.get('CMP-001')).toBeDefined();
  });
});

describe('client rate versions', () => {
  it('only lets rate managers propose', async () => {
    const production = await ctx.as('production@example.com');
    const res = await production('POST', url('/client-rates/proposals'), { items: [] });
    expect(res.statusCode).toBe(403);
  });

  it('proposes, previews and adopts new rates as recorded changes', async () => {
    const finance = await ctx.as('finance@example.com');
    const items = byCode((await finance('GET', url('/catalog'))).json());
    const banner = items.get('PRN-002');
    const vinyl = items.get('PRN-003');

    const first = await finance('POST', url('/client-rates/proposals'), { note: 'Indexation', items: [{ itemId: banner.id, rate: 37 }, { itemId: vinyl.id, rate: 29 }] });
    expect(first.statusCode).toBe(201);
    // A second proposal for the same item replaces the first.
    const second = await finance('POST', url('/client-rates/proposals'), { items: [{ itemId: banner.id, rate: 38 }] });
    expect(second.json()).toMatchObject({ proposed: 1, replaced: 1 });

    const active = byCode((await finance('GET', url('/catalog'))).json());
    expect(active.get('PRN-002')).toMatchObject({ clientRate: 36, proposed: { rate: 38, version: 3 } });
    const preview = byCode((await finance('GET', url('/catalog?set=preview'))).json());
    expect(preview.get('PRN-002').clientRate).toBe(38);
    expect(preview.get('PRN-003').clientRate).toBe(29);

    const adopted = await finance('POST', url('/client-rates/adopt'), { note: 'Approved at board', itemIds: [banner.id] });
    expect(adopted.json()).toMatchObject({ adopted: 1 });
    const after = byCode((await finance('GET', url('/catalog'))).json());
    expect(after.get('PRN-002')).toMatchObject({ clientRate: 38, clientAgreement: 'Draft', active: { version: 3 }, proposed: null });
    expect(after.get('PRN-003')).toMatchObject({ clientRate: 28, proposed: { rate: 29 } });

    const history = (await finance('GET', url(`/catalog/${banner.id}/client-rates`))).json();
    expect(history.map((h: any) => [h.version, h.lifecycle, h.rate])).toEqual([
      [3, 'Active', 38],
      [2, 'Superseded', 37],
      [1, 'Superseded', 36],
    ]);
    const changes = (await finance('GET', url('/rate-changes'))).json();
    expect(changes.slice(0, 3).map((c: any) => c.kind)).toEqual(['adopt', 'propose', 'propose']);
  });

  it('refuses to adopt an item with no open proposal', async () => {
    const finance = await ctx.as('finance@example.com');
    const panel = byCode((await finance('GET', url('/catalog'))).json()).get('PRN-001');
    const res = await finance('POST', url('/client-rates/adopt'), { itemIds: [panel.id] });
    expect(res.statusCode).toBe(409);
  });

  it('marks the whole card Agreed as one versioned change (RCT-08)', async () => {
    const finance = await ctx.as('finance@example.com');
    const res = await finance('POST', url('/client-rates/agreement'), { agreement: 'Agreed', note: 'Card signed' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.changed).toBeGreaterThan(0);
    const items = (await finance('GET', url('/catalog'))).json().filter((i: any) => i.side !== 'Cost');
    for (const i of items) expect(i.clientAgreement, i.code).toBe('Agreed');
    // Rates are unchanged and the open proposal is untouched.
    const vinyl = byCode(items).get('PRN-003');
    expect(vinyl).toMatchObject({ clientRate: 28, proposed: { rate: 29 } });
    // One change record, one audit event.
    const director = await ctx.as('director@example.com');
    const audit = (await director('GET', url(`/audit?entity=rate_change&entityId=${body.changeId}`))).json();
    expect(audit).toHaveLength(1);
    expect(audit[0].after.active.length).toBe(body.changed);
    // Doing it again changes nothing.
    expect((await finance('POST', url('/client-rates/agreement'), { agreement: 'Agreed' })).json()).toMatchObject({ changed: 0 });
  });

  it('carries a client status on a proposal through adoption, in one version', async () => {
    const finance = await ctx.as('finance@example.com');
    const created = await finance('POST', url('/catalog'), { code: 'TST-AGR-1', description: 'Agreement test item', unitId: await ctx.listId('unit', 'Day') });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const proposed = await finance('POST', url('/client-rates/proposals'), { items: [{ itemId: id, rate: 120, agreement: 'Agreed' }] });
    expect(proposed.statusCode).toBe(201);
    expect(byCode((await finance('GET', url('/catalog'))).json()).get('TST-AGR-1')).toMatchObject({ proposed: { rate: 120, agreement: 'Agreed' } });
    await finance('POST', url('/client-rates/adopt'), { itemIds: [id] });
    expect(byCode((await finance('GET', url('/catalog'))).json()).get('TST-AGR-1')).toMatchObject({ clientRate: 120, clientAgreement: 'Agreed', active: { version: 1 }, proposed: null });
    const bad = await finance('POST', url('/client-rates/proposals'), { items: [{ itemId: id, rate: 1, agreement: 'Signed' }] });
    expect(bad.statusCode).toBe(400);
  });

  it('keeps rate change records append-only', async () => {
    await expect(ctx.client.query(`update rate_changes set note = 'x'`)).rejects.toThrow(/append-only/);
  });
});

describe('supplier rates, recipes and mixes', () => {
  it('adds, edits with optimistic locking and soft-deletes a supplier rate', async () => {
    const finance = await ctx.as('finance@example.com');
    const items = byCode((await finance('GET', url('/catalog'))).json());
    const supplier = (await finance('POST', url('/suppliers'), { name: 'Coastal Signs' })).json();
    const created = await finance('POST', url('/supplier-rates'), { supplierId: supplier.id, itemId: items.get('PRN-003').id, status: 'Signed', rate: 14 });
    expect(created.statusCode).toBe(201);
    let vinyl = byCode((await finance('GET', url('/catalog'))).json()).get('PRN-003');
    expect(vinyl).toMatchObject({ supplierRate: 14, costBasis: 'Signed', cost: 14 });

    const id = created.json().id;
    expect((await finance('PATCH', url(`/supplier-rates/${id}`), { rate: 15, version: 1 })).statusCode).toBe(200);
    expect((await finance('PATCH', url(`/supplier-rates/${id}`), { rate: 16, version: 1 })).statusCode).toBe(409);
    expect((await finance('DELETE', url(`/supplier-rates/${id}`), { reason: 'Quote withdrawn', version: 2 })).statusCode).toBe(200);
    vinyl = byCode((await finance('GET', url('/catalog'))).json()).get('PRN-003');
    expect(vinyl.costBasis).toBe('Estimated');
  });

  it('validates recipes and mixes', async () => {
    const finance = await ctx.as('finance@example.com');
    const items = byCode((await finance('GET', url('/catalog'))).json());
    const self = await finance('POST', url('/recipes'), { clientItemId: items.get('PRN-001').id, componentItemId: items.get('PRN-001').id, factor: 1 });
    expect(self.statusCode).toBe(400);
    const badMix = await finance('POST', url('/mixes'), { code: 'MIX-BAD', components: [{ itemId: items.get('PRN-001').id, share: 0.7 }] });
    expect(badMix.statusCode).toBe(400);
    const mix = await finance('POST', url('/mixes'), { code: 'MIX-NEW', components: [{ itemId: items.get('PRN-001').id, share: 0.5 }, { itemId: items.get('PRN-002').id, share: 0.5 }] });
    expect(mix.statusCode).toBe(201);
    const dup = await finance('POST', url('/catalog'), { code: 'PRN-001', description: 'A second panel', unitId: await ctx.listId('unit', 'Each') });
    expect(dup.statusCode).toBe(409);
  });
});

// Parity: the reference cases' rate cards, loaded into the database and read
// back through the API, must resolve exactly as the reference workbook does.
const ROOT = join(__dirname, '../../../test-data/reference');
const cases = existsSync(ROOT) ? readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, 'input.json'))) : [];

describe.each(cases)('reference rates through the database: %s', (name) => {
  it('matches every resolved item', async () => {
    const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8'));
    const expected = JSON.parse(readFileSync(join(ROOT, name, 'expected.json'), 'utf8'));
    const admin = await ctx.as('admin@example.com');
    const template = (await admin('GET', url(''))).json();
    const program = (await admin('POST', '/programs', { ...template, code: `REF-${name}`.slice(0, 32), name })).json();
    await ctx.db.transaction((tx) => loadRateData(tx as Db, program.id, null, input, name));

    const set = input.settings.assumptionSet === 'preview' ? '?set=preview' : '';
    const rows = byCode((await admin('GET', `/programs/${program.id}/catalog${set}`)).json());
    const SUPPLIER = ['Estimated', 'Quoted', 'Signed'];
    for (const e of expected.items) {
      const a = rows.get(e.code);
      expect(a, e.code).toBeDefined();
      for (const k of ['clientRate', 'clientAgreement', 'supplierRate', 'supplierShare', 'recipeRows', 'recipeCost', 'fallbackMargin', 'cost', 'costBasis', 'check']) {
        const v = e[k];
        if (typeof v === 'number') expect(Math.abs(a[k] - v), `${e.code}.${k}`).toBeLessThan(Math.abs(v) < 2 ? 1e-7 : 0.005);
        else expect(a[k], `${e.code}.${k}`).toEqual(v);
      }
      expect(a.supplierBasis, `${e.code}.supplierBasis`).toBe(SUPPLIER[e.supplierRank]);
      if (e.impliedMargin === null || e.impliedMargin === '') expect(a.impliedMargin).toBeNull();
      else expect(Math.abs(a.impliedMargin - e.impliedMargin)).toBeLessThan(1e-7);
    }
  });
});

describe('changing an item code', () => {
  it('shows the new code on the quantity rows and team positions that link to the item, and refuses a code in use', async () => {
    const director = await ctx.as('director@example.com');
    const finance = await ctx.as('finance@example.com');
    const supervisor = byCode((await finance('GET', url('/catalog'))).json()).get('LAB-SUP');
    const created = await director('POST', url('/team/positions'), {
      workstreamId: await ctx.listId('workstream', 'Central'), title: 'Supervisor', employment: 'Employee', roleItemId: supervisor.id,
      annualSalary: 100_000, weeks: { '2029-06-04': 1 },
    });
    expect(created.statusCode).toBe(201);
    const code = created.json().code as string;
    const count = async (sql: string) => Number(((await ctx.client.query(sql)).rows[0] as { n: number }).n);
    const rowsOf = (code: string) => count(`select count(*)::int as n from quantity_rows q join catalog_items i on i.id = q.item_id where i.code = '${code}' and q.deleted_at is null`);
    const rowsBefore = await rowsOf('LAB-SUP');
    expect(rowsBefore).toBeGreaterThan(0);
    const cockpitBefore = (await finance('GET', url('/cockpit'))).json();

    const item = byCode((await finance('GET', url('/catalog'))).json()).get('LAB-SUP');
    expect((await finance('PATCH', url(`/catalog/${item.id}`), { code: 'PRN-001', version: item.version })).statusCode).toBe(409);
    const res = await finance('PATCH', url(`/catalog/${item.id}`), { code: 'LAB-SUP-2', version: item.version });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ code: 'LAB-SUP-2', recoded: { from: 'LAB-SUP', to: 'LAB-SUP-2' } });

    // The rows link to the item, so nothing is carried to them: they show its new code.
    expect(await rowsOf('LAB-SUP')).toBe(0);
    expect(await rowsOf('LAB-SUP-2')).toBe(rowsBefore);
    const positions = (await director('GET', url('/team'))).json().positions;
    expect(positions.find((p: any) => p.code === code).roleCode).toBe('LAB-SUP-2');
    const cockpitAfter = (await finance('GET', url('/cockpit'))).json();
    expect(cockpitAfter.atCompletion).toEqual(cockpitBefore.atCompletion);
    expect(cockpitBefore.atCompletion).toBeTruthy();
  });
});

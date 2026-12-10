import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../src/db/client.js';
import { loadForecastData } from '../src/forecast/lines-data.js';
import { loadRateData } from '../src/rates/book.js';
import { setup } from './helpers.js';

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
    expect((await install('POST', url(`/lines/${hst.id}/rows`), { discipline: 'print', code: 'PRN-001', quantity: 1, tier: 'Allowance' })).statusCode).toBe(404);
  });

  it('can enter quantities on their own lines but not create lines', async () => {
    const install = await ctx.as('install@example.com');
    const nar = byCode((await install('GET', url('/lines'))).json()).get('L-001');
    const before = nar.rateCardRevenue;
    const res = await install('POST', url(`/lines/${nar.id}/rows`), { discipline: 'print', code: 'PRN-003', quantity: 100, tier: 'Design estimate' });
    expect(res.statusCode).toBe(201);
    const after = byCode((await install('GET', url('/lines'))).json()).get('L-001');
    expect(after.rateCardRevenue - before).toBeCloseTo(100 * 28, 6);

    const row = res.json();
    expect((await install('PATCH', url(`/lines/${nar.id}/rows/${row.id}`), { quantity: 150, version: row.version })).statusCode).toBe(200);
    expect((await install('PATCH', url(`/lines/${nar.id}/rows/${row.id}`), { quantity: 160, version: row.version })).statusCode).toBe(409);
    expect((await install('DELETE', url(`/lines/${nar.id}/rows/${row.id}`), { reason: 'Entered in error', version: row.version + 1 })).statusCode).toBe(200);

    const venueId = nar.venueId;
    expect((await install('POST', url('/lines'), { code: 'L-099', venueId, workstream: 'Look', category: 'Production' })).statusCode).toBe(403);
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
    expect(detail.rows[0]).toMatchObject({ discipline: 'print', code: 'PRN-001', quantity: 800, clientRate: 82, clientStatus: 'Agreed', supplierBasis: 'Quoted' });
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

  it('validate venues, reference lists, codes and months', async () => {
    const director = await ctx.as('director@example.com');
    const venueId = byCode((await director('GET', url('/lines'))).json()).get('L-001').venueId;
    const base = { code: 'L-010', venueId, workstream: 'Look', category: 'Production' };
    expect((await director('POST', url('/lines'), { ...base, workstream: 'Fireworks' })).statusCode).toBe(400);
    expect((await director('POST', url('/lines'), { ...base, venueId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(400);
    expect((await director('POST', url('/lines'), { ...base, startMonth: '2030-06', endMonth: '2030-05' })).statusCode).toBe(400);
    const created = await director('POST', url('/lines'), { ...base, startMonth: '2030-04', endMonth: '2030-06' });
    expect(created.statusCode).toBe(201);
    const line = created.json();
    expect((await director('POST', url(`/lines/${line.id}/rows`), { discipline: 'print', code: 'NOPE', quantity: 1, tier: 'Allowance' })).statusCode).toBe(400);
    expect((await director('POST', url(`/lines/${line.id}/rows`), { discipline: 'print', code: 'MIX-STD', quantity: 10, tier: 'Allowance' })).statusCode).toBe(201);
    expect((await director('PATCH', url(`/lines/${line.id}`), { endMonth: '2030-01', version: line.version })).statusCode).toBe(400);
    expect((await director('POST', url('/lines'), base)).statusCode).toBe(409);

    // Deleting a line removes its rows from the forecast.
    expect((await director('DELETE', url(`/lines/${line.id}`), { reason: 'Duplicate line', version: line.version })).statusCode).toBe(200);
    expect((await director('GET', url(`/lines/${line.id}`))).statusCode).toBe(404);
  });
});

// Parity: the reference cases' lines and quantities, stored and read back
// through the API, price exactly as the workbook does. (Commitments and POs
// arrive in milestone 5, so the rate-card figures are compared here; the
// engine-level test in assumptions.test.ts covers the full line results.)
const ROOT = join(__dirname, '../../../test-data/reference');
const cases = existsSync(ROOT) ? readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, 'input.json'))) : [];

describe.each(cases)('reference lines through the API: %s', (name) => {
  it('prices every line like the workbook', async () => {
    const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8')) as ProgramInput;
    const expected = JSON.parse(readFileSync(join(ROOT, name, 'expected.json'), 'utf8'));
    const admin = await ctx.as('admin@example.com');
    const template = (await admin('GET', url(''))).json();
    const toList = (r: Record<string, { low: number; high: number }>) => Object.entries(r).map(([tier, b]) => ({ tier, ...b }));
    const program = (
      await admin('POST', '/programs', {
        ...template, code: `LN-${name}`.slice(0, 32), name,
        bands: { quantity: toList(input.bands.quantity), clientRate: toList(input.bands.clientRate), supplierRate: toList(input.bands.supplierRate), lumpSum: toList(input.bands.lumpSum) },
      })
    ).json();
    await ctx.db.transaction(async (tx) => {
      await loadRateData(tx as Db, program.id, null, input, name);
      await loadForecastData(tx as Db, program.id, null, input);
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

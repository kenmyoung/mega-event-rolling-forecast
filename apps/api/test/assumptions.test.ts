import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calculateProgram, type ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../src/db/client.js';
import { loadProgramInput } from '../src/forecast/input.js';
import { loadRateData } from '../src/rates/book.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;
const byKey = (rows: any[]) => new Map(rows.map((r) => [r.key, r]));

describe('assumption versions', () => {
  it('keeps assumptions from venue roles', async () => {
    const cluster = await ctx.as('cluster@example.com');
    for (const path of ['/assumptions', '/forecast', '/forecast/preview']) expect((await cluster('GET', url(path))).statusCode, path).toBe(403);
  });

  it('lets an area manager propose but not adopt', async () => {
    const production = await ctx.as('production@example.com');
    expect((await production('POST', url('/assumptions/proposals'), { items: [{ key: 'M-PRINT', value: 0.4 }] })).statusCode).toBe(201);
    expect((await production('POST', url('/assumptions/adopt'), {})).statusCode).toBe(403);
  });

  it('proposes, previews, and adopts as recorded changes, keeping the history', async () => {
    const finance = await ctx.as('finance@example.com');
    // Replace the area manager's proposal, with a new description.
    const res = await finance('POST', url('/assumptions/proposals'), { note: 'Market softening', items: [{ key: 'M-PRINT', value: 0.42, description: 'Fallback margin, print (revised)' }, { key: 'M-LABOR', value: 0.3 }] });
    expect(res.json()).toMatchObject({ proposed: 2, replaced: 1 });

    const list = byKey((await finance('GET', url('/assumptions'))).json());
    expect(list.get('M-PRINT')).toMatchObject({ active: { value: 0.45, versionNo: 1 }, proposed: { value: 0.42, versionNo: 3, description: 'Fallback margin, print (revised)' } });
    expect(list.get('M-PRINT').change).toBeCloseTo(-0.03, 10);
    expect(list.get('M-LABOR').proposed).toMatchObject({ value: 0.3, unit: '%' });

    // The proposal flows into preview pricing only.
    const item = (set: string) => finance('GET', url(`/catalog${set}`)).then((r) => r.json().find((i: any) => i.code === 'PRN-003'));
    expect((await item('')).fallbackMargin).toBe(0.45);
    expect((await item('?set=preview')).fallbackMargin).toBe(0.42);

    const preview = (await finance('GET', url('/forecast/preview'))).json();
    expect(preview.proposals).toEqual({ assumptions: 2, clientRates: 0 });
    expect(preview.kpiDelta).toHaveProperty('gpPct');

    // Adopt one; discard the other.
    expect((await finance('POST', url('/assumptions/adopt'), { keys: ['M-PRINT'], note: 'Approved' })).json()).toMatchObject({ adopted: 1 });
    expect((await finance('POST', url('/assumptions/discard'), { keys: ['M-LABOR'], note: 'Not now' })).json()).toMatchObject({ discarded: 1 });
    const after = byKey((await finance('GET', url('/assumptions'))).json());
    expect(after.get('M-PRINT')).toMatchObject({ active: { value: 0.42, versionNo: 3 }, proposed: null });
    expect(after.get('M-LABOR')).toMatchObject({ active: { value: 0.35 }, proposed: null });
    expect((await item('')).fallbackMargin).toBe(0.42);

    const history = (await finance('GET', url('/assumptions/M-PRINT/history'))).json();
    expect(history.map((h: any) => [h.versionNo, h.status, h.value])).toEqual([[3, 'Active', 0.42], [2, 'Superseded', 0.4], [1, 'Superseded', 0.45]]);
    const labor = (await finance('GET', url('/assumptions/M-LABOR/history'))).json();
    expect(labor[0]).toMatchObject({ status: 'Proposed', discarded: true, discardReason: 'Not now' });

    const director = await ctx.as('director@example.com');
    const audit = (await director('GET', url('/audit?entity=assumption_change'))).json();
    expect(audit.map((a: any) => a.after.kind)).toEqual(['discard', 'adopt', 'propose', 'propose']);
  });

  it('shows what ticked proposals would do, each alone and together', async () => {
    const finance = await ctx.as('finance@example.com');
    await finance('POST', url('/assumptions/proposals'), { items: [{ key: 'M-PRINT', value: 0.3 }, { key: 'M-LABOR', value: 0.5 }] });
    const all = (await finance('GET', url('/assumptions/impact'))).json();
    expect(all.selected.sort()).toEqual(['M-LABOR', 'M-PRINT']);
    expect(Object.keys(all.perKey).sort()).toEqual(['M-LABOR', 'M-PRINT']);
    expect(all.delta.revenueEac).toBeCloseTo(0, 6); // margins move cost, not revenue
    expect(all.perKey['M-PRINT'].grossProfit).not.toBe(0);
    const one = (await finance('GET', url('/assumptions/impact?keys=M-PRINT,NOPE'))).json();
    expect(one.selected).toEqual(['M-PRINT']);
    expect(one.delta.grossProfit).toBeCloseTo(all.perKey['M-PRINT'].grossProfit, 6);
    const none = (await finance('GET', url('/assumptions/impact?keys='))).json();
    expect(none.delta.grossProfit).toBe(0);
    expect(none.active).toEqual(all.active);
    expect(all.usedBy['M-PRINT'].fallbackItems).toBeGreaterThan(0);
    const list = byKey((await finance('GET', url('/assumptions'))).json());
    expect(list.get('M-PRINT').proposed.updatedByName).toBeTruthy();
    await finance('POST', url('/assumptions/discard'), { keys: ['M-PRINT', 'M-LABOR'], note: 'Test only' });
    expect((await (await ctx.as('cluster@example.com'))('GET', url('/assumptions/impact'))).statusCode).toBe(403);
  });

  it('refuses proposals for unknown keys and adopting with nothing open', async () => {
    const finance = await ctx.as('finance@example.com');
    expect((await finance('POST', url('/assumptions/proposals'), { items: [{ key: 'NOPE', value: 1 }] })).statusCode).toBe(409);
    expect((await finance('POST', url('/assumptions/adopt'), {})).statusCode).toBe(409);
    expect((await finance('POST', url('/assumptions'), { key: 'M-PRINT', value: 0.5 })).statusCode).toBe(409);
    expect((await finance('POST', url('/assumptions'), { key: 'M-NEW', value: 0.5, driverType: 'Margin %' })).statusCode).toBe(201);
  });

  it('creates a new key Active for adopters and as a proposal for proposers', async () => {
    const director = await ctx.as('director@example.com');
    const created = await director('POST', url('/assumptions'), { key: 'NEW-A', value: 0.2, unit: '%', description: 'New, adopted at once' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: 'Active', versionNo: 1 });

    const production = await ctx.as('production@example.com');
    const proposed = await production('POST', url('/assumptions'), { key: 'NEW-P', value: 0.1, unit: '%', description: 'New, waiting' });
    expect(proposed.json()).toMatchObject({ status: 'Proposed', versionNo: 1 });
    expect((await production('POST', url('/assumptions'), { key: 'NEW-P', value: 0.1 })).statusCode).toBe(409);
    // A fresh proposal replaces it and keeps its details.
    expect((await production('POST', url('/assumptions/proposals'), { items: [{ key: 'NEW-P', value: 0.12 }] })).json()).toMatchObject({ proposed: 1, replaced: 1 });
    let row = byKey((await director('GET', url('/assumptions'))).json()).get('NEW-P');
    expect(row).toMatchObject({ active: null, proposed: { value: 0.12, versionNo: 2, unit: '%', description: 'New, waiting' }, change: null });

    expect((await director('POST', url('/assumptions/adopt'), { keys: ['NEW-P'] })).json()).toMatchObject({ adopted: 1 });
    row = byKey((await director('GET', url('/assumptions'))).json()).get('NEW-P');
    expect(row).toMatchObject({ active: { value: 0.12, versionNo: 2 }, proposed: null });

    const cluster = await ctx.as('cluster@example.com');
    expect((await cluster('POST', url('/assumptions'), { key: 'NEW-C', value: 1 })).statusCode).toBe(403);
  });
});

// Everything stored so far (settings, bands, assumptions with their versions,
// catalog and rate cards) must reach the engine unchanged: with the reference
// case's lines and quantities added, the forecast must match the workbook in
// both Active and preview mode.
const ROOT = join(__dirname, '../../../test-data/reference');
const cases = existsSync(ROOT) ? readdirSync(ROOT).filter((d) => existsSync(join(ROOT, d, 'input.json'))) : [];

describe.each(cases)('stored program reaches the engine unchanged: %s', (name) => {
  it('reproduces the reference dashboard', async () => {
    const input = JSON.parse(readFileSync(join(ROOT, name, 'input.json'), 'utf8')) as ProgramInput;
    const expected = JSON.parse(readFileSync(join(ROOT, name, 'expected.json'), 'utf8'));
    const admin = await ctx.as('admin@example.com');
    const toList = (r: Record<string, { low: number; high: number }>) => Object.entries(r).map(([tier, b]) => ({ tier, ...b }));
    const s = input.settings;
    const created = await admin('POST', '/programs', {
      code: `ENG-${name}`.slice(0, 32), name: s.name, client: s.client ?? '', currency: s.currency, asOfDate: s.asOfDate,
      phasingStart: s.phasingStart, phasingMonths: s.phasingMonths, contingencyBudget: s.contingencyBudget, managementReservePct: s.managementReservePct,
      bands: { quantity: toList(input.bands.quantity), clientRate: toList(input.bands.clientRate), supplierRate: toList(input.bands.supplierRate), lumpSum: toList(input.bands.lumpSum) },
    });
    expect(created.statusCode).toBe(201);
    const programId = created.json().id;
    await ctx.db.transaction((tx) => loadRateData(tx as Db, programId, null, input, name));

    const stored = await loadProgramInput(ctx.db, programId, s.assumptionSet);
    const result = calculateProgram({
      ...stored,
      // Not stored yet (milestones 4 and 5).
      printRows: input.printRows, laborRows: input.laborRows, equipmentRows: input.equipmentRows, lines: input.lines,
      commitments: input.commitments, purchaseOrders: input.purchaseOrders, risks: input.risks, drawdowns: input.drawdowns, priorSnapshot: input.priorSnapshot,
    });
    for (const [k, v] of Object.entries(expected.dashboard.kpis as Record<string, number>)) {
      const a = (result.kpis as Record<string, number>)[k]!;
      expect(Math.abs(a - v), `kpis.${k}: ${a} vs ${v}`).toBeLessThan(Math.abs(v) < 2 ? 1e-7 : 0.005);
    }
    for (const e of expected.lines as { id: string; revenueEac: number; costEac: number }[]) {
      const a = result.lines.find((l) => l.id === e.id)!;
      expect(Math.abs(a.revenueEac - e.revenueEac), `${e.id}.revenueEac`).toBeLessThan(0.005);
      expect(Math.abs(a.costEac - e.costEac), `${e.id}.costEac`).toBeLessThan(0.005);
    }
  });
});

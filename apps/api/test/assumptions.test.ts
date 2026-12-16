import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calculateProgram, type ProgramInput } from '@rolling-forecast/engine';
import type { Db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { loadProgramInput } from '../src/forecast/input.js';
import { loadRateData } from '../src/rates/book.js';
import { createReferenceProgram, setup } from './helpers.js';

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
    // Replace the area manager's proposal.
    const res = await finance('POST', url('/assumptions/proposals'), { note: 'Market softening', items: [{ key: 'M-PRINT', value: 0.42 }, { key: 'M-LABOR', value: 0.3 }] });
    expect(res.json()).toMatchObject({ proposed: 2, replaced: 1 });

    const list = byKey((await finance('GET', url('/assumptions'))).json());
    expect(list.get('M-PRINT')).toMatchObject({ purpose: 'Margin', valueType: 'Percentage', unit: '%', active: { value: 0.45, versionNo: 1 }, proposed: { value: 0.42, versionNo: 3, note: 'Market softening' } });
    expect(list.get('M-PRINT').change).toBeCloseTo(-0.03, 10);
    expect(list.get('M-LABOR').proposed).toMatchObject({ value: 0.3 });
    // Money reads in the program's currency.
    expect(list.get('R-NAR-LOOK')).toMatchObject({ purpose: 'Revenue estimate', valueType: 'Money', unit: 'USD' });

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
    expect(all.usedBy['M-PRINT'].fallbackMargin).toBeGreaterThan(0);
    const list = byKey((await finance('GET', url('/assumptions'))).json());
    expect(list.get('M-PRINT').proposed.updatedByName).toBeTruthy();
    expect(list.get('M-PRINT').uses.fallbackMargin).toBeGreaterThan(0);
    expect(list.get('M-PRINT').misused).toBe('');
    await finance('POST', url('/assumptions/discard'), { keys: ['M-PRINT', 'M-LABOR'], note: 'Test only' });
    expect((await (await ctx.as('cluster@example.com'))('GET', url('/assumptions/impact'))).statusCode).toBe(403);
  });

  it('refuses proposals for unknown keys, adopting with nothing open, and values a purpose cannot take', async () => {
    const finance = await ctx.as('finance@example.com');
    expect((await finance('POST', url('/assumptions/proposals'), { items: [{ key: 'NOPE', value: 1 }] })).statusCode).toBe(409);
    expect((await finance('POST', url('/assumptions/adopt'), {})).statusCode).toBe(409);
    // A margin stays below 100%; a revenue estimate is never below zero.
    const margin = await finance('POST', url('/assumptions/proposals'), { items: [{ key: 'M-PRINT', value: 1 }] });
    expect(margin.statusCode).toBe(400);
    expect(margin.json().error).toMatch(/below 100%/);
    expect((await finance('POST', url('/assumptions/proposals'), { items: [{ key: 'R-NAR-LOOK', value: -5 }] })).statusCode).toBe(400);
    expect((await finance('POST', url('/assumptions'), { description: 'Too high', purpose: 'Margin', value: 1.2 })).statusCode).toBe(400);
    expect((await finance('POST', url('/assumptions'), { description: 'Negative', purpose: 'Unit cost', value: -1 })).statusCode).toBe(400);
    // A description, a purpose from the list, and a value type where the purpose leaves it open.
    expect((await finance('POST', url('/assumptions'), { description: '', purpose: 'Margin', value: 0.2 })).statusCode).toBe(400);
    expect((await finance('POST', url('/assumptions'), { description: 'No such purpose', purpose: 'Margin %', value: 0.2 })).statusCode).toBe(400);
    expect((await finance('POST', url('/assumptions'), { description: 'Type missing', purpose: 'Other', value: 3 })).statusCode).toBe(400);
  });

  it('gives a new assumption the next key, Active for adopters and as a proposal for proposers', async () => {
    const director = await ctx.as('director@example.com');
    const created = await director('POST', url('/assumptions'), { value: 0.2, purpose: 'Margin', description: 'New, adopted at once', note: 'From the bid' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ key: 'A-001', status: 'Active', versionNo: 1, valueType: 'Percentage', note: 'From the bid' });
    // A key someone sends is ignored: the app hands them out.
    const second = await director('POST', url('/assumptions'), { key: 'MINE', value: 12, purpose: 'Other', valueType: 'Number', description: 'Headcount cap' });
    expect(second.json()).toMatchObject({ key: 'A-002', valueType: 'Number' });

    const production = await ctx.as('production@example.com');
    const proposed = await production('POST', url('/assumptions'), { value: 0.1, purpose: 'Margin', description: 'New, waiting' });
    expect(proposed.json()).toMatchObject({ key: 'A-003', status: 'Proposed', versionNo: 1 });
    // A fresh proposal replaces it.
    expect((await production('POST', url('/assumptions/proposals'), { items: [{ key: 'A-003', value: 0.12 }] })).json()).toMatchObject({ proposed: 1, replaced: 1 });
    let row = byKey((await director('GET', url('/assumptions'))).json()).get('A-003');
    expect(row).toMatchObject({ description: 'New, waiting', unit: '%', active: null, proposed: { value: 0.12, versionNo: 2 }, change: null });
    // Whoever adds an assumption owns it unless they name someone on the team.
    expect(row.owner).toMatchObject({ name: 'Pat Production', onTeam: true });

    expect((await director('POST', url('/assumptions/adopt'), { keys: ['A-003'] })).json()).toMatchObject({ adopted: 1 });
    row = byKey((await director('GET', url('/assumptions'))).json()).get('A-003');
    expect(row).toMatchObject({ active: { value: 0.12, versionNo: 2 }, proposed: null });

    const cluster = await ctx.as('cluster@example.com');
    expect((await cluster('POST', url('/assumptions'), { value: 1, purpose: 'Margin', description: 'No' })).statusCode).toBe(403);
  });

  it('adds several at once, all or none', async () => {
    const director = await ctx.as('director@example.com');
    const items = [
      { description: 'Venue dressing allowance', purpose: 'Revenue estimate', value: 250000 },
      { description: 'Weekend uplift', purpose: 'Labor uplift', value: 0.5 },
      { description: 'Laptop', purpose: 'Unit cost', value: 1400 },
    ];
    const bad = await director('POST', url('/assumptions/bulk'), { items: [...items, { description: 'Too high', purpose: 'Margin', value: 1.5 }] });
    expect(bad.statusCode).toBe(400);
    const before = (await director('GET', url('/assumptions'))).json().length;
    const res = await director('POST', url('/assumptions/bulk'), { items, note: 'Opening set' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().created.map((c: any) => [c.key, c.valueType, c.status])).toEqual([['A-004', 'Money', 'Active'], ['A-005', 'Percentage', 'Active'], ['A-006', 'Money', 'Active']]);
    expect((await director('GET', url('/assumptions'))).json().length).toBe(before + 3);
    expect((await (await ctx.as('cluster@example.com'))('POST', url('/assumptions/bulk'), { items })).statusCode).toBe(403);
  });
});

describe('maintaining assumptions', () => {
  const userId = async (email: string) => (await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, email)))[0]!.id;

  it('changes description and owner in place, for adopters only, keeping the change', async () => {
    const director = await ctx.as('director@example.com');
    const key = (await director('POST', url('/assumptions'), { value: 0.3, purpose: 'Margin', description: 'Kept' })).json().key;
    const production = await ctx.as('production@example.com');
    expect((await production('PATCH', url(`/assumptions/${key}`), { description: 'Mine' })).statusCode).toBe(403);
    expect((await director('PATCH', url(`/assumptions/${key}`), {})).statusCode).toBe(400);
    expect((await director('PATCH', url('/assumptions/NOPE'), { description: 'x' })).statusCode).toBe(404);

    const finance = await userId('finance@example.com');
    const res = await director('PATCH', url(`/assumptions/${key}`), { description: 'Kept, renamed', ownerId: finance, note: 'Finance looks after it' });
    expect(res.statusCode, res.body).toBe(200);
    const row = byKey((await director('GET', url('/assumptions'))).json()).get(key);
    // Same version, same value: labels are not figures.
    expect(row).toMatchObject({ description: 'Kept, renamed', owner: { id: finance, name: 'Fran Finance', onTeam: true }, active: { versionNo: 1, value: 0.3 } });
    // An owner comes from the program team.
    expect((await director('PATCH', url(`/assumptions/${key}`), { ownerId: await userId('admin@example.com') })).statusCode).toBe(400);

    const events = (await director('GET', url(`/assumptions/${key}/events`))).json();
    expect(events[0]).toMatchObject({ kind: 'details', note: 'Finance looks after it', before: { description: 'Kept', owner: 'Dana Director' }, after: { description: 'Kept, renamed', owner: 'Fran Finance' } });
    expect(events[0].by).toBeTruthy();
  });

  it('changes purpose and value type only while nothing uses the assumption', async () => {
    const director = await ctx.as('director@example.com');
    // In use as a fallback margin: its purpose stays.
    const used = await director('PATCH', url('/assumptions/M-PRINT'), { purpose: 'Labor uplift' });
    expect(used.statusCode).toBe(409);
    expect(used.json().error).toMatch(/catalog item/);
    // Not used: the purpose changes and takes its value type with it.
    const key = (await director('POST', url('/assumptions'), { value: 0.4, purpose: 'Margin', description: 'Mislabelled' })).json().key;
    expect((await director('PATCH', url(`/assumptions/${key}`), { purpose: 'Labor uplift' })).statusCode).toBe(200);
    expect(byKey((await director('GET', url('/assumptions'))).json()).get(key)).toMatchObject({ purpose: 'Labor uplift', valueType: 'Percentage' });
    expect((await director('PATCH', url(`/assumptions/${key}`), { purpose: 'Unit cost' })).statusCode).toBe(200);
    expect(byKey((await director('GET', url('/assumptions'))).json()).get(key)).toMatchObject({ purpose: 'Unit cost', valueType: 'Money', unit: 'USD' });
    // Money can be per a unit from the Units list; a percentage can't.
    const unitOf = async () => (await director('GET', url('/reference?usage=1'))).json().find((r: any) => r.list === 'unit');
    const unit = await unitOf();
    expect((await director('PATCH', url(`/assumptions/${key}`), { perUnitId: unit.id })).statusCode).toBe(200);
    expect(byKey((await director('GET', url('/assumptions'))).json()).get(key).per).toMatchObject({ id: unit.id, name: unit.value });
    expect((await director('PATCH', url('/assumptions/M-PRINT'), { perUnitId: unit.id })).statusCode).toBe(400);
    // The Units list counts it, so the unit can't be removed from under it.
    expect((await unitOf()).usedBy).toMatch(/1 assumption/);
    expect((await director('DELETE', url(`/reference/${unit.id}`), { reason: 'Try', version: unit.version })).statusCode).toBe(409);
    // A value the new purpose can't take stops the change.
    const neg = (await director('POST', url('/assumptions'), { value: -3, purpose: 'Other', valueType: 'Number', description: 'Offset' })).json().key;
    expect((await director('PATCH', url(`/assumptions/${neg}`), { purpose: 'Unit cost' })).statusCode).toBe(409);
  });

  it('offers a field only assumptions with its purpose', async () => {
    const director = await ctx.as('director@example.com');
    const lines = (await director('GET', url('/lines'))).json();
    const line = (await director('GET', url(`/lines/${lines[0].id}`))).json();
    // A margin can't stand in as a revenue estimate, nor the other way round.
    const wrong = await director('PATCH', url(`/lines/${line.id}`), { version: line.version, revenueAssumptionKey: 'M-PRINT' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toMatch(/can't be used as a revenue estimate: its purpose is Margin/);
    expect((await director('PATCH', url(`/lines/${line.id}`), { version: line.version, marginAssumptionKey: 'R-NAR-LOOK' })).statusCode).toBe(400);
    expect((await director('PATCH', url(`/lines/${line.id}`), { version: line.version, marginAssumptionKey: 'NOPE' })).statusCode).toBe(400);
    const ok = await director('PATCH', url(`/lines/${line.id}`), { version: line.version, marginAssumptionKey: 'M-EQUIP' });
    expect(ok.statusCode, ok.body).toBe(200);

    const items = (await director('GET', url('/catalog'))).json();
    const item = items.find((i: any) => i.code === 'PRN-003');
    expect((await director('PATCH', url(`/catalog/${item.id}`), { version: item.version, fallbackMarginKey: 'R-NAR-LOOK' })).statusCode).toBe(400);
    expect((await director('PATCH', url(`/catalog/${item.id}`), { version: item.version, fallbackMarginKey: 'M-LABOR' })).statusCode).toBe(200);
  });

  it('retires an unused assumption and restores it, leaving it out of the forecast meanwhile', async () => {
    const director = await ctx.as('director@example.com');
    const key = (await director('POST', url('/assumptions'), { value: 0.25, purpose: 'Margin', description: 'Old' })).json().key;
    const at = (p: string) => url(`/assumptions/${key}${p}`);
    expect((await director('POST', at('/retire'), { note: '' })).statusCode).toBe(400);
    const production = await ctx.as('production@example.com');
    expect((await production('POST', at('/retire'), { note: 'Not needed' })).statusCode).toBe(403);

    const retired = await director('POST', at('/retire'), { note: 'Not needed' });
    expect(retired.json()).toMatchObject({ status: 'Retired', value: 0.25 });
    expect(byKey((await director('GET', url('/assumptions'))).json()).has(key)).toBe(false);
    expect(byKey((await director('GET', url('/assumptions?include=retired'))).json()).get(key)).toMatchObject({ active: null, proposed: null, retired: { value: 0.25, status: 'Retired' } });
    const input = await loadProgramInput(ctx.db, ctx.programId, 'preview');
    expect(input.assumptions.some((a) => a.id === key)).toBe(false);

    // A retired assumption can't be proposed, picked or retired twice, and its key is not handed out again.
    expect((await production('POST', url('/assumptions/proposals'), { items: [{ key, value: 0.3 }] })).statusCode).toBe(409);
    const items = (await director('GET', url('/catalog'))).json();
    const item = items.find((i: any) => i.code === 'PRN-003');
    const pick = await director('PATCH', url(`/catalog/${item.id}`), { version: item.version, fallbackMarginKey: key });
    expect(pick.statusCode).toBe(400);
    expect(pick.json().error).toMatch(/retired/);
    expect((await director('POST', at('/retire'), { note: 'Again' })).statusCode).toBe(409);
    const next = (await director('POST', url('/assumptions'), { value: 0.3, purpose: 'Margin', description: 'Next' })).json().key;
    expect(next).not.toBe(key);

    const back = await director('POST', at('/reactivate'), { note: 'Needed after all' });
    expect(back.json()).toMatchObject({ status: 'Active', value: 0.25, versionNo: 1 });
    expect((await director('POST', at('/reactivate'), { note: 'Twice' })).statusCode).toBe(409);
    const events = (await director('GET', at('/events'))).json();
    expect(events.map((e: any) => [e.kind, e.note])).toEqual([['reactivate', 'Needed after all'], ['retire', 'Not needed']]);
  });

  it('refuses to retire an assumption in use, a day type uplift included, or with an open proposal', async () => {
    const director = await ctx.as('director@example.com');
    const used = await director('POST', url('/assumptions/M-PRINT/retire'), { note: 'Try' });
    expect(used.statusCode).toBe(409);
    expect(used.body).toMatch(/catalog item/);

    // An uplift named by a day type or the overnight shift counts as a use.
    const uplift = (await director('POST', url('/assumptions'), { value: 0.5, purpose: 'Labor uplift', description: 'Sunday uplift' })).json().key;
    const { version, dayRates } = (await director('GET', url('/day-rates'))).json();
    const saved = await director('PUT', url('/day-rates'), {
      version,
      dayRates: {
        dayTypes: [{ name: 'Sunday', weekdays: [0], holidays: false, clientUpliftId: uplift }],
        holidays: [],
        shifts: dayRates.shifts.map((x: any) => (x.standard ? x : { ...x, supplierUpliftId: uplift })),
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(byKey((await director('GET', url('/assumptions'))).json()).get(uplift).uses.uplift).toBe(2);
    const inDayType = await director('POST', url(`/assumptions/${uplift}/retire`), { note: 'Try' });
    expect(inDayType.statusCode).toBe(409);
    expect(inDayType.json().error).toMatch(/2 day type or shift uplifts/);

    const open = (await director('POST', url('/assumptions'), { value: 1, purpose: 'Other', valueType: 'Number', description: 'Open' })).json().key;
    const production = await ctx.as('production@example.com');
    await production('POST', url('/assumptions/proposals'), { items: [{ key: open, value: 2 }] });
    const res = await director('POST', url(`/assumptions/${open}/retire`), { note: 'Try' });
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatch(/open proposal/);
  });

  it('copies assumptions into a new program at their adopted value, owned by whoever makes the copy', async () => {
    const admin = await ctx.as('admin@example.com');
    const source = (await admin('GET', url(''))).json();
    const res = await admin('POST', '/programs', {
      code: 'ASM-COPY', name: 'Copy', client: 'Test client', currency: source.currency, asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 6,
      copyFrom: { programId: ctx.programId, parts: ['lists', 'assumptions'] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const copied = byKey((await admin('GET', `/programs/${res.json().id}/assumptions?include=retired`)).json());
    const here = byKey((await admin('GET', url('/assumptions'))).json());
    // Every assumption with an adopted value comes across as version 1; retired and never-adopted ones stay behind.
    expect([...copied.keys()].sort()).toEqual([...here.values()].filter((r: any) => r.active).map((r: any) => r.key).sort());
    const print = copied.get('M-PRINT');
    expect(print).toMatchObject({ purpose: 'Margin', description: here.get('M-PRINT').description, active: { versionNo: 1, value: here.get('M-PRINT').active.value }, proposed: null });
    expect(print.owner.name).toBe('Alex Admin');
    // A per-unit follows by name into the new program's Units list.
    const per = [...here.values()].find((r: any) => r.per && r.active);
    expect(copied.get(per.key).per.name).toBe(per.per.name);
    expect(copied.get(per.key).per.id).not.toBe(per.per.id);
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
    const s = input.settings;
    const created = await createReferenceProgram(
      admin,
      {
        code: `ENG-${name}`.slice(0, 32), name: s.name, client: s.client ?? '', currency: s.currency, asOfDate: s.asOfDate,
        phasingStart: s.phasingStart, phasingMonths: s.phasingMonths, contingencyBudget: s.contingencyBudget, managementReservePct: s.managementReservePct,
      },
      input,
    );
    const programId = created.id;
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

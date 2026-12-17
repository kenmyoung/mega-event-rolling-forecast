// Imports, snapshots and the final guards: imports match names as the
// program's lists and records have them, snapshots keep links, a role in an
// approved copy counts as use, and the integrity check finds what the database
// cannot. Values are fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { integrityCheck } from '../src/db/integrity.js';
import { readCsv } from '../src/imports/csv.js';
import { planRecords, type CurrentRecords } from '../src/imports/records.js';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });
const url = (p: string) => `/programs/${ctx.programId}${p}`;
const weeks = { '2029-06-04': 1, '2029-06-11': 1 };

async function position(area: string) {
  const director = await ctx.as('director@example.com');
  const roleItemId = ((await ctx.pick('LAB-SUP')) as { itemId: string }).itemId;
  const res = await director('POST', url('/team/positions'), { workstreamId: await ctx.listId('workstream', area), title: 'Coordinator', roleItemId, annualSalary: 100_000, weeks });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; code: string; version: number };
}

async function importCsv(kind: string, csv: string, columns: Record<string, string>) {
  const finance = await ctx.as('finance@example.com');
  const up = await ctx.app.inject({
    method: 'POST', url: url(`/imports/records?kind=${kind}&fileName=${kind}.csv`), payload: Buffer.from(csv),
    headers: { 'content-type': 'text/csv' }, cookies: { rf_session: await ctx.cookie('finance@example.com') },
  });
  expect(up.statusCode, up.body).toBe(201);
  const imp = up.json();
  const preview = (await finance('POST', url(`/imports/${imp.id}/preview`), { sheet: imp.sheets[0].name, headerRow: 1, columns, defaults: {} })).json();
  return { preview, commit: () => finance('POST', url(`/imports/${imp.id}/commit`), { version: preview.version }), detail: async () => (await finance('GET', url(`/imports/${imp.id}`))).json() };
}

describe('record imports', () => {
  it('match line codes ignoring capitals and end spaces, and put a client invoice on a line or on a team', async () => {
    const director = await ctx.as('director@example.com');
    const line = (await director('GET', url('/lines'))).json().find((l: any) => l.model !== 'Expense');
    await position('Invoice team');
    const csv = ['Ref,Line,Workstream,Amount', `INV-P10-1, ${line.code.toLowerCase()} ,,100`, 'INV-P10-2,,invoice TEAM,200', `INV-P10-3,${line.code},Invoice team,300`, 'INV-P10-4,,,400', 'INV-P10-5,,No such team,500'].join('\n');
    const { preview, commit, detail } = await importCsv('client_commitments', csv, { reference: 'A', line: 'B', workstream: 'C', amount: 'D' });
    expect(preview.records.map((r: any) => [r.key, r.fields.line, r.fields.workstream])).toEqual([['INV-P10-1', line.code, ''], ['INV-P10-2', '', 'Invoice team']]);
    expect(preview.log.filter((l: any) => l.level === 'error').map((l: any) => l.message)).toEqual([
      'INV-P10-3: give a line or a workstream, not both',
      'INV-P10-4: give a line or a workstream, one of the two',
      'INV-P10-5: No such team is not a workstream with a team on the team plan',
    ]);
    // A layout that maps neither is refused.
    const finance = await ctx.as('finance@example.com');
    const bad = (await finance('POST', url(`/imports/${preview.id}/preview`), { sheet: 'client_commitments', headerRow: 1, columns: { reference: 'A', amount: 'D' }, defaults: {} })).json();
    expect(bad.log.map((l: any) => l.message)).toContain("Map a column for 'line' or 'workstream'");
    // Only the two good rows, in a file of their own.
    const ok = await importCsv('client_commitments', csv.split('\n').slice(0, 3).join('\n'), { reference: 'A', line: 'B', workstream: 'C', amount: 'D' });
    expect((await ok.commit()).statusCode).toBe(200);
    const invoices = (await director('GET', url('/commitments'))).json().filter((c: any) => c.reference.startsWith('INV-P10'));
    expect(invoices.map((c: any) => [c.reference, c.lineCode, c.team])).toEqual([['INV-P10-1', line.code, ''], ['INV-P10-2', '', 'Invoice team']]);
    // The integrity check runs after the commit and its result is in the load log.
    expect((await ok.detail()).log.at(-1)).toMatchObject({ type: 'integrity', level: 'info', message: 'Integrity check after this import: nothing to put right.' });
    void detail;
  });

  it('find a person by name, and by position code when a move left the name on two positions', () => {
    const sheets = readCsv(Buffer.from(['Name,Position,Cost,Paid', 'Ann,,Kit,10', 'Bob,,Kit,20', 'bob,p-002 ,Kit,30', 'Bob,P-009,Kit,40', 'Cy,,Kit,50'].join('\n')), 'x.csv');
    const current: CurrentRecords = {
      lines: new Map(), existing: new Map(), pos: new Map(),
      people: new Map([
        ['ann', [{ id: 'a', name: 'Ann', position: 'P-001' }]],
        ['bob', [{ id: 'b1', name: 'Bob', position: 'P-001' }, { id: 'b2', name: 'Bob', position: 'P-002' }]],
        ['cy', [{ id: 'c1', name: 'Cy', position: 'P-003' }, { id: 'c2', name: 'Cy', position: 'P-003' }]],
      ]),
      rules: new Map([['kit', { id: 'r', name: 'Kit' }]]),
    };
    const plan = planRecords(sheets, { kind: 'one_time_costs', sheet: sheets[0]!.name, headerRow: 1, columns: { person: 'A', position: 'B', rule: 'C', actual: 'D' }, defaults: {}, note: '' }, current);
    expect(plan.records.map((r) => [r.key, r.fields.actual])).toEqual([['Ann|P-001|Kit', 10], ['Bob|P-002|Kit', 30]]);
    expect(plan.log.filter((l) => l.level === 'error').map((l) => l.message)).toEqual([
      'Bob: Bob is on more than one position (P-001, P-002). Map the position code too.',
      'Bob: Bob is not on position P-009. Their positions are P-001, P-002.',
      'Cy: more than one person called Cy is on P-003. Rename one on the team plan first.',
    ]);
  });
});

describe('snapshots keep links', () => {
  it('match workstreams by link and show the names they have today', async () => {
    const finance = await ctx.as('finance@example.com');
    const director = await ctx.as('director@example.com');
    const snap = (await finance('POST', url('/snapshots'), { label: 'Before rename' })).json();
    const lines = (await director('GET', url('/lines'))).json();
    const workstream = lines[0].workstream as string;
    const id = await ctx.listId('workstream', workstream);
    const list = (await director('GET', url('/reference?list=workstream'))).json();
    const item = list.find((r: any) => r.id === id);
    expect((await director('PATCH', url(`/reference/${id}`), { value: `${workstream} renamed`, version: item.version })).statusCode).toBe(200);

    const cmp = (await finance('GET', url(`/snapshots/compare?from=${snap.id}&to=live&level=workstream`))).json();
    expect(cmp.matchedBy).toBe('link');
    const row = cmp.rows.find((r: any) => r.key === `${workstream} renamed`);
    expect(row).toMatchObject({ status: 'both', delta: { gp: 0 } });
    expect(cmp.rows.some((r: any) => r.key === workstream)).toBe(false);
    expect(Object.keys(cmp.bridge.steps)).toContain(`${workstream} renamed`);
    expect(cmp.bridge.steps[`${workstream} renamed`].gp).toBeCloseTo(0, 6);
    // The cockpit bridge from the latest snapshot does not see the rename as movement either.
    const cockpit = (await finance('GET', url('/cockpit'))).json();
    expect(cockpit.bridge.steps[workstream]).toBeUndefined();

    // A snapshot from before links were kept matches by name.
    await ctx.client.query(`insert into snapshots (program_id, label, kind, revenue_eac, cost_eac, gross_profit, input, result) select program_id, 'Old', kind, revenue_eac, cost_eac, gross_profit, input, result from snapshots where id = $1`, [snap.id]);
    const old = (await finance('GET', url('/snapshots'))).json().find((s: any) => s.label === 'Old');
    const byName = (await finance('GET', url(`/snapshots/compare?from=${old.id}&to=live&level=workstream`))).json();
    expect(byName.matchedBy).toBe('name');
    expect(byName.rows.find((r: any) => r.key === workstream)).toMatchObject({ status: 'removed' });
  });

  it('take only listed kinds, and a month-end month as YYYY-MM', async () => {
    const insert = (kind: string, period: string | null) =>
      ctx.client.query(`insert into snapshots (program_id, label, kind, period, revenue_eac, cost_eac, gross_profit, input, result) values ($1, 'x', $2, $3, 0, 0, 0, '{}', '{}')`, [ctx.programId, kind, period]);
    await expect(insert('weekly', null)).rejects.toThrow(/snapshots_kind_listed/);
    await expect(insert('month_end', '2029-13')).rejects.toThrow(/snapshots_period_month/);
    await expect(insert('month_end', null)).rejects.toThrow(/snapshots_period_month/);
  });
});

describe('imports in the database', () => {
  it('take only listed kinds and statuses', async () => {
    const insert = (kind: string, status: string) =>
      ctx.client.query(`insert into imports (program_id, kind, file_name, sha256, status, sheets) values ($1, $2, 'x.csv', 'x', $3, '[]')`, [ctx.programId, kind, status]);
    await expect(insert('payroll', 'uploaded')).rejects.toThrow(/imports_kind_listed/);
    await expect(insert('rate_card', 'parked')).rejects.toThrow(/imports_status_listed/);
  });
});

describe('a charge-out role in an approved copy', () => {
  it('counts as use, so the item cannot be removed while a revision is open', async () => {
    const director = await ctx.as('director@example.com');
    const p = await position('Role use team');
    const made = await director('POST', url('/catalog'), { code: 'P10-ROLE', description: 'Spare role', unitId: await ctx.listId('unit', 'day'), pricing: 'Labor' });
    expect(made.statusCode, made.body).toBe(201);
    const spare = made.json();
    // As if the team's revision had snapshotted the position with this role.
    await ctx.client.query(`update team_workstreams set tier = 'Approved', revision = 'draft' where workstream_id = $1`, [await ctx.listId('workstream', 'Role use team')]);
    await ctx.client.query(`update team_positions set approved = jsonb_build_object('roleItemId', $1::text, 'weeks', '{}'::jsonb) where id = $2`, [spare.id, p.id]);
    const item = (await director('GET', url('/catalog'))).json().find((i: any) => i.id === spare.id);
    const del = await director('DELETE', url(`/catalog/${spare.id}`), { reason: 'Not needed', version: item.version });
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toMatch(/team position as approved/);
  });
});

describe('the integrity check', () => {
  it('finds live records that link to removed ones, links across programs and broken rules, and shows them to system admins', async () => {
    const before = await integrityCheck(ctx.db);
    const director = await ctx.as('director@example.com');
    const line = (await director('GET', url('/lines'))).json()[0];
    // A list value removed under a live line, by hand.
    const unused = await ctx.listId('workstream', 'Removed by hand');
    await ctx.client.query(`update forecast_lines set workstream_id = $1 where id = $2`, [unused, line.id]);
    await ctx.client.query(`update reference_items set deleted_at = now() where id = $1`, [unused]);
    // A person who replaces someone on another position.
    const hr = await ctx.as('hr@example.com');
    const [a, b] = [await position('Integrity A'), await position('Integrity B')];
    const left = (await hr('POST', url('/team/people'), { positionId: a.id, name: 'Person I', startDate: '2029-06-04' })).json();
    const next = (await hr('POST', url('/team/people'), { positionId: b.id, name: 'Person J', startDate: '2029-06-11' })).json();
    await ctx.client.query(`update team_people set replaces_id = $1 where id = $2`, [left.id, next.id]);

    const after = await integrityCheck(ctx.db);
    const found = new Map(after.findings.map((f) => [f.key, f]));
    expect(found.get('removed:forecast_lines.workstream_id')).toMatchObject({ count: 1, examples: [{ table: 'forecast_lines', id: line.id }] });
    expect(found.get('removed:forecast_lines.workstream_id')!.label).toBe('Forecast lines that link to a removed list value (workstream_id)');
    expect(found.get('person-replaces-other-position')).toMatchObject({ count: 1, examples: [{ table: 'team_people', id: next.id }] });
    expect(after.total).toBe(before.total + 2);

    // System admins see it; nobody else may run it.
    const admin = await ctx.as('admin@example.com');
    expect((await admin('GET', '/admin/integrity')).json()).toMatchObject({ total: after.total });
    expect((await director('GET', '/admin/integrity')).statusCode).toBe(403);

    // Put right, it is back to what it was.
    await ctx.client.query(`update team_people set replaces_id = null where id = $1`, [next.id]);
    await ctx.client.query(`update forecast_lines set workstream_id = $1 where id = $2`, [await ctx.listId('workstream', line.workstream), line.id]);
    expect((await integrityCheck(ctx.db)).total).toBe(before.total);
  });

  it('finds nothing to put right in the demo program', async () => {
    expect((await integrityCheck(ctx.db)).findings).toEqual([]);
  });
});

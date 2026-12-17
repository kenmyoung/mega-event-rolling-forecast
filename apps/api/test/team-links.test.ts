// The team plan as links: each workstream's team has one tier moved by the
// line steps, positions get their codes from the app, people move and are
// pasted, and client invoices can go on a team. Values are fictional; the
// demo program's as-of date is 2029-03-31.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (p: string) => `/programs/${ctx.programId}${p}`;
const weeks = { '2029-06-04': 2, '2029-06-11': 2, '2029-06-18': 2, '2029-06-25': 2 };

async function add(area: string, extra: Record<string, unknown> = {}) {
  const director = await ctx.as('director@example.com');
  const roleItemId = ((await ctx.pick('LAB-SUP')) as { itemId: string }).itemId;
  const res = await director('POST', url('/team/positions'), { workstreamId: await ctx.listId('workstream', area), title: 'Coordinator', roleItemId, annualSalary: 100_000, weeks, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; code: string; version: number };
}
async function team(area: string) {
  const director = await ctx.as('director@example.com');
  const view = (await director('GET', url('/team'))).json();
  return { view, area: view.areas.find((a: any) => a.area === area), positions: view.positions.filter((p: any) => p.area === area) };
}
async function step(area: string, name: string, email = 'director@example.com') {
  const send = await ctx.as(email);
  const { area: t } = await team(area);
  return send('POST', url(`/team/teams/${t.teamId}/steps/${name}`), { version: t.version });
}

describe('a workstream team matures as one', () => {
  it('starts at Allowance and walks the steps, with open seats one step less firm', async () => {
    await add('Logistics');
    let { area, positions } = await team('Logistics');
    expect(area).toMatchObject({ tier: 'Allowance', revision: null, locked: null, steps: [{ step: 'ready', label: 'Mark estimate ready' }] });
    expect(positions[0]).toMatchObject({ tier: 'Allowance', pending: false });
    // Production may not maintain the team plan.
    expect((await step('Logistics', 'ready', 'production@example.com')).statusCode).toBe(403);
    expect((await step('Logistics', 'submit')).json().error).toBe('Mark the estimate ready first.');
    expect((await step('Logistics', 'ready')).statusCode).toBe(200);
    expect((await step('Logistics', 'submit')).statusCode).toBe(200);
    expect((await step('Logistics', 'approve')).statusCode).toBe(200);
    ({ area, positions } = await team('Logistics'));
    expect(area).toMatchObject({ tier: 'Approved', revision: null, steps: [{ step: 'revise' }] });
    expect(area.locked).toMatch(/approved by the client/);
    expect(positions[0].tier).toBe('Approved');
  });

  it('locks what the client approved, but never filling seats or pay', async () => {
    const director = await ctx.as('director@example.com');
    const { positions } = await team('Logistics');
    const p = positions[0];
    const locked = await director('PATCH', url(`/team/positions/${p.id}`), { version: p.version, weeks: { '2029-06-04': 3 } });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error).toMatch(/Start a revision/);
    expect((await director('PATCH', url(`/team/positions/${p.id}`), { version: p.version, chargedShare: 0.5 })).statusCode).toBe(409);
    // Sending the same values back is not a change.
    expect((await director('PATCH', url(`/team/positions/${p.id}`), { version: p.version, title: 'Lead coordinator', weeks: p.weeks, chargedShare: p.chargedShare })).statusCode).toBe(200);
    // No new position, no deletion, no matching the plan to people.
    expect((await director('POST', url('/team/positions'), { workstreamId: await ctx.listId('workstream', 'Logistics'), title: 'Extra', weeks })).statusCode).toBe(409);
    const cur = (await team('Logistics')).positions[0];
    expect((await director('DELETE', url(`/team/positions/${cur.id}`), { version: cur.version, reason: 'Test only' })).statusCode).toBe(409);
    expect((await director('POST', url(`/team/positions/${cur.id}/match-people`), { version: cur.version })).statusCode).toBe(409);
    // People, pay and payroll are never locked.
    const hr = await ctx.as('hr@example.com');
    const person = await hr('POST', url('/team/people'), { positionId: cur.id, name: 'Person L', startDate: '2029-06-04', annualSalary: 95_000 });
    expect(person.statusCode, person.body).toBe(201);
    expect((await hr('POST', url('/team/actuals'), { positionId: cur.id, personId: person.json().id, month: '2029-06', days: 20, cost: 8_000 })).statusCode).toBe(200);
    // A position stays with its approved team.
    const moved = await director('PATCH', url(`/team/positions/${cur.id}`), { version: cur.version, workstreamId: await ctx.listId('workstream', 'Central') });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error).toMatch(/stay with it/);
  });

  it('keeps the approved headcount in the forecast while a revision is open', async () => {
    const director = await ctx.as('director@example.com');
    const before = (await team('Logistics')).area;
    expect((await step('Logistics', 'revise')).statusCode).toBe(200);
    let { area, positions } = await team('Logistics');
    expect(area).toMatchObject({ tier: 'Approved', revision: 'draft', locked: null });
    const p = positions[0];
    // Double the headcount in the revision: the forecast still counts what the client approved.
    const doubled = Object.fromEntries(Object.entries(p.weeks).map(([w, n]) => [w, (n as number) * 2]));
    expect((await director('PATCH', url(`/team/positions/${p.id}`), { version: p.version, weeks: doubled })).statusCode).toBe(200);
    // A position added in the revision costs money and earns nothing until approved.
    const added = await add('Logistics', { title: 'Revision seat' });
    ({ area, positions } = await team('Logistics'));
    expect(positions.find((x: any) => x.id === added.id)).toMatchObject({ pending: true, revenue: 0 });
    expect(area.revenue).toBeCloseTo(before.revenue, 2);
    // The approved position cannot be removed during the revision.
    const kept = positions.find((x: any) => x.id === p.id);
    expect((await director('DELETE', url(`/team/positions/${kept.id}`), { version: kept.version, reason: 'Test only' })).json().error).toMatch(/Set its headcount to zero/);
    expect((await step('Logistics', 'submit')).statusCode).toBe(200);
    expect((await step('Logistics', 'approve')).statusCode).toBe(200);
    ({ area, positions } = await team('Logistics'));
    expect(area).toMatchObject({ tier: 'Approved', revision: null });
    expect(positions.find((x: any) => x.id === added.id)).toMatchObject({ pending: false });
    expect(area.revenue).toBeGreaterThan(before.revenue);
  });

  it('takes client invoices on a team as Actual, and flags invoicing above its revenue', async () => {
    const finance = await ctx.as('finance@example.com');
    const { area } = await team('Logistics');
    const res = await finance('POST', url('/commitments'), { reference: 'TEAM-INV-1', teamId: area.teamId, amount: 1_000, date: '2029-06-30' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ teamId: area.teamId, team: 'Logistics', lineCode: '', lineId: null });
    expect((await finance('POST', url('/commitments'), { reference: 'TEAM-INV-2', amount: 5 })).statusCode).toBe(400);
    let t = (await team('Logistics')).area;
    expect(t).toMatchObject({ invoiced: 1_000, revActual: 1_000, invoicedAboveRevenue: false });
    expect(t.revenue).toBeCloseTo(area.revenue, 2);
    const listed = (await finance('GET', url(`/commitments?teamId=${area.teamId}`))).json();
    expect(listed.map((c: any) => c.reference)).toEqual(['TEAM-INV-1']);
    const big = await finance('POST', url('/commitments'), { reference: 'TEAM-INV-3', teamId: area.teamId, amount: area.revenue * 2 });
    expect(big.statusCode).toBe(201);
    t = (await team('Logistics')).area;
    expect(t.invoicedAboveRevenue).toBe(true);
    const cockpit = (await finance('GET', url('/cockpit'))).json();
    expect(cockpit.attention.linesInvoicedAboveRevenue).toBeGreaterThanOrEqual(1);
    expect((await finance('DELETE', url(`/commitments/${big.json().id}`), { version: big.json().version, reason: 'Test' })).statusCode).toBe(200);
    // A workstream whose team has invoices is in use.
    const admin = await ctx.as('admin@example.com');
    const lists = (await admin('GET', url('/reference?list=workstream&usage=1'))).json();
    expect(lists.find((w: any) => w.value === 'Logistics').usedBy).toMatch(/team position/);
  });
});

describe('position rules', () => {
  it('keeps employment while a position has people, and moves a position between workstreams only while both teams are open', async () => {
    const director = await ctx.as('director@example.com');
    const hr = await ctx.as('hr@example.com');
    const p = await add('Signage');
    expect((await hr('POST', url('/team/people'), { positionId: p.id, name: 'Person S', startDate: '2029-06-04' })).statusCode).toBe(201);
    let cur = (await team('Signage')).positions[0];
    const refused = await director('PATCH', url(`/team/positions/${p.id}`), { version: cur.version, employment: 'Contractor' });
    expect(refused.json().error).toMatch(/has people on it, so it stays an Employee position/);
    // Signage is at Allowance and Central is open, so the position can move; it joins Central's team.
    const res = await director('PATCH', url(`/team/positions/${p.id}`), { version: cur.version, workstreamId: await ctx.listId('workstream', 'Central') });
    expect(res.statusCode, res.body).toBe(200);
    cur = (await team('Central')).positions.find((x: any) => x.id === p.id);
    expect(cur.area).toBe('Central');
  });

  it('refuses to delete the only position a one-time cost picks, and takes a deleted one off the cost', async () => {
    const director = await ctx.as('director@example.com');
    const a = await add('Accreditation');
    const b = await add('Accreditation');
    const [key] = [(await director('POST', url('/assumptions'), { value: 500, purpose: 'Unit cost', description: 'Kit' })).json().key];
    const rule = await director('POST', url('/team/one-time-rules'), { name: 'Kit', basis: 'Per person', assumptionKey: key, appliesTo: 'Positions', positionIds: [a.id, b.id] });
    expect(rule.statusCode, rule.body).toBe(201);
    // Names are unique ignoring capitals and end spaces.
    expect((await director('POST', url('/team/one-time-rules'), { name: ' kit ', basis: 'Per person', assumptionKey: key })).statusCode).toBe(409);
    expect((await director('DELETE', url(`/team/positions/${a.id}`), { version: a.version, reason: 'Not needed' })).statusCode).toBe(200);
    let view = (await team('Accreditation')).view;
    expect(view.oneTime.rules.find((r: any) => r.name === 'Kit').positionIds).toEqual([b.id]);
    const refused = await director('DELETE', url(`/team/positions/${b.id}`), { version: b.version, reason: 'Not needed' });
    expect(refused.json().error).toMatch(/is the only position the one-time cost "Kit" picks/);
    view = (await team('Accreditation')).view;
    expect(view.oneTime.rules.find((r: any) => r.name === 'Kit').assumptionKey).toBe(key);
  });
});

describe('people', () => {
  it('replaces someone on the same position who has a last day, once', async () => {
    const hr = await ctx.as('hr@example.com');
    const p = await add('Transport');
    const q = await add('Transport');
    const a = (await hr('POST', url('/team/people'), { positionId: p.id, name: 'Person A', startDate: '2029-06-04' })).json();
    let res = await hr('POST', url('/team/people'), { positionId: p.id, name: 'Person B', startDate: '2029-06-18', replacesId: a.id });
    expect(res.json().error).toMatch(/has no last day/);
    expect((await hr('POST', url(`/team/people/${a.id}/departure`), { endDate: '2029-06-15', endReason: 'Resigned', version: a.version })).statusCode).toBe(200);
    res = await hr('POST', url('/team/people'), { positionId: q.id, name: 'Person B', startDate: '2029-06-18', replacesId: a.id });
    expect(res.json().error).toMatch(/is on another position/);
    res = await hr('POST', url('/team/people'), { positionId: p.id, name: 'Person B', startDate: '2029-06-18', replacesId: a.id });
    expect(res.statusCode, res.body).toBe(201);
    expect((await hr('POST', url('/team/people'), { positionId: p.id, name: 'Person C', startDate: '2029-06-18', replacesId: a.id })).json().error).toMatch(/Person B already replaces Person A/);
    // The same name starting the same day twice on one position is one person entered twice.
    expect((await hr('POST', url('/team/people'), { positionId: p.id, name: ' person b', startDate: '2029-06-18' })).statusCode).toBe(409);
    // Someone others replace is not deleted.
    const cur = (await team('Transport')).positions.find((x: any) => x.id === p.id).people.find((x: any) => x.id === a.id);
    expect((await hr('DELETE', url(`/team/people/${a.id}`), { version: cur.version, reason: 'Test only' })).json().error).toMatch(/Person B replaces this person/);
  });

  it('moves a person to another position from a day, with no one-time costs on the new one', async () => {
    const hr = await ctx.as('hr@example.com');
    const from = await add('Venue ops');
    const to = await add('Venue ops');
    const x = (await hr('POST', url('/team/people'), { positionId: from.id, name: 'Person M', startDate: '2029-06-04', annualSalary: 90_000 })).json();
    expect((await hr('POST', url(`/team/people/${x.id}/move`), { positionId: from.id, startDate: '2029-06-18', version: x.version })).statusCode).toBe(400);
    const res = await hr('POST', url(`/team/people/${x.id}/move`), { positionId: to.id, startDate: '2029-06-18', version: x.version });
    expect(res.statusCode, res.body).toBe(201);
    const { positions } = await team('Venue ops');
    const left = positions.find((p: any) => p.id === from.id).people[0];
    const joined = positions.find((p: any) => p.id === to.id).people[0];
    expect(left).toMatchObject({ endDate: '2029-06-17', endReason: 'Moved' });
    expect(joined).toMatchObject({ name: 'Person M', startDate: '2029-06-18', movedFromId: x.id, movedIn: true, annualSalary: 90_000, oneTime: [] });
    const again = await hr('POST', url(`/team/people/${x.id}/move`), { positionId: to.id, startDate: '2029-06-20', version: left.version });
    expect(again.statusCode).toBe(400);
    // The record moved from is kept while the move stands.
    expect((await hr('DELETE', url(`/team/people/${x.id}`), { version: left.version, reason: 'Test only' })).json().error).toMatch(/was moved from this record/);
  });

  it('pastes several people on positions named by code, taking pay only from someone who may see it', async () => {
    const p = await add('Paste');
    const production = await ctx.as('production@example.com');
    const people = [
      { positionCode: p.code.toLowerCase(), name: 'Person P1', startDate: '2029-06-04', annualSalary: 80_000 },
      { positionCode: p.code, name: 'Person P2', startDate: '2029-06-11', status: 'Offer', fte: 0.5 },
    ];
    expect((await production('POST', url('/team/people/bulk'), { people })).statusCode).toBe(403);
    const hr = await ctx.as('hr@example.com');
    expect((await hr('POST', url('/team/people/bulk'), { people: [{ ...people[0], positionCode: 'NOPE' }] })).json().error).toMatch(/No position has the code NOPE/);
    const res = await hr('POST', url('/team/people/bulk'), { people });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().created).toBe(2);
    expect((await hr('POST', url('/team/people/bulk'), { people })).statusCode).toBe(409);
    const staffing = (await hr('GET', url('/team/staffing'))).json();
    const seat = staffing.positions.find((x: any) => x.id === p.id);
    expect(seat.people.map((x: any) => [x.name, x.annualSalary, x.status, x.fte])).toEqual([['Person P1', 80_000, 'Confirmed', 1], ['Person P2', 0, 'Offer', 0.5]]);
  });
});

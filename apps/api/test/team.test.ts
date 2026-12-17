// Team plan: positions with weekly headcount, priced into the forecast, with
// individual pay limited to pay.view. Values are fictional. The demo program's
// as-of date is 2029-03-31, so plans here start after it.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (p: string) => `/programs/${ctx.programId}${p}`;

/** A position as the API takes it: its workstream and charge-out role picked by name and code. */
async function body(p: Record<string, unknown> & { area: string; roleCode?: string }) {
  const { area, roleCode, ...rest } = p;
  return { ...rest, workstreamId: await ctx.listId('workstream', area), roleItemId: roleCode ? ((await ctx.pick(roleCode)) as { itemId: string }).itemId : null };
}

const position = {
  area: 'Central', title: 'Team lead', employment: 'Employee', roleCode: 'LAB-SUP',
  annualSalary: 130_000, benefitsAssumptionKey: 'A-001', bonusAssumptionKey: 'A-002',
  weeks: { '2029-06-04': 1, '2029-06-11': 1, '2029-06-18': 2 },
};

describe('team plan', () => {
  let id = '';
  let before: { revenueEac: number; costEac: number };

  it('lets a director add a position once assumptions exist', async () => {
    const director = await ctx.as('director@example.com');
    before = (await director('GET', url('/cockpit'))).json().kpis;
    expect((await director('POST', url('/team/positions'), await body(position))).statusCode).toBe(400); // unknown assumption
    // The app gives each new assumption the next key.
    for (const [key, value] of [['A-001', 0.3], ['A-002', 0.1]] as const)
      expect((await director('POST', url('/assumptions'), { value, purpose: 'Team cost rate', description: 'Team pay' })).json()).toMatchObject({ key, status: 'Active' });
    const res = await director('POST', url('/team/positions'), await body(position));
    expect(res.statusCode, res.body).toBe(201);
    id = res.json().id;
    // The app gives the code.
    expect(res.json().code).toBe('P-001');
    // A workstream must be a value of the Workstreams list, and a charge-out role an item priced as Labor.
    const notAWorkstream = await director('POST', url('/team/positions'), { ...(await body(position)), workstreamId: await ctx.listId('unit', 'each') });
    expect(notAWorkstream.json().error).toMatch(/not in the Workstreams list/);
    const print = ((await ctx.pick('PRN-001')) as { itemId: string }).itemId;
    expect((await director('POST', url('/team/positions'), { ...(await body(position)), roleItemId: print })).json().error).toMatch(/A charge-out role is an item priced as Labor/);
  });

  it('prices the position and adds a team line to the cockpit', async () => {
    const director = await ctx.as('director@example.com');
    const team = (await director('GET', url('/team'))).json();
    expect(team.canSeePay).toBe(true);
    expect(team.settings).toMatchObject({ daysPerWeek: 5, workingDaysPerYear: 260 });
    const p = team.positions[0];
    expect(p.days).toBe(20);
    expect(p.loadedDayCost).toBeCloseTo((130_000 * 1.3) / 260, 6);
    expect(p.bonus).toBeCloseTo((130_000 * 0.1 * 20) / 260, 6);
    expect(p.revenue).toBeCloseTo(20 * p.clientRate, 6);
    expect(p.clientRate).toBeGreaterThan(0);

    const cockpit = (await director('GET', url('/cockpit'))).json();
    expect(cockpit.kpis.revenueEac).toBeCloseTo(before.revenueEac + p.revenue, 2);
    expect(cockpit.kpis.costEac).toBeCloseTo(before.costEac + p.cost, 2);
    const teamRow = cockpit.venues.find((v: { id: string }) => v.id === 'team');
    expect(teamRow).toMatchObject({ lines: 1 });
    expect(teamRow.workstreams).toHaveLength(1);
    expect(teamRow.workstreams[0]).toMatchObject({ name: 'Central', lines: 1 });
    expect(teamRow.workstreams[0].revenueEac).toBeCloseTo(teamRow.revenueEac, 2);
    expect(cockpit.workstreams.find((w: { name: string }) => w.name === 'Central').revenueEac).toBeCloseTo(p.revenue, 2);
  });

  it('charges a share, skips uncharged dates, and keeps the cost', async () => {
    const director = await ctx.as('director@example.com');
    const cur = (await director('GET', url('/team'))).json().positions[0];
    const res = await director('PATCH', url(`/team/positions/${id}`), { version: cur.version, chargedShare: 0.5, unchargedWindows: [{ from: '2029-06-01', to: '2029-06-08' }] });
    expect(res.statusCode, res.body).toBe(200);
    const p = (await director('GET', url('/team'))).json().positions[0];
    expect(p.chargedDays).toBe((20 - 5) * 0.5);
    expect(p.cost).toBeCloseTo(cur.cost, 6);
    expect((await director('PATCH', url(`/team/positions/${id}`), { version: cur.version, title: 'Stale' })).statusCode).toBe(409);
  });

  it('hides individual pay from cost roles without pay.view and keeps others out', async () => {
    const production = await ctx.as('production@example.com');
    const team = (await production('GET', url('/team'))).json();
    expect(team.canSeePay).toBe(false);
    expect(team.canManage).toBe(false);
    const p = team.positions[0];
    expect(p.annualSalary).toBeUndefined();
    expect(p.cost).toBeUndefined();
    expect(Object.values(p.months).every((m: any) => m.cost === undefined)).toBe(true);
    expect(team.areas[0].cost).toBeUndefined();
    expect(team.totals.revenue).toBeGreaterThan(0);
    expect((await production('PATCH', url(`/team/positions/${id}`), { version: 1, title: 'x' })).statusCode).toBe(403);
    expect((await production('GET', url('/team/actuals'))).statusCode).toBe(403);
    const cluster = await ctx.as('cluster@example.com');
    expect((await cluster('GET', url('/team'))).statusCode).toBe(403);
  });

  it('uses recorded actuals in place of the plan for their month', async () => {
    const finance = await ctx.as('finance@example.com');
    const res = await finance('POST', url('/team/actuals'), { positionId: id, month: '2029-06', days: 18, cost: 15_000, source: 'Payroll' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await finance('POST', url('/team/actuals'), { positionId: id, month: '2029-06', days: 18, cost: 16_000 })).json().version).toBe(2);
    const p = (await finance('GET', url('/team'))).json().positions[0];
    expect(p.months['2029-06']).toMatchObject({ days: 18, cost: 16_000 + p.bonus, actual: true });
    expect(p.actualCost).toBe(16_000);
    const director = await ctx.as('director@example.com');
    const cur = (await director('GET', url('/team'))).json().positions[0];
    expect((await director('DELETE', url(`/team/positions/${id}`), { version: cur.version, reason: 'Not needed' })).statusCode).toBe(409);
  });

  it('estimates cost from the role rate and fallback margin when salary is blank, and flags it', async () => {
    const director = await ctx.as('director@example.com');
    const res = await director('POST', url('/team/positions'), await body({ ...position, annualSalary: 0, weeks: { '2029-07-02': 1 } }));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().code).toBe('P-002');
    const team = (await director('GET', url('/team'))).json();
    const p = team.positions.find((x: { code: string }) => x.code === 'P-002');
    expect(p.costEstimated).toBe(true);
    expect(p.loadedDayCost).toBeCloseTo(p.clientRate * (1 - p.estimateMargin), 6);
    expect(p.cost).toBeCloseTo(5 * p.loadedDayCost, 6);
    expect(p.check).toBe('No salary, cost estimated');
    expect(team.totals).toMatchObject({ withoutPay: 1 });
    expect(team.totals.estimatedCost).toBeCloseTo(p.cost, 6);
    const cockpit = (await director('GET', url('/cockpit'))).json();
    expect(cockpit.attention.teamWithoutPay).toBe(1);
    expect(cockpit.attention.teamEstimatedCost).toBeCloseTo(p.cost, 2);
    const cur = (await director('GET', url('/team'))).json().positions.find((x: { code: string }) => x.code === 'P-002');
    expect((await director('DELETE', url(`/team/positions/${cur.id}`), { version: cur.version, reason: 'Test only' })).statusCode).toBe(200);
  });

  it('lets the team settings change the day cost', async () => {
    const director = await ctx.as('director@example.com');
    const team = (await director('GET', url('/team'))).json();
    const res = await director('PATCH', url('/team/settings'), { version: team.settings.version, daysPerWeek: 5, workingDaysPerYear: 250 });
    expect(res.statusCode, res.body).toBe(200);
    const p = (await director('GET', url('/team'))).json().positions[0];
    expect(p.loadedDayCost).toBeCloseTo((130_000 * 1.3) / 250, 6);
  });
});

describe('importing a staffing sheet', () => {
  async function sheet() {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Plan');
    const weeks = [new Date(Date.UTC(2029, 0, 1)), new Date(Date.UTC(2029, 0, 8)), new Date(Date.UTC(2029, 0, 15)), new Date(Date.UTC(2029, 0, 22))];
    ws.addRow(['', '', '', '', 'Jan']);
    ws.addRow(['', '', '', '', ...weeks]);
    ws.addRow(['AREA', 'POSITION', 'RATE', 'DAYS', 0, 0, 0, 0]);
    ws.addRow(['OFFICE', 'Coordinator', 900, 15, 1, 1, 1, null]);
    ws.addRow([null, 'Assistant', 700, 20, 1, 1, 1, 1]);
    ws.addRow(['FIELD', 'Advisor', 1500, 10]);
    ws.addRow(['TOTAL', null, null, 45]);
    ws.addRow(['Excluded']);
    ws.addRow(['FIELD', 'Crew', 400, 10, 2, null, null, null]);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it('reads a weekly grid, carries the area down and skips totals', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: url('/team/import/preview?fileName=team.xlsx'),
      headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      payload: await sheet(),
      cookies: { rf_session: await ctx.cookie('finance@example.com') },
    });
    expect(res.statusCode, res.body).toBe(200);
    const [s] = res.json().sheets;
    expect(s).toMatchObject({ sheet: 'Plan', weekColumns: 4, firstWeek: '2029-01-01', lastWeek: '2029-01-22' });
    expect(s.positions.map((p: any) => [p.area, p.title, p.headcountWeeks, p.excluded])).toEqual([
      ['OFFICE', 'Coordinator', 3, false],
      ['OFFICE', 'Assistant', 4, false],
      ['FIELD', 'Advisor', 0, false],
      ['FIELD', 'Crew', 2, true],
    ]);
    expect(s.positions[0]).toMatchObject({ sheetRate: 900, sheetDays: 15, weeks: { '2029-01-01': 1, '2029-01-08': 1, '2029-01-15': 1 } });
    expect(s.positions[2].warning).toContain('10 days');
    // Each workstream the sheet names is matched to the Workstreams list; these are not in it yet.
    expect(res.json().workstreams).toEqual([{ name: 'OFFICE', id: null, retired: false }, { name: 'FIELD', id: null, retired: false }]);
    expect(res.json().canAddWorkstreams).toBe(false);
  });

  it('adds the chosen positions in one step, adding a workstream only for someone who maintains lists', async () => {
    const finance = await ctx.as('finance@example.com');
    const positions = [
      { workstream: 'OFFICE', title: 'Coordinator', weeks: { '2029-07-02': 1, '2029-07-09': 1 } },
      { workstream: 'office ', title: 'Assistant', weeks: { '2029-07-02': 1 } },
    ];
    const refused = await finance('POST', url('/team/positions/bulk'), { positions });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/The Workstreams list has no OFFICE/);
    const admin = await ctx.as('admin@example.com');
    const res = await admin('POST', url('/team/positions/bulk'), { positions });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ created: 2, workstreamsAdded: ['OFFICE'] });
    // Now the list has it, the finance lead can load more under it.
    expect((await finance('POST', url('/team/positions/bulk'), { positions })).statusCode).toBe(201);
    const team = (await finance('GET', url('/team'))).json();
    expect(team.positions.filter((p: any) => p.area === 'OFFICE').map((p: any) => p.days)).toEqual([10, 5, 10, 5]);
    expect(team.areas.find((a: any) => a.area === 'OFFICE')).toMatchObject({ tier: 'Allowance', revision: null });
    const production = await ctx.as('production@example.com');
    expect((await production('POST', url('/team/positions/bulk'), { positions })).statusCode).toBe(403);
  });
});

describe('people on the team plan', () => {
  let positionId = '';
  const seat = {
    area: 'Central', title: 'Coordinator', employment: 'Employee', roleCode: 'LAB-SUP',
    annualSalary: 104_000, weeks: { '2029-06-04': 2, '2029-06-11': 2, '2029-06-18': 2, '2029-06-25': 2 },
  };
  const find = (team: any) => team.positions.find((p: any) => p.id === positionId);

  it('starts with every seat open and forecast as Unfilled', async () => {
    const director = await ctx.as('director@example.com');
    const res = await director('POST', url('/team/positions'), await body(seat));
    expect(res.statusCode, res.body).toBe(201);
    positionId = res.json().id;
    const p = find((await director('GET', url('/team'))).json());
    expect(p.seats).toMatchObject({ planned: 2, filled: 0, open: 2 });
    expect(p.unfilledRevenue).toBeCloseTo(p.revenue, 6);
    expect(p.people).toEqual([]);
  });

  it('lets HR fill seats and see pay, but not revenue or the plan', async () => {
    const hr = await ctx.as('hr@example.com');
    expect((await hr('GET', url('/team'))).statusCode).toBe(403);
    expect((await hr('GET', url('/cockpit'))).statusCode).toBe(403);
    // No forecast lines either: they carry client rates.
    expect((await hr('GET', url('/lines'))).json()).toEqual([]);
    expect((await hr('PATCH', url(`/team/positions/${positionId}`), { version: 1, title: 'x' })).statusCode).toBe(403);
    let res = await hr('POST', url('/team/people'), { positionId, name: 'Person A', startDate: '2029-06-04', annualSalary: 98_000 });
    expect(res.statusCode, res.body).toBe(201);
    res = await hr('POST', url('/team/people'), { positionId, name: 'Person B', status: 'Offer', startDate: '2029-06-11' });
    expect(res.statusCode, res.body).toBe(201);
    expect((await hr('POST', url('/team/people'), { positionId, name: 'Bad', startDate: '2029-06-11', endDate: '2029-06-01' })).statusCode).toBe(400);
    const staffing = (await hr('GET', url('/team/staffing'))).json();
    expect(staffing.canStaff).toBe(true);
    expect(staffing.canManage).toBe(false);
    const p = staffing.positions.find((x: any) => x.id === positionId);
    expect(p.annualSalary).toBe(104_000);
    expect(p.people.map((x: any) => [x.name, x.annualSalary, x.payKnown])).toEqual([['Person A', 98_000, true], ['Person B', 0, false]]);
    expect(p.revenue).toBeUndefined();
    expect(JSON.stringify(staffing)).not.toContain('clientRate');
    const opening = staffing.openings.find((o: any) => o.positionId === positionId);
    expect(opening).toMatchObject({ seats: 1, neededFrom: '2029-06-04', expectedFrom: '2029-06-04' });
    expect(opening.weeklyRevenuePerSeat).toBeUndefined();
  });

  it('shows names and dates to area managers, without pay', async () => {
    const production = await ctx.as('production@example.com');
    const p = find((await production('GET', url('/team'))).json());
    expect(p.people.map((x: any) => x.name)).toEqual(['Person A', 'Person B']);
    expect(p.people[0].annualSalary).toBeUndefined();
    expect((await production('POST', url('/team/people'), { positionId, name: 'X', startDate: '2029-06-04' })).statusCode).toBe(403);
  });

  it('records a departure, opens a gap, and bills the replacement', async () => {
    const director = await ctx.as('director@example.com');
    let p = find((await director('GET', url('/team'))).json());
    const full = p.revenue;
    const b = p.people.find((x: any) => x.name === 'Person B');
    expect(p.seats).toMatchObject({ filled: 1, open: 1 });
    const hr = await ctx.as('hr@example.com');
    let res = await hr('POST', url(`/team/people/${b.id}/departure`), { endDate: '2029-06-15', endReason: 'Resigned', version: b.version });
    expect(res.statusCode, res.body).toBe(200);
    p = find((await director('GET', url('/team'))).json());
    // B leaves after a week; with 4 weeks to fill, the last two weeks are a gap.
    expect(p.gapDays).toBe(10);
    expect(p.revenue).toBeCloseTo(full - 10 * p.clientRate, 6);
    res = await hr('POST', url('/team/people'), { positionId, name: 'Person C', startDate: '2029-06-25', replacesId: b.id });
    expect(res.statusCode, res.body).toBe(201);
    p = find((await director('GET', url('/team'))).json());
    expect(p.gapDays).toBe(5);
    expect(p.people.find((x: any) => x.name === 'Person C').replacesId).toBe(b.id);
  });

  it('records payroll per person, and lets the director raise the plan to match people', async () => {
    const hr = await ctx.as('hr@example.com');
    const director = await ctx.as('director@example.com');
    let p = find((await director('GET', url('/team'))).json());
    const a = p.people.find((x: any) => x.name === 'Person A');
    const res = await hr('POST', url('/team/actuals'), { positionId, personId: a.id, month: '2029-06', days: 20, cost: 9_500, source: 'Payroll' });
    expect(res.statusCode, res.body).toBe(200);
    p = find((await director('GET', url('/team'))).json());
    expect(p.people.find((x: any) => x.name === 'Person A').cost).toBeCloseTo(9_500, 6);
    expect((await hr('DELETE', url(`/team/people/${a.id}`), { version: a.version, reason: 'Added by mistake' })).statusCode).toBe(409);

    // An early start is not billed until the plan covers it.
    const early = await hr('POST', url('/team/people'), { positionId, name: 'Person D', startDate: '2029-05-28', endDate: '2029-06-01' });
    expect(early.statusCode, early.body).toBe(201);
    p = find((await director('GET', url('/team'))).json());
    expect(p.unbilledDays).toBe(5);
    expect(p.check).toBe('People do not match the plan');
    expect((await hr('POST', url(`/team/positions/${positionId}/match-people`), { version: p.version })).statusCode).toBe(403);
    const matched = await director('POST', url(`/team/positions/${positionId}/match-people`), { version: p.version });
    expect(matched.statusCode, matched.body).toBe(200);
    expect(matched.json().weeks['2029-05-28']).toBe(1);
    p = find((await director('GET', url('/team'))).json());
    expect(p.unbilledDays).toBe(0);
  });

  it('lets HR set when open seats are expected, and the director set the time to fill', async () => {
    const hr = await ctx.as('hr@example.com');
    const director = await ctx.as('director@example.com');
    let team = (await director('GET', url('/team'))).json();
    expect(team.settings.timeToFillWeeks).toBe(4);
    const res = await director('PATCH', url('/team/settings'), { version: team.settings.version, daysPerWeek: 5, workingDaysPerYear: team.settings.workingDaysPerYear, timeToFillWeeks: 0 });
    expect(res.statusCode, res.body).toBe(200);
    team = (await director('GET', url('/team'))).json();
    expect(find(team).gapDays).toBe(0);
    const p = find(team);
    expect((await hr('PATCH', url(`/team/positions/${positionId}/open-seats`), { version: p.version, openSeatsFrom: '2029-07-01' })).statusCode).toBe(200);
    expect(find((await director('GET', url('/team'))).json()).openSeatsFrom).toBe('2029-07-01');
  });
});

describe('days the plan leaves empty', () => {
  it('records them as not charged: costed, not billed, no longer flagged', async () => {
    const director = await ctx.as('director@example.com');
    // One seat with a two-week break left out of the plan.
    const weeks = { '2029-06-04': 1, '2029-06-11': 1, '2029-06-25': 1, '2029-07-02': 1 };
    const res = await director('POST', url('/team/positions'), await body({ area: 'Central', title: 'Director', roleCode: 'LAB-SUP', annualSalary: 150_000, weeks }));
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    expect((await director('POST', url('/team/people'), { positionId: id, name: 'Person F', startDate: '2029-06-04' })).statusCode).toBe(201);
    const find = async () => (await director('GET', url('/team'))).json().positions.find((p: any) => p.id === id);
    let p = await find();
    expect(p.unbilledDays).toBe(5);
    expect(p.unbilledSpans).toEqual([{ from: '2029-06-18', to: '2029-06-22', days: 5, kind: 'unplanned' }]);
    const { revenue, cost } = p;
    const out = await director('POST', url(`/team/positions/${id}/match-people`), { version: p.version, charge: false });
    expect(out.statusCode, out.body).toBe(200);
    p = await find();
    expect(p.unbilledDays).toBe(0);
    expect(p.unchargedWindows).toEqual([{ from: '2029-06-18', to: '2029-06-22' }]);
    expect(p.weeks['2029-06-18']).toBe(1);
    expect(p.revenue).toBeCloseTo(revenue, 6);
    expect(p.cost).toBeCloseTo(cost, 6);
    expect((await director('POST', url(`/team/positions/${id}/match-people`), { version: p.version, charge: false })).statusCode).toBe(400);
  });
});

describe('one-time team costs', () => {
  let positionId = '';
  let personId = '';
  let ruleId = '';
  const find = (team: any) => team.positions.find((p: any) => p.id === positionId);

  it('lets the director add rules once their assumptions exist, and costs each new person', async () => {
    const director = await ctx.as('director@example.com');
    const res = await director('POST', url('/team/positions'), await body({ area: 'Onboard', title: 'Analyst', roleCode: 'LAB-SUP', annualSalary: 90_000, weeks: { '2029-07-02': 2, '2029-07-09': 2 } }));
    expect(res.statusCode, res.body).toBe(201);
    positionId = res.json().id;
    const before = find((await director('GET', url('/team'))).json()).cost;
    const rule = { name: 'Onboarding', basis: 'Salary %', assumptionKey: 'A-003', appliesTo: 'Employees' };
    expect((await director('POST', url('/team/one-time-rules'), rule)).statusCode).toBe(400);
    for (const [key, value, purpose] of [['A-003', 0.15, 'Team cost rate'], ['A-004', 3000, 'Unit cost']] as const)
      expect((await director('POST', url('/assumptions'), { value, purpose, description: 'One-time' })).json()).toMatchObject({ key });
    // A share of salary takes a team cost rate, not a unit cost; an amount per person the other way round.
    const wrong = await director('POST', url('/team/one-time-rules'), { ...rule, assumptionKey: 'A-004' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toMatch(/purpose is Unit cost/);
    expect((await director('POST', url('/team/one-time-rules'), { name: 'IT equipment', basis: 'Per person', assumptionKey: 'A-003' })).statusCode).toBe(400);
    let r = await director('POST', url('/team/one-time-rules'), rule);
    expect(r.statusCode, r.body).toBe(201);
    ruleId = r.json().id;
    expect((await director('POST', url('/team/one-time-rules'), rule)).statusCode).toBe(409);
    r = await director('POST', url('/team/one-time-rules'), { name: 'IT equipment', basis: 'Per person', assumptionKey: 'A-004' });
    expect(r.statusCode, r.body).toBe(201);
    const hr = await ctx.as('hr@example.com');
    expect((await hr('POST', url('/team/one-time-rules'), { ...rule, name: 'X' })).statusCode).toBe(403);

    const team = (await director('GET', url('/team'))).json();
    const p = find(team);
    // Two open seats forecast as hires at the budget salary.
    expect(p.openSeatHires).toHaveLength(2);
    expect(p.oneTimeCost).toBeCloseTo(2 * (90_000 * 0.15 + 3000), 6);
    expect(p.cost).toBeCloseTo(before + p.oneTimeCost, 6);
    const onboarding = team.oneTime.rules.find((x: any) => x.name === 'Onboarding');
    // Other positions in this program have open seats too.
    expect(onboarding.openSeats).toBeGreaterThanOrEqual(2);
    expect(onboarding.total).toBeGreaterThanOrEqual(27_000 - 1e-6);
    expect(team.oneTime.byArea.Onboard['2029-07'][ruleId]).toBeCloseTo(27_000, 6);
  });

  it('lets HR override and record what was paid, and a part-time person fills half a seat', async () => {
    const hr = await ctx.as('hr@example.com');
    const director = await ctx.as('director@example.com');
    let res = await hr('POST', url('/team/people'), { positionId, name: 'Person P', startDate: '2029-07-02', annualSalary: 100_000, fte: 0.5 });
    expect(res.statusCode, res.body).toBe(201);
    personId = res.json().id;
    res = await hr('POST', url('/team/people'), { positionId, name: 'Person M', startDate: '2029-07-02', movedIn: true });
    expect(res.statusCode, res.body).toBe(201);
    let p = find((await director('GET', url('/team'))).json());
    const person = p.people.find((x: any) => x.id === personId);
    expect(person.fte).toBe(0.5);
    expect(person.days).toBe(5);
    expect(person.oneTime.map((o: any) => o.amount)).toEqual([15_000, 3_000]);
    expect(p.people.find((x: any) => x.name === 'Person M').oneTime).toEqual([]);
    // Half a seat is still open, so one more hire is forecast.
    expect(p.openSeatHires).toHaveLength(1);

    res = await hr('POST', url(`/team/people/${personId}/one-time/${ruleId}`), { amount: 40_000 });
    expect(res.statusCode, res.body).toBe(200);
    p = find((await director('GET', url('/team'))).json());
    expect(p.people.find((x: any) => x.id === personId).oneTime[0]).toMatchObject({ forecast: 15_000, override: 40_000, amount: 40_000 });
    res = await hr('POST', url(`/team/people/${personId}/one-time/${ruleId}`), { amount: 40_000, actual: 38_200, actualMonth: '2029-06' });
    expect(res.statusCode, res.body).toBe(200);
    p = find((await director('GET', url('/team'))).json());
    expect(p.actualCost).toBeCloseTo(38_200, 6);
    expect(p.months['2029-06'].actual).toBe(true);
    const staffing = (await hr('GET', url('/team/staffing'))).json();
    expect(staffing.oneTimeRules.map((r: any) => r.name)).toEqual(['Onboarding', 'IT equipment']);

    const production = await ctx.as('production@example.com');
    const seen = find((await production('GET', url('/team'))).json());
    expect(seen.people[0].oneTime).toBeUndefined();
    expect((await production('POST', url(`/team/people/${personId}/one-time/${ruleId}`), { amount: 1 })).statusCode).toBe(403);

    // A rule with paid amounts can't be removed; clearing an entry goes back to the forecast.
    const rule = (await director('GET', url('/team'))).json().oneTime.rules.find((x: any) => x.id === ruleId);
    expect((await director('DELETE', url(`/team/one-time-rules/${ruleId}`), { version: rule.version, reason: 'test' })).statusCode).toBe(409);
    expect((await hr('POST', url(`/team/people/${personId}/one-time/${ruleId}`), {})).statusCode).toBe(200);
    p = find((await director('GET', url('/team'))).json());
    expect(p.people.find((x: any) => x.id === personId).oneTime[0].amount).toBe(15_000);
    expect((await director('DELETE', url(`/team/one-time-rules/${ruleId}`), { version: rule.version, reason: 'test' })).statusCode).toBe(200);
  });

  it('imports amounts paid and per-person amounts from a sheet', async () => {
    const upload = async (csv: string, email = 'hr@example.com') =>
      ctx.app.inject({
        method: 'POST', url: url('/imports/records?kind=one_time_costs&fileName=onboarding.csv'), payload: Buffer.from(csv),
        headers: { 'content-type': 'text/csv' }, cookies: { rf_session: await ctx.cookie(email) },
      });
    expect((await upload('x\ny', 'production@example.com')).statusCode).toBe(403);
    const csv = ['Name,Cost,Own amount,Paid,Paid in', 'person p,IT equipment,,2900,2029-07', 'Nobody,IT equipment,,10,2029-07', 'Person P,Visas,,10,'].join('\n');
    const up = await upload(csv);
    expect(up.statusCode, up.body).toBe(201);
    const hr = await ctx.as('hr@example.com');
    const mapping = { sheet: 'CSV', headerRow: 1, columns: { person: 'A', rule: 'B', override: 'C', actual: 'D', actualMonth: 'E' } };
    const preview = (await hr('POST', url(`/imports/${up.json().id}/preview`), mapping)).json();
    expect(preview.summary).toMatchObject({ created: 1, errors: 2, total: 2900 });
    expect(preview.log.map((l: any) => l.message).join('\n')).toMatch(/no one called Nobody[\s\S]*no one-time cost called Visas/);
    const ok = await upload(csv.split('\n').slice(0, 2).join('\n'));
    const p2 = (await hr('POST', url(`/imports/${ok.json().id}/preview`), mapping)).json();
    expect(p2.records[0]).toMatchObject({ key: expect.stringMatching(/^Person P\|P-\d{3}\|IT equipment$/), action: 'create' });
    expect((await hr('POST', url(`/imports/${ok.json().id}/commit`), { version: p2.version })).json()).toMatchObject({ status: 'committed' });
    const director = await ctx.as('director@example.com');
    const p = find((await director('GET', url('/team'))).json());
    expect(p.people.find((x: any) => x.id === personId).oneTime[0]).toMatchObject({ name: 'IT equipment', actual: 2900, amount: 2900 });
  });
});

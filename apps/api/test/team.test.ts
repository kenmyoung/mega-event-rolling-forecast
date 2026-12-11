// Team plan: positions with weekly headcount, priced into the forecast, with
// individual pay limited to pay.view. Values are fictional.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await ctx.close(); });

const url = (p: string) => `/programs/${ctx.programId}${p}`;

const position = {
  code: 'T-001', area: 'Central', title: 'Team lead', employment: 'Employee', roleCode: 'LAB-SUP', tier: 'Approved',
  annualSalary: 130_000, benefitsAssumptionKey: 'TEAM-BEN', bonusAssumptionKey: 'TEAM-BON',
  weeks: { '2028-03-06': 1, '2028-03-13': 1, '2028-03-20': 2 },
};

describe('team plan', () => {
  let id = '';
  let before: { revenueEac: number; costEac: number };

  it('lets a director add a position once assumptions exist', async () => {
    const director = await ctx.as('director@example.com');
    before = (await director('GET', url('/cockpit'))).json().kpis;
    expect((await director('POST', url('/team/positions'), position)).statusCode).toBe(400); // unknown assumption
    for (const [key, value] of [['TEAM-BEN', 0.3], ['TEAM-BON', 0.1]] as const)
      expect((await director('POST', url('/assumptions'), { key, value, unit: '%', description: 'Team pay' })).statusCode).toBe(201);
    const res = await director('POST', url('/team/positions'), position);
    expect(res.statusCode, res.body).toBe(201);
    id = res.json().id;
    expect((await director('POST', url('/team/positions'), position)).statusCode).toBe(409);
    expect((await director('POST', url('/team/positions'), { ...position, code: 'T-X', tier: 'Nope' })).statusCode).toBe(400);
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
    const res = await director('PATCH', url(`/team/positions/${id}`), { version: cur.version, chargedShare: 0.5, unchargedWindows: [{ from: '2028-03-01', to: '2028-03-10' }] });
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
    const res = await finance('POST', url('/team/actuals'), { positionId: id, month: '2028-03', days: 18, cost: 15_000, source: 'Payroll' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await finance('POST', url('/team/actuals'), { positionId: id, month: '2028-03', days: 18, cost: 16_000 })).json().version).toBe(2);
    const p = (await finance('GET', url('/team'))).json().positions[0];
    expect(p.months['2028-03']).toMatchObject({ days: 18, cost: 16_000 + p.bonus, actual: true });
    expect(p.actualCost).toBe(16_000);
    const director = await ctx.as('director@example.com');
    const cur = (await director('GET', url('/team'))).json().positions[0];
    expect((await director('DELETE', url(`/team/positions/${id}`), { version: cur.version, reason: 'Not needed' })).statusCode).toBe(409);
  });

  it('estimates cost from the role rate and fallback margin when salary is blank, and flags it', async () => {
    const director = await ctx.as('director@example.com');
    const res = await director('POST', url('/team/positions'), { ...position, code: 'T-002', annualSalary: 0, weeks: { '2028-04-03': 1 } });
    expect(res.statusCode, res.body).toBe(201);
    const team = (await director('GET', url('/team'))).json();
    const p = team.positions.find((x: { code: string }) => x.code === 'T-002');
    expect(p.costEstimated).toBe(true);
    expect(p.loadedDayCost).toBeCloseTo(p.clientRate * (1 - p.estimateMargin), 6);
    expect(p.cost).toBeCloseTo(5 * p.loadedDayCost, 6);
    expect(p.check).toBe('No salary, cost estimated');
    expect(team.totals).toMatchObject({ withoutPay: 1 });
    expect(team.totals.estimatedCost).toBeCloseTo(p.cost, 6);
    const cockpit = (await director('GET', url('/cockpit'))).json();
    expect(cockpit.attention.teamWithoutPay).toBe(1);
    expect(cockpit.attention.teamEstimatedCost).toBeCloseTo(p.cost, 2);
    const cur = (await director('GET', url('/team'))).json().positions.find((x: { code: string }) => x.code === 'T-002');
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
  });

  it('adds the chosen positions in one step, and refuses taken codes', async () => {
    const finance = await ctx.as('finance@example.com');
    const positions = [
      { code: 'S-1', area: 'OFFICE', title: 'Coordinator', tier: 'Allowance', weeks: { '2029-01-01': 1, '2029-01-08': 1 } },
      { code: 'S-2', area: 'OFFICE', title: 'Assistant', tier: 'Allowance', weeks: { '2029-01-01': 1 } },
    ];
    const res = await finance('POST', url('/team/positions/bulk'), { positions });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().created).toBe(2);
    expect((await finance('POST', url('/team/positions/bulk'), { positions })).statusCode).toBe(409);
    const team = (await finance('GET', url('/team'))).json();
    expect(team.positions.filter((p: any) => p.area === 'OFFICE').map((p: any) => p.days)).toEqual([10, 5]);
    const production = await ctx.as('production@example.com');
    expect((await production('POST', url('/team/positions/bulk'), { positions })).statusCode).toBe(403);
  });
});

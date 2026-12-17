// Team plan: weekly headcount costed from pay and charged at client day rates.
// All values are fictional.

import { describe, expect, it } from 'vitest';
import { calculateProgram, teamLineId, type ProgramInput, type TeamOneTimeEntry, type TeamOneTimeRule, type TeamPerson, type TeamPosition } from '../src/index.js';

const band = { low: 0, high: 0 };

function input(positions: TeamPosition[], extra: Partial<ProgramInput> = {}): ProgramInput {
  return {
    settings: {
      name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0,
      phasingStart: '2030-01', phasingMonths: 12,
    },
    bands: {
      quantity: { Approved: { low: -0.1, high: 0.1 } },
      clientRate: { Agreed: band, Draft: { low: -0.2, high: 0 } },
      supplierRate: { Signed: band, Quoted: { low: 0, high: 0.05 } },
      lumpSum: {},
    },
    assumptions: [
      { id: 'BEN', version: 1, status: 'Active', value: 0.25 },
      { id: 'BON', version: 1, status: 'Active', value: 0.1 },
      { id: 'BEN', version: 2, status: 'Proposed', value: 0.3 },
    ],
    catalog: [
      { code: 'ROLE-A', discipline: 'Labor', unit: 'day', side: 'Both', minHireDays: 0, fallbackMarginId: '' },
      { code: 'ROLE-B', discipline: 'Labor', unit: 'day', side: 'Both', minHireDays: 0, fallbackMarginId: '' },
    ],
    clientRates: [
      { itemCode: 'ROLE-A', version: 1, lifecycle: 'Active', agreement: 'Agreed', rate: 1000 },
      { itemCode: 'ROLE-B', version: 1, lifecycle: 'Active', agreement: 'Draft', rate: 500 },
    ],
    supplierRates: [], recipes: [], mixes: [], mixComponents: [], printRows: [], laborRows: [], equipmentRows: [], lines: [],
    commitments: [], purchaseOrders: [], risks: [], drawdowns: [],
    team: { daysPerWeek: 5, workingDaysPerYear: 250, positions },
    ...extra,
  };
}

const lead: TeamPosition = {
  id: 'P1', area: 'Central', title: 'Lead', employment: 'Employee', roleCode: 'ROLE-A', tier: 'Approved',
  annualSalary: 125_000, dayCost: 0, benefitsAssumptionId: 'BEN', bonusAssumptionId: 'BON', bonusMonth: null,
  chargedShare: 1, unchargedWindows: [],
  // Mondays: two weeks in January, one straddling into February (Thu 30 Jan start → 2 days Jan, 3 days Feb).
  weeks: { '2030-01-07': 1, '2030-01-14': 1, '2030-01-30': 1 },
};

function person(over: Partial<TeamPerson> = {}): TeamPerson {
  return {
    id: 'A', positionId: 'P1', name: 'Person A', status: 'Confirmed', start: '2030-01-07', end: null,
    annualSalary: 0, dayCost: 0, benefits: null, endReason: '', keepBonus: null, ...over,
  };
}

describe('team plan', () => {
  it('costs salary + benefits per day and pays the bonus in the last month', () => {
    const r = calculateProgram(input([lead]));
    const p = r.team.positions[0]!;
    expect(p.days).toBe(15);
    expect(p.dayCost).toBeCloseTo((125_000 * 1.25) / 250, 6); // 625
    expect(p.bonus).toBeCloseTo((125_000 * 0.1 * 15) / 250, 6); // 750
    expect(p.bonusMonth).toBe('2030-02');
    expect(p.months['2030-01']!.days).toBe(12);
    expect(p.months['2030-02']!.days).toBe(3);
    expect(p.months['2030-02']!.cost).toBeCloseTo(3 * 625 + 750, 6);
    expect(p.revenue).toBe(15 * 1000);
    expect(p.cost).toBeCloseTo(15 * 625 + 750, 6);
  });

  it('adds one line per workstream to the totals, phased from the profile', () => {
    const r = calculateProgram(input([lead]));
    const line = r.lines.find((l) => l.id === teamLineId('Central'))!;
    expect(line.revenueEac).toBe(15_000);
    expect(line.costEac).toBeCloseTo(10_125, 6);
    expect(r.kpis.revenueEac).toBe(15_000);
    expect(r.phasing.revenue[0]).toBe(12_000);
    expect(r.phasing.revenue[1]).toBe(3_000);
    expect(r.phasing.cost[1]).toBeCloseTo(3 * 625 + 750, 6);
    expect(r.phasing.unphasedCost).toBeCloseTo(0, 6);
    // Confidence splits still sum to the EACs.
    expect(line.revActual + line.revApproved + line.revSubmitted + line.revEstimate + line.revAllowance).toBeCloseTo(line.revenueEac, 6);
    expect(line.costActual + line.costOpenPO + line.costSigned + line.costQuoted + line.costFallback).toBeCloseTo(line.costEac, 6);
  });

  it('widens the phasing timeline to every month a line touches, keeping the configured window as is', () => {
    const early = { ...lead, weeks: { '2029-11-05': 1 } };
    // The week is before the as-of date, so it earns only with someone in the seat.
    const base = input([early]);
    const r = calculateProgram({ ...base, team: { ...base.team!, people: [person({ start: '2029-11-05', end: '2029-11-09' })] } });
    expect(r.phasing.months[0]).toBe('2030-01');
    expect(r.phasing.unphasedRevenue).toBeCloseTo(5_000, 6);
    expect(r.phasing.timeline.months[0]).toBe('2029-11');
    expect(r.phasing.timeline.months.at(-1)).toBe('2030-12');
    expect(r.phasing.timeline.months).toHaveLength(14);
    expect(r.phasing.timeline.revenue[0]).toBe(5_000);
    expect(r.phasing.timeline.unphasedRevenue).toBeCloseTo(0, 6);
  });

  it('charges a share of time, nothing inside an uncharged window, and nothing at a zero share', () => {
    const half = { ...lead, id: 'P2', chargedShare: 0.5 };
    const windowed = { ...lead, id: 'P3', unchargedWindows: [{ from: '2030-01-01', to: '2030-01-18' }] };
    const free = { ...lead, id: 'P4', chargedShare: 0 };
    const r = calculateProgram(input([half, windowed, free]));
    const [a, b, c] = r.team.positions;
    expect(a!.chargedDays).toBe(7.5);
    expect(b!.chargedDays).toBe(5);
    expect(c!.chargedDays).toBe(0);
    expect(c!.revenue).toBe(0);
    expect(c!.cost).toBeGreaterThan(0);
    // Uncharged cost is still cost: the line loses margin rather than dropping the cost.
    const line = r.lines[0]!;
    expect(line.costEac).toBeCloseTo(a!.cost + b!.cost + c!.cost, 6);
  });

  it('uses a contractor day cost with no bonus, and quoted cost basis', () => {
    const con = { ...lead, id: 'C1', employment: 'Contractor' as const, roleCode: 'ROLE-B', annualSalary: 0, dayCost: 400 };
    const r = calculateProgram(input([con]));
    const p = r.team.positions[0]!;
    expect(p.bonus).toBe(0);
    expect(p.cost).toBe(15 * 400);
    expect(p.clientStatus).toBe('Draft');
    expect(r.lines[0]!.costQuoted).toBe(6000);
    expect(r.lines[0]!.revRateCard - r.lines[0]!.rcRevenueAgreed).toBe(7500);
  });

  it('follows preview assumptions', () => {
    const r = calculateProgram({ ...input([lead]), settings: { ...input([lead]).settings, assumptionSet: 'preview' } });
    expect(r.team.positions[0]!.dayCost).toBeCloseTo((125_000 * 1.3) / 250, 6);
  });

  it('replaces planned cost with recorded actuals for their month', () => {
    const base = input([lead]);
    const r = calculateProgram({ ...base, team: { ...base.team!, actuals: [{ positionId: 'P1', month: '2030-01', days: 10, cost: 6000 }] } });
    const p = r.team.positions[0]!;
    expect(p.months['2030-01']).toMatchObject({ days: 10, cost: 6000, actual: true, chargedDays: 10 });
    expect(p.actualCost).toBe(6000);
    const line = r.lines[0]!;
    expect(line.costActual).toBe(6000);
    expect(line.costEac).toBeCloseTo(6000 + 3 * 625 + (125_000 * 0.1 * 13) / 250, 6);
  });

  it('flags a charged position with no client rate', () => {
    const r = calculateProgram(input([{ ...lead, roleCode: '' }]));
    expect(r.team.positions[0]!.check).toBe('Charged but no client rate');
    expect(r.lines[0]!.check).toContain('Charged but no client rate');
  });

  it('estimates cost from the role rate and its fallback margin when there is no salary', () => {
    const base = input([{ ...lead, annualSalary: 0 }]);
    const r = calculateProgram({
      ...base,
      assumptions: [...base.assumptions, { id: 'MGN', version: 1, status: 'Active', value: 0.35 }],
      catalog: base.catalog.map((c) => (c.code === 'ROLE-A' ? { ...c, fallbackMarginId: 'MGN' } : c)),
    });
    const p = r.team.positions[0]!;
    expect(p.costEstimated).toBe(true);
    expect(p.estimateMargin).toBe(0.35);
    expect(p.dayCost).toBeCloseTo(650, 6);
    expect(p.bonus).toBe(0);
    expect(p.cost).toBeCloseTo(15 * 650, 6);
    expect(p.check).toBe('No salary, cost estimated');
    const line = r.lines[0]!;
    expect(line.costFallback).toBeCloseTo(15 * 650, 6);
    expect(line.costSigned).toBe(0);
    expect(line.check).toContain('No salary, cost estimated');
    expect(r.health.teamWithoutPay).toBe(1);
    expect(r.health.teamEstimatedCost).toBeCloseTo(15 * 650, 6);
  });

  it('uses real pay once entered, and estimates a contractor with no day cost', () => {
    const contractor = { ...lead, id: 'P2', employment: 'Contractor' as const, annualSalary: 0, dayCost: 0 };
    const r = calculateProgram(input([lead, contractor]));
    const [a, b] = r.team.positions;
    expect(a!.costEstimated).toBe(false);
    expect(a!.check).toBe('OK');
    // No margin key on the item: the estimate is the client rate itself, still flagged.
    expect(b!.costEstimated).toBe(true);
    expect(b!.dayCost).toBe(1000);
    expect(b!.check).toBe('No day cost, cost estimated');
    expect(r.health.teamWithoutPay).toBe(1);
  });

  it('leaves cost at zero with no salary and no client rate', () => {
    const r = calculateProgram(input([{ ...lead, annualSalary: 0, roleCode: '', chargedShare: 0 }]));
    const p = r.team.positions[0]!;
    expect(p.costEstimated).toBe(false);
    expect(p.cost).toBe(0);
    expect(p.check).toBe('No salary');
    expect(r.health.teamWithoutPay).toBe(0);
  });

  it('leaves programs without a team unchanged', () => {
    const r = calculateProgram({ ...input([]), team: undefined });
    expect(r.team.lines).toEqual([]);
    expect(r.lines).toEqual([]);
  });
});

describe('team people', () => {
  // Two seats, Monday weeks through January and February 2030 (8 weeks, 40 days a seat).
  const weeks: Record<string, number> = {};
  for (let t = Date.parse('2030-01-07T00:00:00Z'), i = 0; i < 8; i++, t += 7 * 86_400_000) weeks[new Date(t).toISOString().slice(0, 10)] = 2;
  const pair: TeamPosition = { ...lead, bonusAssumptionId: '', weeks };
  const run = (people: TeamPerson[], extra: { asOfDate?: string; timeToFillWeeks?: number; position?: Partial<TeamPosition>; actuals?: { positionId: string; personId?: string; month: string; days: number; cost: number }[] } = {}) => {
    const base = input([{ ...pair, ...extra.position }]);
    return calculateProgram({
      ...base,
      settings: { ...base.settings, asOfDate: extra.asOfDate ?? base.settings.asOfDate },
      bands: { ...base.bands, quantity: { Estimate: { low: -0.3, high: 0.2 }, Approved: { low: -0.1, high: 0.1 } } },
      team: { ...base.team!, people, timeToFillWeeks: extra.timeToFillWeeks, actuals: extra.actuals },
    });
  };

  it('forecasts future open seats at budget, as Unfilled one tier less firm', () => {
    const r = run([]);
    const p = r.team.positions[0]!;
    expect(p.days).toBe(80);
    expect(p.revenue).toBe(80_000);
    expect(p.unfilledRevenue).toBe(80_000);
    expect(p.cost).toBeCloseTo(80 * 625, 6);
    expect(p.seats).toMatchObject({ day: '2030-01-07', planned: 2, filled: 0, open: 2 });
    expect(p.opening).toMatchObject({ seats: 2, neededFrom: '2030-01-07', expectedFrom: '2030-01-07', late: false });
    // The open-seat row carries the less firm tier, so its downside is wider.
    expect(r.lines[0]!.downsideRevenue).toBeCloseTo(80_000 * 0.7, 6);
    expect(r.lines[0]!.costQuoted).toBeCloseTo(80 * 625, 6);
  });

  it('costs people at their own pay and bills them as Firm', () => {
    const r = run([person({ annualSalary: 100_000, benefits: 0 }), person({ id: 'B', name: 'Person B', status: 'Offer' })]);
    const p = r.team.positions[0]!;
    expect(p.unfilledRevenue).toBe(0);
    expect(p.firmRevenue).toBe(80_000);
    expect(p.seats).toMatchObject({ filled: 2, offers: 1, open: 0 });
    const [a, b] = p.people;
    expect(a!.dayCost).toBe(400);
    expect(a!.payKnown).toBe(true);
    expect(b!.dayCost).toBeCloseTo(625, 6);
    expect(b!.payKnown).toBe(false);
    expect(p.cost).toBeCloseTo(40 * 400 + 40 * 625, 6);
    expect(r.lines[0]!.costSigned).toBeCloseTo(40 * 400, 6);
  });

  it('earns nothing for past open seats, and rolls a late seat forward by the time to fill', () => {
    // As of 4 Feb, seat 2 was never filled. With 2 weeks to fill, it is expected from 18 Feb.
    const r = run([person()], { asOfDate: '2030-02-04', timeToFillWeeks: 2 });
    const p = r.team.positions[0]!;
    expect(p.gapDays).toBe(20 + 10);
    expect(p.gapRevenue).toBe(30_000);
    expect(p.revenue).toBe(40_000 + 10_000);
    expect(p.earnedRevenue).toBe(20_000);
    expect(p.unfilledRevenue).toBe(10_000);
    expect(p.opening).toMatchObject({ late: true, neededFrom: '2030-02-04', expectedFrom: '2030-02-18' });
    expect(p.seats).toMatchObject({ day: '2030-02-04', filled: 1, open: 1, gap: 1 });
    expect(p.check).toBe('Seat open past its expected start');
    expect(r.health.teamSeatsLate).toBe(1);
  });

  it('uses an expected start set for the open seats instead', () => {
    const r = run([person()], { position: { openSeatsFrom: '2030-02-11' } });
    const p = r.team.positions[0]!;
    expect(p.gapDays).toBe(25);
    expect(p.opening?.expectedFrom).toBe('2030-02-11');
  });

  it('opens a gap after a departure until the replacement, then bills the replacement', () => {
    const r = run(
      [
        person(),
        person({ id: 'B', name: 'Person B', end: '2030-01-18', endReason: 'Resigned' }),
        person({ id: 'C', name: 'Person C', start: '2030-02-04', replacesId: 'B' }),
      ],
      { timeToFillWeeks: 4 },
    );
    const p = r.team.positions[0]!;
    // B: 10 days. Gap 21 Jan to 1 Feb: 10 days. C: 20 days.
    expect(p.gapDays).toBe(10);
    expect(p.revenue).toBe(70_000);
    expect(p.people.map((x) => x.days)).toEqual([40, 10, 20]);
  });

  it('caps billing at the plan, while everyone working costs money', () => {
    const r = run([person(), person({ id: 'B' }), person({ id: 'C', start: '2030-01-28', end: '2030-02-01' })]);
    const p = r.team.positions[0]!;
    expect(p.unbilledDays).toBe(5);
    expect(p.revenue).toBe(80_000);
    expect(p.cost).toBeCloseTo(85 * 625, 6);
    expect(p.check).toBe('People do not match the plan');
    expect(r.health.teamOffPlan).toBe(1);
  });

  it("follows the plan's own working days when weeks start on another weekday", () => {
    const sunday: TeamPosition = { ...lead, bonusAssumptionId: '', weeks: { '2030-01-06': 1, '2030-01-13': 1 } };
    const base = input([sunday]);
    const r = calculateProgram({ ...base, team: { ...base.team!, people: [person({ start: '2030-01-06' })] } });
    const p = r.team.positions[0]!;
    expect(p.people[0]!.days).toBe(10);
    expect(p.unbilledDays).toBe(0);
  });

  it('does not bill an early start before the planned week', () => {
    const r = run([person({ start: '2029-12-31' }), person({ id: 'B' })]);
    const p = r.team.positions[0]!;
    expect(p.unbilledDays).toBe(5);
    expect(p.revenue).toBe(80_000);
    expect(p.people[0]!.days).toBe(45);
  });

  it('forfeits the bonus on resignation unless kept', () => {
    const withBonus = { position: { bonusAssumptionId: 'BON' } };
    const leaver = person({ annualSalary: 100_000, end: '2030-01-31', endReason: 'Resigned' });
    const r1 = run([leaver, person({ id: 'B', annualSalary: 100_000 })], withBonus);
    expect(r1.team.positions[0]!.people.map((x) => x.bonus)).toEqual([0, (100_000 * 0.1 * 40) / 250]);
    const r2 = run([{ ...leaver, keepBonus: true }, person({ id: 'B', annualSalary: 100_000 })], withBonus);
    expect(r2.team.positions[0]!.people[0]!.bonus).toBeCloseTo((100_000 * 0.1 * 19) / 250, 6);
  });

  it("replaces a person's planned cost with their payroll actual for the month", () => {
    const r = run([person({ annualSalary: 100_000, benefits: 0 }), person({ id: 'B', annualSalary: 100_000, benefits: 0 })], {
      actuals: [{ positionId: 'P1', personId: 'A', month: '2030-01', days: 0, cost: 9_000 }],
    });
    const p = r.team.positions[0]!;
    expect(p.actualCost).toBe(9_000);
    expect(p.people[0]!.cost).toBeCloseTo(9_000 + 21 * 400, 6); // 19 days in January, 21 in February
    expect(p.months['2030-01']!.cost).toBeCloseTo(9_000 + 19 * 400, 6);
    expect(p.months['2030-01']!.actual).toBe(true);
    const line = r.lines[0]!;
    expect(line.costActual).toBe(9_000);
    expect(line.costEac).toBeCloseTo(p.cost, 6);
  });
});

describe('matching the plan to people', () => {
  it('raises weeks to the people working and never lowers them', async () => {
    const { matchPlanToPeople } = await import('../src/index.js');
    const weeks = { '2030-01-07': 1, '2030-01-14': 2 };
    // Two people from Wed 2 Jan (early), one leaves Fri 11 Jan.
    const out = matchPlanToPeople(weeks, [{ start: '2030-01-02', end: null }, { start: '2030-01-07', end: '2030-01-11' }], 5);
    expect(out).toEqual({ '2029-12-31': 0.6, '2030-01-07': 2, '2030-01-14': 2 });
  });
});

describe('weeks the plan leaves empty', () => {
  // One seat for 8 weeks, with two weeks (28 Jan and 4 Feb) left out of the plan, as a holiday break might be.
  const weeks: Record<string, number> = {};
  for (let t = Date.parse('2030-01-07T00:00:00Z'), i = 0; i < 8; i++, t += 7 * 86_400_000) {
    const w = new Date(t).toISOString().slice(0, 10);
    if (w !== '2030-01-28' && w !== '2030-02-04') weeks[w] = 1;
  }
  const seat: TeamPosition = { ...lead, bonusAssumptionId: '', weeks };
  const run = (p: TeamPosition) => {
    const base = input([p]);
    return calculateProgram({ ...base, team: { ...base.team!, people: [person()] } }).team.positions[0]!;
  };

  it('counts a full-time person through the break and says where the unbilled days are', () => {
    const p = run(seat);
    expect(p.people[0]!.days).toBe(40);
    expect(p.unbilledDays).toBe(10);
    expect(p.unbilledSpans).toEqual([{ from: '2030-01-28', to: '2030-02-08', days: 10, kind: 'unplanned' }]);
    expect(p.revenue).toBe(30 * 1000);
  });

  it('records the break as not charged: planned, costed, no revenue, nothing flagged', async () => {
    const { addMissingWeeks } = await import('../src/index.js');
    const before = run(seat);
    const filled = addMissingWeeks(seat.weeks, [{ start: '2030-01-07', end: null }], 5);
    expect(filled['2030-01-28']).toBe(1);
    const p = run({ ...seat, weeks: filled, unchargedWindows: [{ from: '2030-01-28', to: '2030-02-08' }] });
    expect(p.unbilledDays).toBe(0);
    expect(p.check).toBe('OK');
    expect(p.revenue).toBe(before.revenue);
    expect(p.cost).toBeCloseTo(before.cost, 6);
  });
});

describe('one-time team costs and part-time people', () => {
  // Two seats, Monday weeks through January and February 2030 (8 weeks, 40 days a seat).
  const weeks: Record<string, number> = {};
  for (let t = Date.parse('2030-01-07T00:00:00Z'), i = 0; i < 8; i++, t += 7 * 86_400_000) weeks[new Date(t).toISOString().slice(0, 10)] = 2;
  const pair: TeamPosition = { ...lead, bonusAssumptionId: '', weeks };
  const rules: TeamOneTimeRule[] = [
    { id: 'ONB', name: 'Onboarding', basis: 'Salary %', assumptionId: 'ONB_PCT', offsetMonths: 0, spreadMonths: 1, appliesTo: 'Employees', everyNewPerson: true },
    { id: 'IT', name: 'IT equipment', basis: 'Per person', assumptionId: 'IT_EACH', offsetMonths: 0, spreadMonths: 1, appliesTo: 'All', everyNewPerson: true },
  ];
  const run = (people: TeamPerson[], extra: { rules?: TeamOneTimeRule[]; entries?: TeamOneTimeEntry[]; position?: Partial<TeamPosition>; asOfDate?: string } = {}) => {
    const base = input([{ ...pair, ...extra.position }]);
    return calculateProgram({
      ...base,
      settings: { ...base.settings, asOfDate: extra.asOfDate ?? base.settings.asOfDate },
      assumptions: [...base.assumptions, { id: 'ONB_PCT', version: 1, status: 'Active', value: 0.15 }, { id: 'IT_EACH', version: 1, status: 'Active', value: 3000 }],
      team: { ...base.team!, people, oneTimeRules: extra.rules ?? rules, oneTimeEntries: extra.entries },
    });
  };
  const baseCost = (r: ReturnType<typeof run>) => r.team.positions[0]!.cost - r.team.positions[0]!.oneTimeCost;

  it('charges each person once on their start, from their own salary, and lowers GP', () => {
    const r = run([person({ annualSalary: 100_000 }), person({ id: 'B', start: '2030-02-04' })]);
    const p = r.team.positions[0]!;
    const [a, b] = p.people;
    expect(a!.oneTime.map((o) => [o.name, o.amount])).toEqual([['Onboarding', 15_000], ['IT equipment', 3_000]]);
    // B has no salary entered: the position's budget salary.
    expect(b!.oneTime[0]!.amount).toBeCloseTo(125_000 * 0.15, 6);
    expect(b!.oneTime[0]!.budget).toBe(true);
    expect(p.months['2030-02']!.cost).toBeGreaterThan(0);
    expect(p.oneTimeCost).toBeCloseTo(15_000 + 3_000 + 18_750 + 3_000, 6);
    // B's open seat in January is forecast as a hire, and B starting cancels it: no double count.
    expect(p.openSeatHires).toEqual([]);
    expect(r.lines[0]!.costEac).toBeCloseTo(p.cost, 6);
    expect(r.team.oneTime.filter((o) => o.month === '2030-01').reduce((s, o) => s + o.amount, 0)).toBeCloseTo(18_000, 6);
    expect(r.lines[0]!.costSigned).toBeGreaterThanOrEqual(18_000);
  });

  it('forecasts open seats as hires on their expected start at the budget salary', () => {
    const r = run([person()], { position: { openSeatsFrom: '2030-02-04' } });
    const p = r.team.positions[0]!;
    expect(p.openSeatHires).toHaveLength(1);
    expect(p.openSeatHires[0]!.start).toBe('2030-02-04');
    expect(p.openSeatHires[0]!.oneTime.map((o) => o.amount)).toEqual([18_750, 3_000]);
    expect(r.team.oneTime.filter((o) => o.personId === null).every((o) => o.month === '2030-02')).toBe(true);
  });

  it('does not forecast a second hire when the plan dips and comes back', () => {
    const dip = { ...weeks, '2030-01-21': 1 };
    const r = run([person()], { position: { weeks: dip } });
    expect(r.team.positions[0]!.openSeatHires).toHaveLength(1);
  });

  it('flags overrides above double the rule, and costs unpaid 3 months after a start', () => {
    const entries: TeamOneTimeEntry[] = [{ personId: 'A', ruleId: 'ONB', amount: 40_000, actual: null }, { personId: 'A', ruleId: 'IT', amount: null, actual: 2_500 }];
    const people = [person({ annualSalary: 100_000 })];
    // A starts January 2030: in April 2030 the onboarding cost is still unpaid; IT was paid.
    expect(run(people, { entries, asOfDate: '2030-04-01' }).health).toMatchObject({ oneTimeHighOverrides: 1, oneTimeUnpaid: 1 });
    expect(run(people, { entries, asOfDate: '2030-03-31' }).health.oneTimeUnpaid).toBe(0);
    expect(run(people, { asOfDate: '2030-01-01' }).health).toMatchObject({ oneTimeHighOverrides: 0, oneTimeUnpaid: 0 });
  });

  it('takes overrides and actuals per person, and skips people who moved in', () => {
    const r = run([person({ annualSalary: 100_000 }), person({ id: 'B', annualSalary: 80_000, movedIn: true })], {
      entries: [{ personId: 'A', ruleId: 'ONB', amount: 40_000, actual: null }, { personId: 'A', ruleId: 'IT', amount: null, actual: 2_500, actualMonth: '2029-12' }],
    });
    const p = r.team.positions[0]!;
    const [a, b] = p.people;
    expect(a!.oneTime.map((o) => o.amount)).toEqual([40_000, 2_500]);
    expect(a!.oneTime[0]!.forecast).toBe(15_000);
    expect(b!.oneTime).toEqual([]);
    expect(p.months['2029-12']!.cost).toBe(2_500);
    expect(p.months['2029-12']!.actual).toBe(true);
    expect(p.actualCost).toBe(2_500);
    expect(r.lines[0]!.costActual).toBe(2_500);
  });

  it('applies offset and spread, contractors only to rules that include them', () => {
    const spread: TeamOneTimeRule[] = [{ ...rules[0]!, offsetMonths: -1, spreadMonths: 2 }, rules[1]!];
    const r = run([person({ annualSalary: 100_000 }), person({ id: 'B', annualSalary: 100_000 })], { rules: spread });
    const p = r.team.positions[0]!;
    expect(p.people[0]!.oneTime[0]!.months).toEqual({ '2029-12': 7_500, '2030-01': 7_500 });
    const c = run([person({ dayCost: 500 }), person({ id: 'B', dayCost: 500 })], { position: { employment: 'Contractor', dayCost: 400 } });
    expect(c.team.positions[0]!.people[0]!.oneTime.map((o) => o.name)).toEqual(['IT equipment']);
  });

  it('skips replacements for rules that only cover a first hire', () => {
    const firstOnly: TeamOneTimeRule[] = [{ ...rules[1]!, everyNewPerson: false }];
    const r = run(
      [person(), person({ id: 'B', end: '2030-01-18', endReason: 'Resigned' }), person({ id: 'C', start: '2030-02-04', replacesId: 'B' })],
      { rules: firstOnly },
    );
    expect(r.team.positions[0]!.people.map((x) => x.oneTimeCost)).toEqual([3_000, 3_000, 0]);
    expect(r.team.positions[0]!.openSeatHires).toEqual([]);
  });

  it('makes no change without rules', () => {
    const a = run([person()], { rules: [] });
    expect(a.team.positions[0]!.oneTimeCost).toBe(0);
    expect(a.team.oneTime).toEqual([]);
    expect(baseCost(a)).toBeCloseTo(a.team.positions[0]!.cost, 6);
  });

  it('counts a part-time person as their share of a seat in days, pay and billing', () => {
    const half = { ...weeks };
    for (const w of Object.keys(half)) half[w] = 0.5;
    const r = run([person({ annualSalary: 100_000, benefits: 0, fte: 0.5 })], { rules: [], position: { weeks: half } });
    const p = r.team.positions[0]!;
    expect(p.people[0]!.days).toBe(20);
    expect(p.people[0]!.cost).toBeCloseTo(20 * 400, 6);
    expect(p.revenue).toBe(20 * 1000);
    expect(p.unbilledDays).toBe(0);
    expect(p.check).toBe('OK');
    expect(p.seats).toMatchObject({ planned: 0.5, filled: 0.5, open: 0 });
  });
});

describe('client invoices on a workstream team', () => {
  it('counts what was invoiced as Actual and keeps the rest at the team tier in proportion', () => {
    const plain = calculateProgram(input([lead]));
    const base = plain.lines.find((l) => l.id === teamLineId('Central'))!;
    const withInvoices = input([lead]);
    withInvoices.team!.invoiced = { Central: 6_000 };
    const r = calculateProgram(withInvoices);
    const line = r.lines.find((l) => l.id === teamLineId('Central'))!;
    expect(line.tier).toBe('Approved');
    expect(line.invoiced).toBe(6_000);
    // Revenue and cost do not move; only the firmness split and the range.
    expect(line.revenueEac).toBe(base.revenueEac);
    expect(line.costEac).toBeCloseTo(base.costEac, 6);
    expect(line.revActual).toBe(6_000);
    expect(line.revApproved).toBeCloseTo(9_000, 6);
    expect(line.revActual + line.revApproved + line.revSubmitted + line.revEstimate + line.revAllowance).toBeCloseTo(line.revenueEac, 6);
    // Approved moves ±10%; the invoiced part does not.
    expect(line.downsideRevenue).toBeCloseTo(6_000 + 9_000 * 0.9, 6);
    expect(line.upsideRevenue).toBeCloseTo(6_000 + 9_000 * 1.1, 6);
  });

  it('caps Actual at the revenue and makes no change with nothing invoiced', () => {
    const over = input([lead]);
    over.team!.invoiced = { Central: 20_000, Elsewhere: 5_000 };
    const line = calculateProgram(over).lines.find((l) => l.id === teamLineId('Central'))!;
    expect(line.invoiced).toBe(20_000);
    expect(line.revActual).toBe(15_000);
    expect(line.revApproved).toBe(0);
    expect(line.downsideRevenue).toBeCloseTo(15_000, 6);

    const none = input([lead]);
    none.team!.invoiced = {};
    const a = calculateProgram(none).lines.find((l) => l.id === teamLineId('Central'))!;
    const b = calculateProgram(input([lead])).lines.find((l) => l.id === teamLineId('Central'))!;
    expect(a).toEqual(b);
  });
});

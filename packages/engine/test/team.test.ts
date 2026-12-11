// Team plan: weekly headcount costed from pay and charged at client day rates.
// All values are fictional.

import { describe, expect, it } from 'vitest';
import { calculateProgram, teamLineId, type ProgramInput, type TeamPosition } from '../src/index.js';

const band = { low: 0, high: 0 };

function input(positions: TeamPosition[], extra: Partial<ProgramInput> = {}): ProgramInput {
  return {
    settings: {
      name: 'Test', currency: 'USD', asOfDate: '2030-01-01', assumptionSet: 'active', contingencyBudget: 0, managementReservePct: 0,
      phasingStart: '2030-01', phasingMonths: 12,
    },
    bands: {
      quantity: { Approved: { low: -0.1, high: 0.1 } },
      clientRate: { Agreed: band, Proposed: { low: -0.2, high: 0 } },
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
      { itemCode: 'ROLE-B', version: 1, lifecycle: 'Active', agreement: 'Proposed', rate: 500 },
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
    expect(line.revRateCardAgreed + line.revRateCardNotAgreed).toBeCloseTo(line.revenueEac, 6);
    expect(line.costActual + line.costOpenPO + line.costSigned + line.costQuoted + line.costFallback).toBeCloseTo(line.costEac, 6);
  });

  it('widens the phasing timeline to every month a line touches, keeping the configured window as is', () => {
    const early = { ...lead, weeks: { '2029-11-05': 1 } };
    const r = calculateProgram(input([early]));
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
    expect(p.clientStatus).toBe('Proposed');
    expect(r.lines[0]!.costQuoted).toBe(6000);
    expect(r.lines[0]!.revRateCardNotAgreed).toBe(7500);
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

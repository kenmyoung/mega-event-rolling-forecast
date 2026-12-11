import { describe, expect, it } from 'vitest';
import { BRIDGE_EXPENSES, BRIDGE_ONE_TIME, compareForecasts, gpBridge } from '../src/compare.js';

const L = (id: string, venue: string, workstream: string, revenueEac: number, costEac: number) => ({ id, venue, workstream, revenueEac, costEac });
const prior = [L('A', 'V1', 'W1', 100, 60), L('B', 'V2', 'W2', 50, 30), L('C', 'V2', 'W1', 10, 5)];
const current = [L('A', 'V1', 'W1', 120, 70), L('B', 'V2', 'W2', 50, 40), L('D', 'V1', 'W3', 20, 10)];

describe('gpBridge', () => {
  it('reconciles prior GP plus steps to current GP', () => {
    const b = gpBridge(prior, current);
    expect(b.priorGrossProfit).toBe(65);
    expect(b.steps).toEqual({ W1: { revenue: 10, cost: -5, gp: 5 }, W2: { revenue: 0, cost: -10, gp: -10 }, W3: { revenue: 20, cost: -10, gp: 10 } });
    expect(b.currentGrossProfit).toBe(current.reduce((s, l) => s + l.revenueEac - l.costEac, 0));
  });
});

describe('compareForecasts', () => {
  it('groups by level and marks added and removed keys', () => {
    const lines = compareForecasts(prior, current, 'line');
    expect(lines.map((r) => [r.key, r.status, r.delta.gp])).toEqual([
      ['A', 'both', 10],
      ['B', 'both', -10],
      ['D', 'added', 10],
      ['C', 'removed', -5],
    ]);
    const venues = compareForecasts(prior, current, 'venue');
    expect(venues.find((r) => r.key === 'V1')?.delta).toEqual({ revenue: 40, cost: 20, gp: 20 });
    const program = compareForecasts(prior, current, 'program');
    expect(program).toHaveLength(1);
    expect(program[0]!.delta.gp).toBe(gpBridge(prior, current).currentGrossProfit - 65);
  });
});

describe('bridge drivers', () => {
  it('moves expense lines and team one-time costs to their own steps', () => {
    const prior = [
      { workstream: 'A', revenueEac: 100, costEac: 60 },
      { workstream: 'Team', revenueEac: 50, costEac: 40, oneTimeCost: 5 },
    ];
    const current = [
      { workstream: 'A', revenueEac: 110, costEac: 60 },
      { workstream: 'Team', revenueEac: 50, costEac: 48, oneTimeCost: 12 },
      { workstream: 'A', revenueEac: 0, costEac: 9, expense: true },
    ];
    const b = gpBridge(prior, current);
    expect(b.steps.A).toEqual({ revenue: 10, cost: -0, gp: 10 });
    expect(b.steps.Team).toEqual({ revenue: 0, cost: -1, gp: -1 });
    expect(b.steps[BRIDGE_ONE_TIME]).toEqual({ revenue: 0, cost: -7, gp: -7 });
    expect(b.steps[BRIDGE_EXPENSES]).toEqual({ revenue: 0, cost: -9, gp: -9 });
    expect(b.currentGrossProfit).toBe(b.priorGrossProfit + 10 - 1 - 7 - 9);
  });
});

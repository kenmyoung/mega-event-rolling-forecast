import { describe, expect, it } from 'vitest';
import { waterfall } from './bridge';

describe('waterfall', () => {
  it('orders steps by size, chains them and ends on the current total', () => {
    const w = waterfall({ priorGrossProfit: 100, steps: { A: { revenue: 5, cost: -15, gp: -10 }, B: { revenue: 30, cost: 0, gp: 30 }, C: { revenue: 0, cost: 0.1, gp: 0.1 } }, currentGrossProfit: 120.1 }, { from: 'Then', to: 'Now' });
    expect(w.bars.map((b) => [b.label, b.kind, b.start, b.end])).toEqual([
      ['Then', 'total', 0, 100],
      ['B', 'up', 100, 130],
      ['A', 'down', 130, 120],
      ['Now', 'total', 0, 120.1],
    ]);
    expect(w.hidden).toBe(1);
    expect([w.lo, w.hi]).toEqual([100, 130]);
  });
});

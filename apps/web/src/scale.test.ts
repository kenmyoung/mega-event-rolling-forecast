import { describe, expect, it } from 'vitest';
import { firmnessShares, shares } from './firmness';
import { linear, rangePositions, ticks } from './scale';

describe('chart helpers', () => {
  it('scales linearly', () => {
    const s = linear([0, 10], [100, 0]);
    expect([s(0), s(5), s(10)]).toEqual([100, 50, 0]);
  });
  it('makes round ticks', () => {
    expect(ticks(0, 4_200_000)).toEqual([0, 1_000_000, 2_000_000, 3_000_000, 4_000_000]);
    expect(ticks(0, 90)).toEqual([0, 20, 40, 60, 80]);
    expect(ticks(-300, 1000)).toContain(0);
  });
  it('places the GP range inside the strip, in order', () => {
    const p = rangePositions(11.9, 16.7, 19.8);
    expect(p.down).toBeGreaterThan(0);
    expect(p.up).toBeLessThan(1);
    expect(p.down).toBeLessThan(p.expected);
    expect(p.expected).toBeLessThan(p.up);
  });
  it('turns firmness into shares that sum to one', () => {
    const s = firmnessShares({ actual: 10, approved: 20, submitted: 50, estimate: 20, allowance: 0 });
    expect(s).toEqual({ actual: 0.1, approved: 0.2, submitted: 0.5, estimate: 0.2, allowance: 0 });
    expect(shares({ a: 0, b: 0 }, ['a', 'b'])).toEqual({ a: 0, b: 0 });
  });
});

import { cellColors, cellFirmness } from './firmness-grid';

describe('certainty grid colours', () => {
  it('runs from softest (light) to firmest (dark, white text)', () => {
    expect(cellFirmness(0, 4, 0, 3)).toBe(0);
    expect(cellFirmness(3, 4, 2, 3)).toBe(1);
    expect(cellColors(0)).toEqual({ bg: '#EEF2FC', ink: '#15171C' });
    expect(cellColors(1)).toEqual({ bg: '#1D3A8A', ink: '#FFFFFF' });
  });
});

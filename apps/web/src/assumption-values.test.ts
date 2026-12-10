import { describe, expect, it } from 'vitest';
import { fromInput, showChange, showValue, toInput } from './assumption-values';

describe('assumption values', () => {
  it('reads by unit', () => {
    expect(showValue(0.42, '%')).toBe('42%');
    expect(showValue(0.425, '%')).toBe('42.5%');
    expect(showValue(180000, 'USD')).toBe('$180,000');
    expect(showValue(3, '')).toBe('3');
    expect(showChange(0.45, 0.42, '%')).toBe('−3.0% pts');
    expect(showChange(180000, 200000, 'USD')).toBe('+$20,000');
  });
  it('types percentages as percentages', () => {
    expect(toInput(0.425, '%')).toBe('42.5');
    expect(fromInput('42.5', '%')).toBeCloseTo(0.425, 10);
    expect(fromInput('$200,000', 'USD')).toBe(200000);
    expect(fromInput('', '%')).toBeNull();
    expect(fromInput('abc', '')).toBeNull();
  });
});

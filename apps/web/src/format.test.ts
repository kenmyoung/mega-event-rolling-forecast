import { describe, expect, it } from 'vitest';
import { date, money, month, monthRange, pct, rateStatusLabel } from './format';

describe('format', () => {
  it('formats money compactly with a true minus', () => {
    expect(money(48_600_000)).toBe('$48.6M');
    expect(money(950_000)).toBe('$950K');
    expect(money(1234)).toBe('$1,234');
    expect(money(-1_700_000)).toBe('−$1.7M');
    expect(money(400_000, 'USD', { sign: true })).toBe('+$400K');
    expect(money(-0.2)).toBe('$0');
    expect(money(1234567, 'USD', { compact: false })).toBe('$1,234,567');
    expect(money(2_500_000, 'EUR')).toBe('€2.5M');
  });
  it('formats percentages', () => {
    expect(pct(0.3437)).toBe('34.4%');
    expect(pct(-0.012, 1)).toBe('−1.2%');
    expect(pct(0.004, 1, { sign: true })).toBe('+0.4%');
    expect(pct(-0.0001)).toBe('0.0%');
  });
  it('formats months and dates', () => {
    expect(month('2028-03')).toBe('Mar 2028');
    expect(month('2028-03', true)).toBe('Mar 28');
    expect(date('2026-12-09')).toBe('9 Dec 2026');
    expect(monthRange('2028-03', '2028-08')).toBe('Mar–Aug 2028');
    expect(monthRange('2027-11', '2028-02')).toBe('Nov 2027–Feb 2028');
    expect(monthRange(null, null)).toBe('Not phased');
  });
});

describe('rateStatusLabel', () => {
  it('shows the lowest agreement tier as not submitted, so an adopted rate does not read as a proposal', () => {
    expect(rateStatusLabel('Proposed')).toBe('Not submitted');
    expect(rateStatusLabel('Submitted')).toBe('Submitted');
    expect(rateStatusLabel('Agreed')).toBe('Agreed');
  });
  it('falls back when there is no rate', () => {
    expect(rateStatusLabel('None')).toBe('No rate');
    expect(rateStatusLabel(undefined)).toBe('No rate');
    expect(rateStatusLabel('', '')).toBe('');
  });
});

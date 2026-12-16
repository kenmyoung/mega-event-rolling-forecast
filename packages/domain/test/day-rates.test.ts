import { describe, expect, it } from 'vitest';
import { DAY_TYPE_MAX, SHIFT_MAX, dayRatesProblem, dayRatesSchema, holidaysFirst } from '../src/index.js';

const t = (name: string, weekdays: number[], holidays = false, retired = false) => ({ name, weekdays, holidays, retired });
const ok = { dayTypes: [t('Saturday', [6]), t('Sunday', [0]), t('Public holiday', [], true)], holidays: [{ date: '2030-01-01' }], shifts: [{ name: 'Day' }, { name: 'Overnight' }] };

describe('day types, holidays and shifts as a set', () => {
  it('accepts a set where every day has one day type at most', () => {
    expect(dayRatesProblem(ok)).toBeNull();
    expect(dayRatesProblem({ dayTypes: [], holidays: [] })).toBeNull();
  });

  it('wants names that are unique whatever the capitals, retired ones included', () => {
    expect(dayRatesProblem({ ...ok, dayTypes: [t('Sunday', [0]), t(' sunday ', [6])] })).toBe('Two day types are named sunday');
    expect(dayRatesProblem({ ...ok, dayTypes: [t('Sunday', [0]), t('SUNDAY', [0], false, true)] })).toBe('Two day types are named SUNDAY');
    expect(dayRatesProblem({ ...ok, shifts: [{ name: 'Day' }, { name: 'day' }] })).toBe('Two shifts are named day');
  });

  it('refuses a weekday or the holiday list under two day types, and a day type that covers nothing', () => {
    expect(dayRatesProblem({ ...ok, dayTypes: [t('Weekend', [0, 6]), t('Sunday', [0])] })).toBe('Sunday is covered by both Weekend and Sunday');
    expect(dayRatesProblem({ ...ok, dayTypes: [t('Bank holiday', [], true), t('Sunday', [0], true)] })).toBe('Holidays are covered by both Bank holiday and Sunday');
    expect(dayRatesProblem({ ...ok, dayTypes: [t('Sunday', [])] })).toBe('Sunday covers no days');
  });

  it('leaves retired day types out of the cover checks: they cover nothing', () => {
    expect(dayRatesProblem({ ...ok, dayTypes: [t('Weekend', [0, 6], true, true), t('Sunday', [0], true)] })).toBeNull();
    expect(dayRatesProblem({ ...ok, dayTypes: [t('Old', [], false, true)] })).toBeNull();
  });

  it('caps live day types and live shifts', () => {
    const many = Array.from({ length: DAY_TYPE_MAX + 1 }, (_, i) => t(`Type ${i}`, i < 7 ? [i] : [], i === 7, i > 7));
    expect(dayRatesProblem({ ...ok, dayTypes: many })).toBeNull();
    expect(dayRatesProblem({ ...ok, dayTypes: Array.from({ length: DAY_TYPE_MAX + 1 }, (_, i) => t(`Type ${i}`, [0])) })).toBe(`A program can have up to ${DAY_TYPE_MAX} day types`);
    expect(dayRatesProblem({ ...ok, shifts: Array.from({ length: SHIFT_MAX + 1 }, (_, i) => ({ name: `Shift ${i}` })) })).toBe(`A program can have up to ${SHIFT_MAX} shifts`);
    expect(dayRatesProblem({ ...ok, shifts: Array.from({ length: SHIFT_MAX + 1 }, (_, i) => ({ name: `Shift ${i}`, retired: i === 0 })) })).toBeNull();
  });

  it('refuses a holiday date listed twice', () => {
    expect(dayRatesProblem({ ...ok, holidays: [{ date: '2030-01-01' }, { date: '2030-01-01' }] })).toBe('A holiday date is listed twice');
  });

  it('puts the day type that covers holidays first, so a holiday wins over its weekday', () => {
    expect(holidaysFirst(ok.dayTypes).map((d) => d.name)).toEqual(['Public holiday', 'Saturday', 'Sunday']);
  });

  it('reads a set as it is saved, filling in what is left out', () => {
    const read = dayRatesSchema.parse({ dayTypes: [{ name: ' Sunday ', weekdays: [0] }], shifts: [{ name: 'Day' }] });
    expect(read).toEqual({ dayTypes: [{ name: 'Sunday', weekdays: [0], holidays: false, retired: false }], holidays: [], shifts: [{ name: 'Day', retired: false }] });
    expect(dayRatesSchema.safeParse({ dayTypes: [{ id: 'sun', name: 'Sunday', weekdays: [0] }] }).success).toBe(false);
    expect(dayRatesSchema.safeParse({ dayTypes: [{ name: 'Sunday', weekdays: [7] }] }).success).toBe(false);
  });
});

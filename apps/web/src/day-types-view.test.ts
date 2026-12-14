import { describe, expect, it } from 'vitest';
import { codeFrom, coverage, dayRatesError, mergeHolidays, parseHolidays, readDayPrices, shadowed } from './day-types-view';

const t = (name: string, weekdays: number[], holidays = false) => ({ code: codeFrom(name), name, weekdays, holidays });

describe('day types on screen', () => {
  it('makes codes from names, avoiding ones taken and the overnight key', () => {
    expect(codeFrom('Public holiday')).toBe('public-holiday');
    expect(codeFrom('Sunday', ['sunday'])).toBe('sunday-2');
    expect(codeFrom('Overnight')).toBe('overnight-day');
  });

  it('says what a day type covers', () => {
    expect(coverage({ weekdays: [6, 0], holidays: true })).toBe('Sun, Sat and holidays');
    expect(coverage({ weekdays: [0], holidays: false })).toBe('Sun');
  });

  it('reads pasted holidays and refuses lines without an ISO date', () => {
    expect(parseHolidays('2030-01-01\tNew Year\n\n2030-7-4, Mid-year\n01/02/2030 Odd')).toEqual({
      holidays: [{ date: '2030-01-01', name: 'New Year' }, { date: '2030-07-04', name: 'Mid-year' }],
      errors: ['Line 4: start with a date as YYYY-MM-DD'],
    });
    expect(parseHolidays('2030-02-30 Nope').errors).toEqual(['Line 1: 2030-02-30 is not a date']);
    expect(mergeHolidays([{ date: '2030-07-04', name: 'Old' }], [{ date: '2030-01-01', name: 'A' }, { date: '2030-07-04', name: '' }])).toEqual([
      { date: '2030-01-01', name: 'A' },
      { date: '2030-07-04', name: 'Old' },
    ]);
  });

  it('checks the set and finds day types an earlier one hides', () => {
    expect(dayRatesError({ dayTypes: [t('Sunday', [])], holidays: [], overnight: {} })).toBe('Sunday covers no days');
    const s = { dayTypes: [t('Weekend', [0, 6], true), t('Sunday', [0])], holidays: [], overnight: {} };
    expect(dayRatesError(s)).toBeNull();
    expect(shadowed(s)).toEqual(['Sunday']);
  });

  it('reads typed day prices, blanks left out', () => {
    expect(readDayPrices({ sun: '$1,600', hol: '', overnight: '1600.5' })).toEqual({ prices: { sun: 1600, overnight: 1600.5 } });
    expect(readDayPrices({ sun: 'abc' })).toEqual({ error: 'abc is not a price' });
  });
});

describe('day type of a date', () => {
  it('matches the engine: first covering type wins, holidays included', async () => {
    const { dayTypeResolver } = await import('./day-types-view');
    const typeOf = dayTypeResolver({ dayTypes: [t('Holiday', [], true), t('Sunday', [0])], holidays: [{ date: '2030-05-06', name: 'x' }], overnight: {} });
    expect(['2030-05-04', '2030-05-05', '2030-05-06'].map(typeOf)).toEqual(['', 'sunday', 'holiday']);
  });
});

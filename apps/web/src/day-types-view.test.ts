import { describe, expect, it } from 'vitest';
import type { DayRates } from './api';
import { coverage, coveredBy, dayTypeName, dayTypeResolver, heldPriceKeys, mergeHolidays, nextName, parseHolidays, priceColumns, readDayPrices, shiftChoices, shiftNote, standardShift } from './day-types-view';

const t = (id: string, name: string, weekdays: number[], holidays = false, retired = false) => ({ id, name, weekdays, holidays, retired });
const shift = (id: string, name: string, more: { standard?: boolean; retired?: boolean } = {}) => ({ id, name, retired: false, ...more });
const set = (over: Partial<DayRates> = {}): DayRates => ({
  dayTypes: [t('d-sun', 'Sunday', [0]), t('d-hol', 'Public holiday', [], true), t('d-old', 'Saturday', [6], false, true)],
  holidays: [{ date: '2030-05-06', name: 'x' }],
  shifts: [shift('s-day', 'Day', { standard: true }), shift('s-night', 'Overnight'), shift('s-old', 'Evening', { retired: true })],
  ...over,
});

describe('day types on screen', () => {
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

  it('suggests a name nothing else has', () => {
    expect(nextName('Day type', [])).toBe('Day type 1');
    expect(nextName('Day type', ['Sunday', 'day type 3'])).toBe('Day type 4');
  });

  it('names the live day type that already covers a day, so one day has one day type', () => {
    const s = set();
    expect(coveredBy(s, 1, 0)).toBe('Sunday');
    expect(coveredBy(s, 0, 0)).toBeUndefined();
    expect(coveredBy(s, 0, 'holidays')).toBe('Public holiday');
    // A retired day type covers nothing.
    expect(coveredBy(s, 0, 6)).toBeUndefined();
  });

  it('reads typed day prices, blanks left out', () => {
    expect(readDayPrices({ a: '$1,600', b: '', c: '1600.5' })).toEqual({ prices: { a: 1600, c: 1600.5 } });
    expect(readDayPrices({ a: 'abc' })).toEqual({ error: 'abc is not a price' });
  });
});

describe('shifts on screen', () => {
  it('offers the live shifts, and a row’s own when it is retired', () => {
    expect(shiftChoices(set()).map((c) => c.name)).toEqual(['Day', 'Overnight']);
    expect(shiftChoices(set(), 's-old').map((c) => c.name)).toEqual(['Day', 'Overnight', 'Evening (retired)']);
    expect(shiftChoices(undefined)).toEqual([]);
  });

  it('knows the standard shift and names any other', () => {
    expect(standardShift(set())?.id).toBe('s-day');
    expect(shiftNote(set(), 's-day')).toBe('');
    expect(shiftNote(set(), null)).toBe('');
    expect(shiftNote(set(), 's-night')).toBe('Overnight');
  });
});

describe('price columns', () => {
  it('lists live day types, then live shifts other than the standard one', () => {
    expect(priceColumns(set())).toEqual([
      { key: 'd-sun', label: 'Sunday' },
      { key: 'd-hol', label: 'Public holiday' },
      { key: 's-night', label: 'Overnight shift' },
    ]);
    expect(priceColumns(undefined)).toEqual([]);
  });

  it('names a day type or shift by its id, and leaves an unknown key as it is', () => {
    expect(dayTypeName(set(), '')).toBe('Other days');
    expect(dayTypeName(set(), 'd-old')).toBe('Saturday');
    expect(dayTypeName(set(), 's-night')).toBe('Overnight');
    expect(dayTypeName(set(), 'sun')).toBe('sun');
  });

  it('collects every key the rates of an item hold', () => {
    expect(heldPriceKeys([{ a: 1, b: 2 }, undefined, { b: 3, c: 4 }])).toEqual(['a', 'b', 'c']);
  });
});

describe('day type of a date', () => {
  it('matches the calculation: a holiday wins over its weekday and retired day types cover nothing', () => {
    // 2030-05-04 is a Saturday, 05 a Sunday, 06 a Monday and a holiday.
    const typeOf = dayTypeResolver(set());
    expect(['2030-05-04', '2030-05-05', '2030-05-06'].map(typeOf)).toEqual(['', 'd-sun', 'd-hol']);
    const sundayHoliday = dayTypeResolver(set({ holidays: [{ date: '2030-05-05', name: 'x' }] }));
    expect(sundayHoliday('2030-05-05')).toBe('d-hol');
    expect(dayTypeResolver(undefined)('2030-05-05')).toBe('');
  });
});

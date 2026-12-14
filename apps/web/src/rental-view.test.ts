import { describe, expect, it } from 'vitest';
import { draftFrom, mixWords, nextPeriod, readRental, rentalSummary } from './rental-view';

describe('rental rates on screen', () => {
  it('reads a day price, periods and per-unit charges', () => {
    const d = { day: '$120', periods: [{ name: '4 weeks', days: '28', price: '1,800' }, { name: 'Week', days: '7', price: '600' }], dropOff: '75', pickUp: '', minHire: '' };
    expect(readRental(d)).toEqual({ rate: 120, rental: { periods: [{ name: 'Week', days: 7, price: 600 }, { name: '4 weeks', days: 28, price: 1800 }], dropOff: 75 } });
  });

  it('allows a card with no day price, but not one with nothing', () => {
    expect(readRental({ day: '', periods: [{ name: 'Week', days: '7', price: '420' }], dropOff: '', pickUp: '', minHire: '3' })).toEqual({ rate: 0, rental: { periods: [{ name: 'Week', days: 7, price: 420 }], minHireDays: 3 } });
    expect(readRental({ day: '', periods: [], dropOff: '50', pickUp: '', minHire: '' })).toEqual({ error: 'Enter a day price or at least one period' });
  });

  it('says what is wrong with a period', () => {
    const base = { day: '100', dropOff: '', pickUp: '', minHire: '' };
    expect(readRental({ ...base, periods: [{ name: 'Week', days: '7', price: '' }] })).toEqual({ error: 'Week needs a price' });
    expect(readRental({ ...base, periods: [{ name: 'Week', days: '7', price: '1' }, { name: 'Weekly', days: '7', price: '2' }] })).toEqual({ error: 'Two periods are 7 days long' });
    expect(readRental({ ...base, periods: [{ name: 'Day', days: '1', price: '1' }] })).toEqual({ error: 'Enter the one-day price as the day price' });
    expect(readRental({ ...base, periods: [{ name: '', days: '', price: '' }] })).toEqual({ rate: 100, rental: { periods: [] } });
  });

  it('offers a week, then four weeks, then a blank period', () => {
    expect(nextPeriod([])).toEqual({ name: 'Week', days: '7', price: '' });
    expect(nextPeriod([{ name: 'Week', days: '7', price: '1' }])).toEqual({ name: '4 weeks', days: '28', price: '' });
    expect(nextPeriod(draftFrom(1, { periods: [{ name: 'W', days: 7, price: 1 }, { name: 'M', days: 28, price: 2 }] }).periods).name).toBe('');
  });

  it('describes a rate and a hire mix', () => {
    expect(rentalSummary(120, { periods: [{ name: 'Week', days: 7, price: 600 }], dropOff: 75, pickUp: 75 }, 'USD')).toBe('Day $120 · Week $600 · drop-off $75 · pick-up $75');
    expect(mixWords([{ name: 'Week', days: 7, price: 600, count: 2 }, { name: 'Day', days: 1, price: 120, count: 3 }])).toBe('2 × Week + 3 × Day');
  });
});

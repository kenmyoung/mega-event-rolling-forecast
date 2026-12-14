// Rental rates on screen: reading typed periods and charges, and describing a
// rate's periods and a row's hire mix in words. Period names and lengths come
// from each card or quote; the suggestions here are only starting points.

import type { RentalHire, RentalTerms } from './api';
import { money, number } from './format';

export interface PeriodDraft {
  name: string;
  days: string;
  price: string;
}

export interface RentalDraft {
  /** One-day price; blank where the card has none. */
  day: string;
  periods: PeriodDraft[];
  dropOff: string;
  pickUp: string;
  /** Blank = the item's minimum hire. */
  minHire: string;
}

/** Periods offered when adding one, in order: a week, then four weeks (a "month"). */
export const SUGGESTED_PERIODS = [
  { name: 'Week', days: 7 },
  { name: '4 weeks', days: 28 },
] as const;

const text = (v: number | undefined) => (v === undefined ? '' : String(v));

export function draftFrom(rate: number | undefined, rental: RentalTerms | undefined): RentalDraft {
  return {
    day: rate ? String(rate) : '',
    periods: [...(rental?.periods ?? [])].sort((a, b) => a.days - b.days).map((p) => ({ name: p.name, days: String(p.days), price: String(p.price) })),
    dropOff: text(rental?.dropOff),
    pickUp: text(rental?.pickUp),
    minHire: text(rental?.minHireDays),
  };
}

/** The next period to offer: the first suggestion not on the rate yet, else a blank one. */
export function nextPeriod(periods: readonly PeriodDraft[]): PeriodDraft {
  const taken = new Set(periods.map((p) => Number(p.days)));
  const s = SUGGESTED_PERIODS.find((x) => !taken.has(x.days));
  return s ? { name: s.name, days: String(s.days), price: '' } : { name: '', days: '', price: '' };
}

const readMoney = (raw: string) => {
  const t = raw.replace(/[\s,$]/g, '');
  if (t === '') return { blank: true as const };
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? { value: n } : { error: `${raw.trim()} is not a price` };
};

/** Reads a draft into a rate and rental terms, or says what is wrong. */
export function readRental(d: RentalDraft): { rate: number; rental: RentalTerms } | { error: string } {
  const day = readMoney(d.day);
  if ('error' in day) return { error: day.error! };
  const periods: NonNullable<RentalTerms['periods']> = [];
  for (const p of d.periods) {
    if (!p.name.trim() && !p.days.trim() && !p.price.trim()) continue;
    const days = Number(p.days);
    if (!Number.isInteger(days) || days < 1 || days > 366) return { error: `${p.name.trim() || 'A period'} needs a length of 1 to 366 days` };
    if (days === 1) return { error: 'Enter the one-day price as the day price' };
    if (!p.name.trim()) return { error: `Name the ${days}-day period` };
    const price = readMoney(p.price);
    if ('error' in price) return { error: price.error! };
    if ('blank' in price) return { error: `${p.name.trim()} needs a price` };
    if (periods.some((x) => x.days === days)) return { error: `Two periods are ${days} days long` };
    periods.push({ name: p.name.trim(), days, price: price.value! });
  }
  if ('blank' in day && !periods.length) return { error: 'Enter a day price or at least one period' };
  const dropOff = readMoney(d.dropOff);
  const pickUp = readMoney(d.pickUp);
  if ('error' in dropOff) return { error: dropOff.error! };
  if ('error' in pickUp) return { error: pickUp.error! };
  let minHireDays: number | undefined;
  if (d.minHire.trim()) {
    minHireDays = Number(d.minHire);
    if (!Number.isInteger(minHireDays) || minHireDays < 0 || minHireDays > 365) return { error: 'Minimum hire is a whole number of days' };
  }
  const rental: RentalTerms = {
    periods: periods.sort((a, b) => a.days - b.days),
    ...('value' in dropOff ? { dropOff: dropOff.value } : {}),
    ...('value' in pickUp ? { pickUp: pickUp.value } : {}),
    ...(minHireDays !== undefined ? { minHireDays } : {}),
  };
  return { rate: 'value' in day ? day.value! : 0, rental };
}

/** "Day $120 · Week $600 · 4 weeks $1,800 · drop-off $75 · pick-up $75" */
export function rentalSummary(rate: number, rental: RentalTerms | undefined, cur: string): string {
  const parts: string[] = [];
  if (rate > 0) parts.push(`Day ${money(rate, cur, { compact: false })}`);
  for (const p of [...(rental?.periods ?? [])].sort((a, b) => a.days - b.days)) parts.push(`${p.name} ${money(p.price, cur, { compact: false })}`);
  if (rental?.dropOff !== undefined) parts.push(`drop-off ${money(rental.dropOff, cur, { compact: false })}`);
  if (rental?.pickUp !== undefined) parts.push(`pick-up ${money(rental.pickUp, cur, { compact: false })}`);
  if (rental?.minHireDays !== undefined) parts.push(`minimum ${rental.minHireDays} days`);
  return parts.join(' · ');
}

/** "2 × Week + 3 × Day" for a row's hires. */
export function mixWords(mix: RentalHire['mix']): string {
  return mix.map((p) => `${number(p.count, 2)} × ${p.name}`).join(' + ');
}

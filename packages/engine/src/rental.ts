// Rental pricing for vehicles, plant and equipment. A rental rate can offer
// several hire periods (a day, a week, four weeks, …) and per-unit drop-off and
// pick-up charges. Each hire is priced at the cheapest mix of the periods on
// offer that covers its length. The periods, their lengths and the charges are
// rate data from each card or quote; nothing here is specific to a program.

/** How an item is priced. Labor uses day-type prices; Rental uses hire periods; Unit is one price per unit. */
export type PricingModel = 'Labor' | 'Rental' | 'Unit';
export const PRICING_MODELS: PricingModel[] = ['Labor', 'Rental', 'Unit'];

export interface RentalPeriod {
  /** As the card names it, e.g. "Week". */
  name: string;
  /** Length in days, at least 1. */
  days: number;
  price: number;
}

/** The rental part of a client rate or supplier quote. The rate's own price is the one-day price. */
export interface RentalTerms {
  /** Periods longer than a day (a 1-day period here replaces the rate's own price). */
  periods?: RentalPeriod[];
  /** Charged once per unit hired. */
  dropOff?: number;
  pickUp?: number;
  /** Shortest hire this side charges for, in days. Absent = the item's minimum hire. */
  minHireDays?: number;
}

/** One side's rental pricing, ready to price hires. */
export interface RentalSide {
  /** The periods on offer, shortest first; a one-day period only where the rate has a day price. */
  periods: RentalPeriod[];
  dropOff: number;
  pickUp: number;
  minHireDays: number;
}

/** A hire: this many units, each on hire for this many days. */
export interface Hire {
  units: number;
  days: number;
}

export interface MixPart {
  name: string;
  days: number;
  price: number;
  count: number;
}

const MAX_DAYS = 3660;
const EPS = 1e-9;

/** The pricing model an item uses: its own, else Rental for the legacy 'machine-day' unit, else Unit. */
export function pricingOf(item: { pricing?: PricingModel; unit?: string } | undefined): PricingModel {
  if (item?.pricing) return item.pricing;
  return item?.unit === 'machine-day' ? 'Rental' : 'Unit';
}

/** Builds one side's periods from a rate's one-day price and its rental terms. */
export function rentalSide(dayPrice: number, terms: RentalTerms | undefined, itemMinHire: number): RentalSide {
  const extra = (terms?.periods ?? []).filter((p) => p.days >= 1 && Number.isFinite(p.price) && p.price >= 0);
  const hasDay = extra.some((p) => p.days === 1);
  const periods = [...(dayPrice > 0 && !hasDay ? [{ name: 'Day', days: 1, price: dayPrice }] : []), ...extra].sort((a, b) => a.days - b.days || a.price - b.price);
  return {
    periods,
    dropOff: Math.max(0, terms?.dropOff ?? 0),
    pickUp: Math.max(0, terms?.pickUp ?? 0),
    minHireDays: Math.max(0, terms?.minHireDays ?? itemMinHire),
  };
}

/** The lowest price per day the side offers, used as its headline day rate. 0 when it offers nothing. */
export function headlineDayRate(side: RentalSide): number {
  const day = side.periods.find((p) => p.days === 1);
  if (day) return day.price;
  return side.periods.length ? Math.min(...side.periods.map((p) => p.price / p.days)) : 0;
}

/**
 * The cheapest mix of periods covering a hire of this many days. A hire may be
 * covered by a longer period when that is cheaper (six days at a week's price).
 * A part day is charged pro rata at the one-day price where there is one, else
 * rounded up to a whole day.
 */
export function bestMix(periods: RentalPeriod[], days: number): { total: number; parts: MixPart[] } {
  if (!(days > EPS) || !periods.length) return { total: 0, parts: [] };
  const dayPeriod = periods.find((p) => p.days === 1);
  const whole = Math.min(MAX_DAYS, Math.floor(days + EPS));
  const part = whole === MAX_DAYS ? 0 : Math.max(0, days - whole);
  const top = part > EPS ? whole + 1 : whole;
  // cost[d] = cheapest way to cover d days; pick[d] = the period used last.
  const cost = new Array<number>(top + 1).fill(Infinity);
  const pick = new Array<number>(top + 1).fill(-1);
  cost[0] = 0;
  for (let d = 1; d <= top; d++) {
    for (let i = 0; i < periods.length; i++) {
      const p = periods[i]!;
      const c = cost[Math.max(0, d - p.days)]! + p.price;
      if (c < cost[d]! - EPS) {
        cost[d] = c;
        pick[d] = i;
      }
    }
  }
  // A part day: pro rata at the day price, unless covering the whole extra day is cheaper.
  const proRata = part > EPS && dayPeriod ? cost[whole]! + part * dayPeriod.price : Infinity;
  const end = part > EPS && proRata > cost[top]! + EPS ? top : whole;
  const counts = new Map<number, number>();
  for (let d = end; d > 0; ) {
    const i = pick[d]!;
    counts.set(i, (counts.get(i) ?? 0) + 1);
    d = Math.max(0, d - periods[i]!.days);
  }
  const parts: MixPart[] = [...counts.entries()]
    .sort((a, b) => periods[b[0]]!.days - periods[a[0]]!.days)
    .map(([i, count]) => ({ name: periods[i]!.name, days: periods[i]!.days, price: periods[i]!.price, count }));
  let total = cost[end]!;
  if (end === whole && part > EPS && dayPeriod) {
    total += part * dayPeriod.price;
    const existing = parts.find((p) => p.days === 1 && p.name === dayPeriod.name);
    if (existing) existing.count += part;
    else parts.push({ name: dayPeriod.name, days: 1, price: dayPeriod.price, count: part });
  }
  return { total, parts };
}

/**
 * Splits a row into hires. With days by date, each unit is a layer: the first
 * unit is on hire every day with at least one unit, the second every day with
 * at least two, and so on (a part unit counts in proportion). Without days, the
 * row's units are each on hire for its days.
 */
export function hiresOf(row: { units: number; days: number; daily?: Record<string, number> }): Hire[] {
  const values = row.daily ? Object.values(row.daily).filter((v) => v > 0) : [];
  if (!values.length) return row.units > 0 && row.days > 0 ? [{ units: row.units, days: row.days }] : row.units > 0 ? [{ units: row.units, days: 0 }] : [];
  const peak = Math.max(...values);
  const hires: Hire[] = [];
  for (let k = 0; k < peak - EPS; k++) {
    const weight = Math.min(1, peak - k);
    const unitDays = values.reduce((s, v) => s + Math.min(1, Math.max(0, v - k)), 0);
    if (unitDays > EPS) hires.push({ units: weight, days: unitDays / weight });
  }
  return hires;
}

export interface HirePrice {
  /** Hire periods plus charges. */
  total: number;
  hire: number;
  charges: number;
  /** Unit-days charged, after the minimum hire. */
  unitDays: number;
  /** Periods used, summed over the hires (counts × units). */
  mix: MixPart[];
}

/** Prices a set of hires on one side. */
export function priceHires(side: RentalSide, hires: Hire[]): HirePrice {
  let hire = 0;
  let charges = 0;
  let unitDays = 0;
  const mix = new Map<string, MixPart>();
  for (const h of hires) {
    if (!(h.units > 0)) continue;
    const days = Math.max(h.days, side.minHireDays);
    if (!(days > 0)) continue;
    const m = bestMix(side.periods, days);
    hire += h.units * m.total;
    unitDays += h.units * days;
    charges += h.units * (side.dropOff + side.pickUp);
    for (const p of m.parts) {
      const key = `${p.name}|${p.days}|${p.price}`;
      const was = mix.get(key);
      if (was) was.count += p.count * h.units;
      else mix.set(key, { ...p, count: p.count * h.units });
    }
  }
  return { total: hire + charges, hire, charges, unitDays, mix: [...mix.values()].sort((a, b) => b.days - a.days) };
}

/** Unit-days a row is charged on at a minimum hire, as rows were charged before hire periods. */
export function chargedUnitDays(hires: Hire[], minHireDays: number): number {
  return hires.reduce((s, h) => s + (h.units > 0 ? h.units * Math.max(h.days, minHireDays) : 0), 0);
}

/** "2 × Week + 3 × Day" for a mix. */
export function mixText(mix: MixPart[]): string {
  const n = (v: number) => String(Math.round(v * 100) / 100);
  return mix.map((p) => `${n(p.count)} × ${p.name}`).join(' + ');
}

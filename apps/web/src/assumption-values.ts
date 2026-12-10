// How an assumption's value reads and is typed, from its unit: "%" values are
// stored as fractions (0.42) and typed as percentages (42); a currency code
// means money; anything else is a plain number.

import { money, number, pct } from './format';

const isCurrency = (unit: string) => /^[A-Z]{3}$/.test(unit);

export function showValue(value: number, unit: string): string {
  if (unit === '%') return pct(value, value * 100 === Math.round(value * 100) ? 0 : 1);
  if (isCurrency(unit)) return money(value, unit, { compact: false });
  return `${number(value, 4)}${unit ? ` ${unit}` : ''}`;
}

export function showChange(from: number, to: number, unit: string): string {
  if (unit === '%') return `${pct(to - from, 1, { sign: true })} pts`;
  if (isCurrency(unit)) return money(to - from, unit, { sign: true, compact: false });
  return `${to - from > 0 ? '+' : ''}${number(to - from, 4)}`;
}

/** What the person types for a stored value, and back. */
export const toInput = (value: number, unit: string) => (unit === '%' ? String(Math.round(value * 1e6) / 1e4) : String(value));
export function fromInput(text: string, unit: string): number | null {
  const n = Number(text.replace(/[,\s$%]/g, ''));
  if (text.trim() === '' || !Number.isFinite(n)) return null;
  return unit === '%' ? n / 100 : n;
}
export const inputSuffix = (unit: string) => (unit === '%' ? '%' : isCurrency(unit) ? unit : unit);

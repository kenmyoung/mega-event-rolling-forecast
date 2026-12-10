// Number formatting for the screens. Money is compact by default ($48.6M);
// negative values use a true minus sign so columns line up.

const MINUS = '−';

export function money(value: number, currency = 'USD', opts: { compact?: boolean; sign?: boolean } = {}): string {
  const compact = opts.compact ?? true;
  const abs = Math.abs(value);
  const f = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    notation: compact && abs >= 10_000 ? 'compact' : 'standard',
    maximumFractionDigits: compact && abs >= 10_000 ? 1 : 0,
    minimumFractionDigits: 0,
  });
  const text = f.format(abs);
  if (value < 0 && Math.round(abs) !== 0) return MINUS + text;
  if (opts.sign && value > 0 && Math.round(abs) !== 0) return '+' + text;
  return text;
}

export function pct(value: number, digits = 1, opts: { sign?: boolean } = {}): string {
  const v = value * 100;
  const text = Math.abs(v).toFixed(digits) + '%';
  if (v < 0 && Number(Math.abs(v).toFixed(digits)) !== 0) return MINUS + text;
  if (opts.sign && v > 0 && Number(v.toFixed(digits)) !== 0) return '+' + text;
  return text;
}

export function number(value: number, digits = 0): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(value);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2028-03" → "Mar 2028"; short: "Mar 28". */
export function month(ym: string, short = false): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return `${MONTHS[m - 1]} ${short ? String(y).slice(2) : y}`;
}

/** "2026-12-09" → "9 Dec 2026". */
export function date(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** A start and end month as a range: "Mar–Aug 2028", "Nov 2027–Feb 2028". */
export function monthRange(start: string | null, end: string | null): string {
  if (!start && !end) return 'Not phased';
  if (!start || !end) return month((start ?? end)!);
  if (start === end) return month(start);
  const [sy] = start.split('-');
  const [ey] = end.split('-');
  return sy === ey ? `${month(start).split(' ')[0]}–${month(end)}` : `${month(start)}–${month(end)}`;
}

/**
 * How a client rate's agreement status reads on screen. The lowest tier is
 * stored as "Proposed" (the engine's name for it), but an adopted rate in that
 * tier is live in the forecast; it has simply not gone to the client yet. Showing
 * it as "Proposed" made it look as if adopting had not worked.
 */
export function rateStatusLabel(status: string | null | undefined, empty = 'No rate'): string {
  if (!status || status === 'None') return empty;
  if (status === 'Proposed') return 'Not submitted';
  return status;
}

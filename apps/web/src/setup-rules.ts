// Checks for the program setup forms, kept apart from the page so they can be tested.

import type { Band } from './api';

export const PHASES: { key: string; label: string }[] = [
  { key: 'exclusiveUseStart', label: 'Exclusive use starts' },
  { key: 'installStart', label: 'Install starts' },
  { key: 'competitionStart', label: 'Event starts' },
  { key: 'transitionStart', label: 'Transition starts' },
  { key: 'derigStart', label: 'Derig starts' },
  { key: 'derigEnd', label: 'Derig ends' },
];

/** Phase dates must run in order where given. */
export function phaseOrderError(dates: Record<string, string>): string | null {
  const given = PHASES.filter((p) => dates[p.key]);
  for (let i = 1; i < given.length; i++) {
    if (dates[given[i]!.key]! < dates[given[i - 1]!.key]!) return `${given[i]!.label} is before ${given[i - 1]!.label.toLowerCase()}`;
  }
  return null;
}

/** Band rows as typed: percentages as text, so a half-typed "-" survives. */
export interface BandRow {
  tier: string;
  low: string;
  high: string;
}
export const toRows = (l: Band[] | undefined): BandRow[] => (l ?? []).map((b) => ({ tier: b.tier, low: String(+(b.low * 100).toFixed(4)), high: String(+(b.high * 100).toFixed(4)) }));

/** Checks rows and converts them to stored bands, or returns the first problem. */
export function rowsToBands(rows: BandRow[]): { bands: Band[] } | { error: string } {
  const seen = new Set<string>();
  const out: Band[] = [];
  for (const r of rows) {
    const tier = r.tier.trim();
    if (!tier) return { error: 'Every tier needs a name' };
    if (seen.has(tier.toLowerCase())) return { error: `${tier} appears twice` };
    seen.add(tier.toLowerCase());
    const low = Number(r.low);
    const high = Number(r.high);
    if (r.low.trim() === '' || r.high.trim() === '' || !Number.isFinite(low) || !Number.isFinite(high)) return { error: `${tier}: enter both percentages` };
    if (low < -100 || high > 500 || low > 500 || high < -100) return { error: `${tier}: percentages must be between -100 and 500` };
    if (low > high) return { error: `${tier}: low is above high` };
    out.push({ tier, low: low / 100, high: high / 100 });
  }
  return { bands: out };
}


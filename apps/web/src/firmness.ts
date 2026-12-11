// How firm a figure is. One blue scale, darker = firmer (the prototype's
// visual language). Amber is kept for preview mode, orange for downside/risk.

import type { Firmness, FirmnessKey } from './api';

export const FIRMNESS: { key: FirmnessKey; name: string; fill: string; detail: string }[] = [
  { key: 'locked', name: 'Locked', fill: '#1D3A8A', detail: 'invoiced revenue, fixed contracts including approved change orders, and rate-card scope at Agreed rates. Bands are 0%, so this cannot move.' },
  { key: 'priced', name: 'Priced, not agreed', fill: '#2F5BD3', detail: 'rate-card scope at rates the client has not agreed yet (Submitted, or not submitted yet). The rate band applies.' },
  { key: 'budget', name: 'Budget approved', fill: '#6F93E8', detail: 'lines where the client approved a budget but no contract or agreed rates exist yet.' },
  { key: 'assumption', name: 'Assumption', fill: '#B7C9F2', detail: 'revenue estimates with no client approval. The widest band, and usually the biggest driver of the downside.' },
];

export const COST_FIRMNESS: { key: 'actual' | 'openPO' | 'signed' | 'quoted' | 'fallback'; name: string; fill: string }[] = [
  { key: 'actual', name: 'Invoiced', fill: '#1D3A8A' },
  { key: 'openPO', name: 'Open POs', fill: '#2F5BD3' },
  { key: 'signed', name: 'Signed supplier rates', fill: '#4E77DE' },
  { key: 'quoted', name: 'Quoted supplier rates', fill: '#8FAAEC' },
  { key: 'fallback', name: 'Fallback margin', fill: '#C9D6F5' },
];

/** Each segment's share of the whole, for widths. Negative parts count as zero. */
export function shares<K extends string>(parts: Record<K, number>, keys: readonly K[]): Record<K, number> {
  const total = keys.reduce((s, k) => s + Math.max(0, parts[k] ?? 0), 0);
  return Object.fromEntries(keys.map((k) => [k, total > 0 ? Math.max(0, parts[k] ?? 0) / total : 0])) as Record<K, number>;
}

export const firmnessShares = (f: Firmness) => shares(f, FIRMNESS.map((t) => t.key));

// How firm a figure is. One blue scale, darker = firmer (the prototype's
// visual language). Amber is kept for preview mode, orange for downside/risk.

import type { Firmness, FirmnessKey } from './api';

export const FIRMNESS: { key: FirmnessKey; name: string; fill: string; detail: string }[] = [
  { key: 'actual', name: 'Actual', fill: '#1D3A8A', detail: 'what the client has been invoiced, from finance. It has no band, so it cannot move.' },
  { key: 'approved', name: 'Approved', fill: '#2F5BD3', detail: 'lines the client has approved: a signed-off venue plan, or an approval recorded on the line. A change now is a revision, and this figure stays until the client approves it.' },
  { key: 'submitted', name: 'Submitted', fill: '#5B82E0', detail: 'lines that are with the client: their venue plan is submitted, or the line itself is.' },
  { key: 'estimate', name: 'Estimate', fill: '#8FAAEC', detail: 'lines whose estimate is marked ready: quantities at client rates, or a fixed amount, not yet sent to the client.' },
  { key: 'allowance', name: 'Allowance', fill: '#C9D6F5', detail: 'lines still on their revenue assumption. The widest band, and usually the biggest driver of the downside.' },
];

export const COST_FIRMNESS: { key: 'actual' | 'openPO' | 'signed' | 'quoted' | 'fallback'; name: string; fill: string }[] = [
  { key: 'actual', name: 'Invoiced', fill: '#1D3A8A' },
  { key: 'openPO', name: 'Open POs', fill: '#2F5BD3' },
  { key: 'signed', name: 'Signed supplier rates', fill: '#4E77DE' },
  { key: 'quoted', name: 'Quoted supplier rates', fill: '#8FAAEC' },
  { key: 'fallback', name: 'Estimated', fill: '#C9D6F5' },
];

/** Each segment's share of the whole, for widths. Negative parts count as zero. */
export function shares<K extends string>(parts: Record<K, number>, keys: readonly K[]): Record<K, number> {
  const total = keys.reduce((s, k) => s + Math.max(0, parts[k] ?? 0), 0);
  return Object.fromEntries(keys.map((k) => [k, total > 0 ? Math.max(0, parts[k] ?? 0) / total : 0])) as Record<K, number>;
}

export const firmnessShares = (f: Firmness) => shares(f, FIRMNESS.map((t) => t.key));

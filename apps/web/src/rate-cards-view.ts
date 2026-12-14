// Filters and figures for the rate cards screen.

import type { CatalogItem } from './api';

export type CatalogFilter = 'all' | 'proposed' | 'attention' | 'unpriced';

export interface CatalogQuery {
  q: string;
  discipline: string;
  /** Pricing model, '' for all. */
  pricing?: string;
  filter: CatalogFilter;
  /** When set, only these item codes. */
  only?: string[];
}

export function filterCatalog(items: CatalogItem[], { q, discipline, pricing, filter, only }: CatalogQuery): CatalogItem[] {
  const needle = q.trim().toLowerCase();
  const codes = only ? new Set(only) : null;
  return items.filter(
    (i) =>
      (!codes || codes.has(i.code)) &&
      (!needle || i.code.toLowerCase().includes(needle) || i.description.toLowerCase().includes(needle)) &&
      (!discipline || i.discipline === discipline) &&
      (!pricing || i.pricing === pricing) &&
      (filter === 'all' ||
        (filter === 'proposed' && !!i.proposed) ||
        (filter === 'attention' && !!i.check && i.check !== 'OK') ||
        (filter === 'unpriced' && i.side !== 'Cost' && !i.active)),
  );
}

/** Change from the active rate to the proposed one, as a fraction; null when there is no base. */
export function proposedChange(i: CatalogItem): number | null {
  if (!i.proposed || !i.active || i.active.rate === 0) return null;
  return (i.proposed.rate - i.active.rate) / i.active.rate;
}

export const disciplines = (items: CatalogItem[]) => [...new Set(items.map((i) => i.discipline).filter(Boolean))].sort();

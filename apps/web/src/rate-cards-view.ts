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
  /** Retired items are left out unless asked for. */
  retired?: boolean;
}

export function filterCatalog(items: CatalogItem[], { q, discipline, pricing, filter, only, retired }: CatalogQuery): CatalogItem[] {
  const needle = q.trim().toLowerCase();
  const codes = only ? new Set(only) : null;
  return items.filter(
    (i) =>
      (!codes || codes.has(i.code)) &&
      // An item named by a link from elsewhere is shown even when retired.
      (retired || !!codes || !i.retired) &&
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

/** Items a new record can pick: not retired, plus the one the record already has. */
export const pickable = <T extends { code: string; retired?: boolean }>(items: readonly T[] | undefined, current = ''): T[] => (items ?? []).filter((i) => !i.retired || i.code === current);

/** What removing an item, mix or supplier comes to: delete while nothing uses it, otherwise retire. */
export function removal(r: { retired: boolean; uses?: number; usedBy?: string }): { canDelete: boolean; note: string } {
  const inUse = (r.uses ?? 0) > 0;
  return {
    canDelete: !inUse,
    note: inUse
      ? r.retired
        ? `Retired. Still used by ${r.usedBy}, which keep it. It is not offered for new records.`
        : `Used by ${r.usedBy}, so it cannot be deleted. Retiring takes it out of the pickers and leaves it on the records that have it.`
      : r.retired
        ? 'Retired, and nothing uses it.'
        : '',
  };
}

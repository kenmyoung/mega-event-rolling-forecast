// Section 5.1: item rates. Resolves each catalog item's client rate, supplier
// rate, cost per client unit and confidence ranks, and blends mix profiles.

import type {
  Assumption,
  AssumptionSet,
  CatalogItem,
  ClientAgreement,
  ClientRate,
  MixComponent,
  MixProfile,
  Recipe,
  SupplierBasis,
  SupplierRate,
} from './types.js';

/** 0 = Proposed (or none), 1 = Submitted, 2 = Agreed. */
export type ClientRank = 0 | 1 | 2;
/** 0 = Fallback, 1 = Quoted, 2 = Signed. */
export type SupplierRank = 0 | 1 | 2;

export const CLIENT_TIERS: ClientAgreement[] = ['Proposed', 'Submitted', 'Agreed'];
export const SUPPLIER_TIERS: SupplierBasis[] = ['Fallback', 'Quoted', 'Signed'];

export interface ResolvedItem {
  code: string;
  unit: string;
  minHireDays: number;
  clientRate: number;
  clientAgreement: ClientAgreement | 'None';
  clientRank: ClientRank;
  supplierRate: number;
  supplierShare: number;
  supplierRank: SupplierRank;
  recipeRows: number;
  recipeCost: number;
  costRank: SupplierRank;
  fallbackMargin: number;
  /** Cost per client unit. */
  cost: number;
  costBasis: SupplierBasis | 'Component';
  impliedMargin: number | null;
  check: string;
}

export interface ResolvedMix {
  code: string;
  shareTotal: number;
  clientRate: number;
  cost: number;
  clientRank: ClientRank;
  costRank: SupplierRank;
  check: string;
}

/**
 * Picks the version to use for an id: the first Proposed one in preview mode
 * (where one exists), else the first Active one.
 */
export function pickVersion<T>(
  rows: T[],
  matches: (r: T) => boolean,
  lifecycle: (r: T) => string,
  set: AssumptionSet,
): T | undefined {
  if (set === 'preview') {
    const proposed = rows.find((r) => matches(r) && lifecycle(r) === 'Proposed');
    if (proposed) return proposed;
  }
  return rows.find((r) => matches(r) && lifecycle(r) === 'Active');
}

/** Index of assumptions by id, honouring preview mode. Missing ids resolve to 0. */
export function assumptionResolver(assumptions: Assumption[], set: AssumptionSet) {
  const byId = new Map<string, Assumption[]>();
  for (const a of assumptions) {
    const list = byId.get(a.id) ?? [];
    list.push(a);
    byId.set(a.id, list);
  }
  return (id: string): number => {
    if (!id) return 0;
    const list = byId.get(id);
    if (!list) return 0;
    return pickVersion(list, () => true, (a) => a.status, set)?.value ?? 0;
  };
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
}

export function clientRank(agreement: string): ClientRank {
  return agreement === 'Agreed' ? 2 : agreement === 'Submitted' ? 1 : 0;
}

export interface RateBook {
  items: Map<string, ResolvedItem>;
  mixes: Map<string, ResolvedMix>;
}

export function resolveRates(input: {
  catalog: CatalogItem[];
  clientRates: ClientRate[];
  supplierRates: SupplierRate[];
  recipes: Recipe[];
  mixes: MixProfile[];
  mixComponents: MixComponent[];
  assumptions: Assumption[];
  assumptionSet: AssumptionSet;
}): RateBook {
  const set = input.assumptionSet;
  const assumption = assumptionResolver(input.assumptions, set);
  const clientByItem = groupBy(input.clientRates, (r) => r.itemCode);
  const supplierByItem = groupBy(input.supplierRates, (r) => r.itemCode);
  const recipesByItem = groupBy(input.recipes, (r) => r.clientItem);

  // Pass 1: client and supplier rates (recipes need the components' supplier rates).
  type Partial = Pick<
    ResolvedItem,
    'clientRate' | 'clientAgreement' | 'clientRank' | 'supplierRate' | 'supplierShare' | 'supplierRank'
  >;
  const partial = new Map<string, Partial>();
  for (const item of input.catalog) {
    const cr = pickVersion(clientByItem.get(item.code) ?? [], () => true, (r) => r.lifecycle, set);
    const live = (supplierByItem.get(item.code) ?? []).filter((s) => s.status !== 'Expired');
    const share = live.reduce((s, r) => s + r.share, 0);
    const weighted = live.reduce((s, r) => s + r.rate * r.share, 0);
    const signedShare = live.filter((r) => r.status === 'Signed').reduce((s, r) => s + r.share, 0);
    if (partial.has(item.code)) continue; // first catalog row wins, as in a lookup
    partial.set(item.code, {
      clientRate: cr?.rate ?? 0,
      clientAgreement: cr?.agreement ?? 'None',
      clientRank: clientRank(cr?.agreement ?? ''),
      supplierRate: share === 0 ? 0 : weighted / share,
      supplierShare: share,
      supplierRank: share === 0 ? 0 : signedShare >= share - 0.0001 ? 2 : 1,
    });
  }

  // Pass 2: recipes, fallback and resolved cost.
  const items = new Map<string, ResolvedItem>();
  for (const item of input.catalog) {
    if (items.has(item.code)) continue;
    const p = partial.get(item.code)!;
    const recipe = recipesByItem.get(item.code) ?? [];
    const recipeCost = recipe.reduce((s, r) => s + r.factor * (partial.get(r.component)?.supplierRate ?? 0), 0);
    const componentRanks = recipe.map((r) => partial.get(r.component)?.supplierRank ?? 0);
    const isCost = item.side === 'Cost';
    const costRank: SupplierRank = isCost
      ? p.supplierRank
      : recipe.length > 0
        ? (Math.min(...componentRanks) as SupplierRank)
        : p.supplierRank;
    const fallbackMargin = assumption(item.fallbackMarginId);
    const cost = isCost
      ? p.supplierRate
      : costRank === 0
        ? p.clientRate * (1 - fallbackMargin)
        : recipe.length > 0
          ? recipeCost
          : p.supplierRate;
    let check = 'OK';
    if (p.supplierShare > 0 && Math.abs(p.supplierShare - 1) > 0.001) check = 'Supplier shares ≠ 100%';
    else if (!isCost && p.clientRate === 0) check = 'No active client rate';
    else if (!isCost && costRank === 0 && fallbackMargin === 0) check = 'No supplier rate or fallback margin';
    items.set(item.code, {
      code: item.code,
      unit: item.unit,
      minHireDays: item.minHireDays,
      ...p,
      recipeRows: recipe.length,
      recipeCost: recipe.length ? recipeCost : 0,
      costRank,
      fallbackMargin,
      cost,
      costBasis: isCost ? 'Component' : SUPPLIER_TIERS[costRank]!,
      impliedMargin: isCost || p.clientRate === 0 ? null : 1 - cost / p.clientRate,
      check,
    });
  }

  // Mix profiles: blend component client rates and costs by share; tiers take the weakest.
  const compsByMix = groupBy(input.mixComponents, (c) => c.mixCode);
  const mixes = new Map<string, ResolvedMix>();
  for (const mix of input.mixes) {
    if (mixes.has(mix.code)) continue;
    const comps = compsByMix.get(mix.code) ?? [];
    const shareTotal = comps.reduce((s, c) => s + c.share, 0);
    const lookup = (c: MixComponent) => items.get(c.itemCode);
    mixes.set(mix.code, {
      code: mix.code,
      shareTotal,
      clientRate: comps.reduce((s, c) => s + c.share * (lookup(c)?.clientRate ?? 0), 0),
      cost: comps.reduce((s, c) => s + c.share * (lookup(c)?.cost ?? 0), 0),
      clientRank: (comps.length ? Math.min(...comps.map((c) => lookup(c)?.clientRank ?? 0)) : 0) as ClientRank,
      costRank: (comps.length ? Math.min(...comps.map((c) => lookup(c)?.costRank ?? 0)) : 0) as SupplierRank,
      check: Math.abs(shareTotal - 1) > 0.001 ? 'Shares ≠ 100%' : 'OK',
    });
  }

  return { items, mixes };
}

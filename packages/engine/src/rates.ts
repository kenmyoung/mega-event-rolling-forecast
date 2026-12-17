// Section 5.1: item rates. Resolves each catalog item's client rate, supplier
// rate, cost per client unit and confidence ranks, and blends mix profiles.
//
// A supplier quote says what a supplier charges. Which supplier's quote costs a
// quantity row comes from the supplier assignments, so an item's cost can
// differ by the row's line and venue (docs/CALCULATIONS.md, "Supplier assignment").

import type {
  Assumption,
  AssumptionSet,
  CatalogItem,
  ClientAgreement,
  ClientRate,
  MixComponent,
  MixProfile,
  Recipe,
  SupplierAssignment,
  SupplierBasis,
  SupplierRate,
} from './types.js';
import { dayTypesActive, priceKeys, shiftsOf, type DayRateSettings } from './daytypes.js';
import { headlineDayRate, pricingOf, rentalSide, type PricingModel, type RentalSide } from './rental.js';

/** 0 = Draft (or none), 1 = Submitted, 2 = Agreed. */
export type ClientRank = 0 | 1 | 2;
/** 0 = Estimated, 1 = Quoted, 2 = Signed. */
export type SupplierRank = 0 | 1 | 2;

export const CLIENT_TIERS: ClientAgreement[] = ['Draft', 'Submitted', 'Agreed'];
export const SUPPLIER_TIERS: SupplierBasis[] = ['Estimated', 'Quoted', 'Signed'];

/** No assignment reaches the row and the item has several live quotes: it is costed at the dearest. */
export const SUPPLY_UNASSIGNED = 'Several quotes, no supplier assigned';
/** The assigned supplier (or one of a split) has no live quote for the item. */
export const SUPPLY_NO_QUOTE = 'Assigned supplier has no quote';
/** The shares of the assignment that reaches the row do not total 100%. */
export const SUPPLY_SHARES = 'Assignment shares ≠ 100%';

/** Whose quotes a cost is read from, and how they were picked. */
export interface Supply {
  /**
   * An assignment on the row's line, on its venue or for the whole program;
   * the item's only live quote; its dearest live quote, when it has several
   * and no assignment reaches the row; none; or several of these, for a recipe
   * or a mix whose parts differ.
   */
  via: 'line' | 'venue' | 'program' | 'quote' | 'dearest' | 'none' | 'several';
  /** The suppliers whose quotes are used. */
  suppliers: string[];
  /** '' or one of the SUPPLY_ flags. */
  flag: string;
  /** The item codes behind the flag: the item itself, or the recipe components or mix parts it is about. */
  flagged: string[];
}

export interface ResolvedItem {
  code: string;
  unit: string;
  minHireDays: number;
  pricing: PricingModel;
  /** Rental items: each side's periods and charges. The supplier sides are the quotes picked for the place, with their shares. */
  rental?: { client: RentalSide; suppliers: { side: RentalSide; share: number; status: string }[] };
  clientRate: number;
  clientAgreement: ClientAgreement | 'None';
  clientRank: ClientRank;
  supplierRate: number;
  /** Total share of the quotes the supplier rate is read from: 0 when there is none. */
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
  /** Client price by day type code or 'overnight', where it differs from the base. */
  clientDay: Record<string, number>;
  /** Cost per client unit by day type code or 'overnight', where it differs from the base. */
  costDay: Record<string, number>;
  /** The suppliers behind the cost. */
  supply: Supply;
}

export interface ResolvedMix {
  code: string;
  shareTotal: number;
  clientRate: number;
  cost: number;
  clientRank: ClientRank;
  costRank: SupplierRank;
  check: string;
  /** The suppliers behind its parts' costs. */
  supply: Supply;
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

/** Where a quantity row sits, for picking its suppliers: its line, and that line's venue. */
export interface CostPlace {
  lineId?: string;
  venue?: string;
}

export interface RateBook {
  /** Every item, costed as the whole program's assignments have it (no line or venue). */
  items: Map<string, ResolvedItem>;
  mixes: Map<string, ResolvedMix>;
  /** An item as costed for a row at this place: the assignments on its line and venue apply first. */
  itemAt(code: string, at?: CostPlace): ResolvedItem | undefined;
  /** A mix as costed for a row at this place. */
  mixAt(code: string, at?: CostPlace): ResolvedMix | undefined;
}

type Quote = { q: SupplierRate; share: number };
const NO_SUPPLY: Supply = { via: 'none', suppliers: [], flag: '', flagged: [] };
/** The worse of two supply flags: a missing quote, then no assignment, then shares that do not total 100%. */
const FLAG_ORDER = [SUPPLY_NO_QUOTE, SUPPLY_UNASSIGNED, SUPPLY_SHARES];
const worst = (flags: string[]) => FLAG_ORDER.find((f) => flags.includes(f)) ?? '';

/** One supply for something costed from several items (a recipe's components, a mix's parts). */
export function mergeSupply(parts: Supply[]): Supply {
  if (!parts.length) return NO_SUPPLY;
  const flag = worst(parts.map((p) => p.flag));
  const vias = new Set(parts.map((p) => p.via));
  return {
    via: vias.size === 1 ? parts[0]!.via : 'several',
    suppliers: [...new Set(parts.flatMap((p) => p.suppliers))],
    flag,
    flagged: [...new Set(parts.filter((p) => p.flag === flag).flatMap((p) => p.flagged))],
  };
}

export function resolveRates(input: {
  catalog: CatalogItem[];
  clientRates: ClientRate[];
  supplierRates: SupplierRate[];
  supplierAssignments?: SupplierAssignment[];
  recipes: Recipe[];
  mixes: MixProfile[];
  mixComponents: MixComponent[];
  assumptions: Assumption[];
  assumptionSet: AssumptionSet;
  dayRates?: DayRateSettings;
}): RateBook {
  const set = input.assumptionSet;
  const assumption = assumptionResolver(input.assumptions, set);
  const clientByItem = groupBy(input.clientRates, (r) => r.itemCode);
  const recipesByItem = groupBy(input.recipes, (r) => r.clientItem);
  // First catalog row wins, as in a lookup.
  const catalog = new Map<string, CatalogItem>();
  for (const item of input.catalog) if (!catalog.has(item.code)) catalog.set(item.code, item);
  // A supplier's live quotes for an item. Its first live quote counts.
  const liveByItem = new Map<string, SupplierRate[]>();
  for (const r of input.supplierRates) {
    if (r.status === 'Expired') continue;
    const list = liveByItem.get(r.itemCode);
    if (!list) liveByItem.set(r.itemCode, [r]);
    else if (!list.some((x) => x.supplier === r.supplier)) list.push(r);
  }

  // Day-type prices: the rate's own price for a day type, else its base with the
  // program's uplift for that day type, else the base. Kept only where they differ.
  const keys = priceKeys(input.dayRates);
  const active = dayTypesActive(input.dayRates);
  const shifts = new Map(shiftsOf(input.dayRates).map((x) => [x.code, x]));
  const upliftId = (side: 'client' | 'supplier', key: string) => {
    const t = shifts.get(key) ?? input.dayRates?.dayTypes.find((d) => d.code === key);
    return side === 'client' ? t?.clientUpliftId : t?.supplierUpliftId;
  };
  const dayPrice = (side: 'client' | 'supplier', base: number, own: Record<string, number> | undefined, key: string) => {
    // Day-type keys only count once the program has day types; shifts always can.
    if (!shifts.has(key) && !active) return base;
    const explicit = own?.[key];
    if (explicit !== undefined && Number.isFinite(explicit)) return explicit;
    const id = upliftId(side, key);
    return id ? base * (1 + assumption(id)) : base;
  };
  const differing = (base: number, byKey: Record<string, number>) => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(byKey)) if (Math.abs(v - base) > 1e-9) out[k] = v;
    return out;
  };

  // ---- the client side of each item: the same wherever its rows are.
  type ClientSide = Pick<ResolvedItem, 'clientRate' | 'clientAgreement' | 'clientRank'> & { clientDay: Record<string, number>; rental?: RentalSide };
  const clientSide = new Map<string, ClientSide>();
  for (const item of catalog.values()) {
    const cr = pickVersion(clientByItem.get(item.code) ?? [], () => true, (r) => r.lifecycle, set);
    const agreement = { clientAgreement: cr?.agreement ?? ('None' as const), clientRank: clientRank(cr?.agreement ?? '') };
    if (pricingOf(item) === 'Rental') {
      // Rental: the headline rate is the day price, or the cheapest price per day where the card has none.
      const rental = rentalSide(cr?.rate ?? 0, cr?.rental, item.minHireDays);
      clientSide.set(item.code, { clientDay: {}, rental, clientRate: cr ? headlineDayRate(rental) : 0, ...agreement });
      continue;
    }
    const base = cr?.rate ?? 0;
    const clientDay: Record<string, number> = {};
    for (const k of keys) clientDay[k] = dayPrice('client', base, cr?.dayPrices, k);
    clientSide.set(item.code, { clientDay: differing(base, clientDay), clientRate: base, ...agreement });
  }

  // ---- who supplies an item for a row at a place.
  const assignments = input.supplierAssignments ?? [];
  const byLine = groupBy(assignments.filter((a) => a.lineId), (a) => a.lineId!);
  const byVenue = groupBy(assignments.filter((a) => !a.lineId && a.venue), (a) => a.venue!);
  const programWide = assignments.filter((a) => !a.lineId && !a.venue);
  /** What one unit costs from a quote, to tell which of several is the dearest. */
  const headline = (item: CatalogItem | undefined, q: SupplierRate) =>
    item && pricingOf(item) === 'Rental' ? headlineDayRate(rentalSide(q.rate, q.rental, item.minHireDays)) : q.rate;

  /**
   * The quotes that cost `quoted` for a row of `rowItem` at a place. `quoted`
   * is the row's own item, or one of its recipe components: a component follows
   * the assignment that reaches its row, unless one names the component itself.
   */
  function supplyOf(quoted: string, rowItem: string, at: CostPlace): { quotes: Quote[]; supply: Supply } {
    const live = liveByItem.get(quoted) ?? [];
    const discipline = catalog.get(rowItem)?.discipline;
    const places: [Supply['via'], SupplierAssignment[] | undefined][] = [
      ['line', at.lineId ? byLine.get(at.lineId) : undefined],
      ['venue', at.venue ? byVenue.get(at.venue) : undefined],
      ['program', programWide],
    ];
    for (const [via, list] of places) {
      let best: SupplierAssignment | undefined;
      let bestRank = 0;
      for (const a of list ?? []) {
        const rank = a.itemCode ? (a.itemCode === quoted ? 4 : a.itemCode === rowItem ? 3 : 0) : a.discipline ? (a.discipline === discipline ? 2 : 0) : 1;
        if (rank > bestRank) [best, bestRank] = [a, rank];
      }
      if (!best) continue;
      const named = best.suppliers.filter((s) => s.share > 0);
      const quotes: Quote[] = [];
      for (const s of named) {
        const q = live.find((x) => x.supplier === s.supplier);
        if (q) quotes.push({ q, share: s.share });
      }
      const total = named.reduce((s, x) => s + x.share, 0);
      // A supplier named with no live quote for the item is left out of the blend, and flagged.
      const flag = !named.length || quotes.length < named.length ? SUPPLY_NO_QUOTE : Math.abs(total - 1) > 0.001 ? SUPPLY_SHARES : '';
      return { quotes, supply: { via, suppliers: quotes.map((x) => x.q.supplier), flag, flagged: flag ? [quoted] : [] } };
    }
    if (!live.length) return { quotes: [], supply: NO_SUPPLY };
    if (live.length === 1) return { quotes: [{ q: live[0]!, share: 1 }], supply: { via: 'quote', suppliers: [live[0]!.supplier], flag: '', flagged: [] } };
    // Several live quotes and nothing says who does the work: the dearest, so the forecast errs on the careful side.
    const item = catalog.get(quoted);
    const dearest = live.reduce((best, q) => (headline(item, q) > headline(item, best) ? q : best));
    return { quotes: [{ q: dearest, share: 1 }], supply: { via: 'dearest', suppliers: [dearest.supplier], flag: SUPPLY_UNASSIGNED, flagged: [quoted] } };
  }

  type SupplierSide = Pick<ResolvedItem, 'supplierRate' | 'supplierShare' | 'supplierRank'> & { supplierDay: Record<string, number>; rental?: NonNullable<ResolvedItem['rental']>['suppliers'] };
  const NO_SIDE: SupplierSide = { supplierRate: 0, supplierShare: 0, supplierRank: 0, supplierDay: {} };
  /** The supplier side of an item from the quotes picked for it, blended by their shares. */
  function supplierSide(item: CatalogItem, quotes: Quote[]): SupplierSide {
    const share = quotes.reduce((s, x) => s + x.share, 0);
    const signedShare = quotes.filter((x) => x.q.status === 'Signed').reduce((s, x) => s + x.share, 0);
    const supplierRank: SupplierRank = share === 0 ? 0 : signedShare >= share - 0.0001 ? 2 : 1;
    if (pricingOf(item) === 'Rental') {
      const rental = quotes.map((x) => ({ side: rentalSide(x.q.rate, x.q.rental, item.minHireDays), share: x.share, status: x.q.status }));
      const supplierRate = share === 0 ? 0 : rental.reduce((s, x) => s + headlineDayRate(x.side) * x.share, 0) / share;
      return { supplierRate, supplierShare: share, supplierRank, supplierDay: {}, rental };
    }
    const supplierRate = share === 0 ? 0 : quotes.reduce((s, x) => s + x.q.rate * x.share, 0) / share;
    const supplierDay: Record<string, number> = {};
    for (const k of keys) supplierDay[k] = share === 0 ? 0 : quotes.reduce((s, x) => s + dayPrice('supplier', x.q.rate, x.q.dayPrices, k) * x.share, 0) / share;
    return { supplierRate, supplierShare: share, supplierRank, supplierDay: differing(supplierRate, supplierDay) };
  }

  /** An item's rates and cost for a row at a place. */
  function resolveItem(item: CatalogItem, at: CostPlace): ResolvedItem {
    const c = clientSide.get(item.code)!;
    const own = supplyOf(item.code, item.code, at);
    const p = supplierSide(item, own.quotes);
    const recipe = (recipesByItem.get(item.code) ?? []).map((r) => {
      const component = catalog.get(r.component);
      const picked = component ? supplyOf(r.component, item.code, at) : { quotes: [], supply: NO_SUPPLY };
      return { factor: r.factor, side: component ? supplierSide(component, picked.quotes) : NO_SIDE, supply: picked.supply };
    });
    const recipeCost = recipe.reduce((s, r) => s + r.factor * r.side.supplierRate, 0);
    const isCost = item.side === 'Cost';
    const fromRecipe = !isCost && recipe.length > 0;
    const costRank: SupplierRank = fromRecipe ? (Math.min(...recipe.map((r) => r.side.supplierRank)) as SupplierRank) : p.supplierRank;
    const fallbackMargin = assumption(item.fallbackMarginId);
    const cost = isCost ? p.supplierRate : costRank === 0 ? c.clientRate * (1 - fallbackMargin) : fromRecipe ? recipeCost : p.supplierRate;
    // Cost by day type follows the same basis as the base cost; recipe costs have no day types.
    const costDay: Record<string, number> = {};
    for (const k of keys) {
      const byDay = isCost
        ? (p.supplierDay[k] ?? p.supplierRate)
        : costRank === 0
          ? (c.clientDay[k] ?? c.clientRate) * (1 - fallbackMargin)
          : fromRecipe
            ? recipeCost
            : (p.supplierDay[k] ?? p.supplierRate);
      if (Math.abs(byDay - cost) > 1e-9) costDay[k] = byDay;
    }
    // The suppliers behind the cost: the components' for a recipe, else the item's own.
    const supply = fromRecipe ? mergeSupply(recipe.map((r) => r.supply)) : own.supply;
    let check = 'OK';
    if (supply.flag === SUPPLY_SHARES) check = SUPPLY_SHARES;
    else if (!isCost && c.clientRate === 0) check = 'No active client rate';
    else if (!isCost && costRank === 0 && fallbackMargin === 0) check = 'No supplier rate or estimated cost margin';
    else if (supply.flag) check = supply.flag;
    return {
      code: item.code,
      unit: item.unit,
      minHireDays: item.minHireDays,
      pricing: pricingOf(item),
      ...(c.rental ? { rental: { client: c.rental, suppliers: p.rental ?? [] } } : {}),
      clientRate: c.clientRate,
      clientAgreement: c.clientAgreement,
      clientRank: c.clientRank,
      supplierRate: p.supplierRate,
      supplierShare: p.supplierShare,
      supplierRank: p.supplierRank,
      clientDay: c.clientDay,
      costDay,
      recipeRows: recipe.length,
      recipeCost: recipe.length ? recipeCost : 0,
      costRank,
      fallbackMargin,
      cost,
      costBasis: isCost ? 'Component' : SUPPLIER_TIERS[costRank]!,
      impliedMargin: isCost || c.clientRate === 0 ? null : 1 - cost / c.clientRate,
      check,
      supply,
    };
  }

  // Mix profiles: blend component client rates and costs by share; tiers take the weakest.
  const compsByMix = groupBy(input.mixComponents, (c) => c.mixCode);
  function resolveMix(code: string, lookup: (itemCode: string) => ResolvedItem | undefined): ResolvedMix {
    const comps = compsByMix.get(code) ?? [];
    const shareTotal = comps.reduce((s, c) => s + c.share, 0);
    const parts = comps.map((c) => ({ share: c.share, item: lookup(c.itemCode) }));
    return {
      code,
      shareTotal,
      clientRate: parts.reduce((s, c) => s + c.share * (c.item?.clientRate ?? 0), 0),
      cost: parts.reduce((s, c) => s + c.share * (c.item?.cost ?? 0), 0),
      clientRank: (parts.length ? Math.min(...parts.map((c) => c.item?.clientRank ?? 0)) : 0) as ClientRank,
      costRank: (parts.length ? Math.min(...parts.map((c) => c.item?.costRank ?? 0)) : 0) as SupplierRank,
      check: Math.abs(shareTotal - 1) > 0.001 ? 'Shares ≠ 100%' : 'OK',
      supply: mergeSupply(parts.flatMap((c) => (c.item ? [c.item.supply] : []))),
    };
  }

  const PROGRAM: CostPlace = {};
  const items = new Map<string, ResolvedItem>();
  for (const item of catalog.values()) items.set(item.code, resolveItem(item, PROGRAM));
  const mixes = new Map<string, ResolvedMix>();
  for (const mix of input.mixes) if (!mixes.has(mix.code)) mixes.set(mix.code, resolveMix(mix.code, (c) => items.get(c)));

  // A place only costs differently when an assignment names its line or its venue.
  const placeKey = (at?: CostPlace) => {
    const line = at?.lineId && byLine.has(at.lineId) ? at.lineId : '';
    const venue = at?.venue && byVenue.has(at.venue) ? at.venue : '';
    return line || venue ? JSON.stringify([line, venue]) : '';
  };
  const itemsAt = new Map<string, Map<string, ResolvedItem>>();
  const mixesAt = new Map<string, Map<string, ResolvedMix>>();
  const cached = <T>(store: Map<string, Map<string, T>>, key: string, code: string, make: () => T): T => {
    let byCode = store.get(key);
    if (!byCode) store.set(key, (byCode = new Map()));
    let v = byCode.get(code);
    if (v === undefined) byCode.set(code, (v = make()));
    return v;
  };
  const itemAt = (code: string, at?: CostPlace) => {
    const key = placeKey(at);
    if (!key) return items.get(code);
    const item = catalog.get(code);
    return item ? cached(itemsAt, key, code, () => resolveItem(item, at!)) : undefined;
  };
  const mixAt = (code: string, at?: CostPlace) => {
    const key = placeKey(at);
    if (!key || !mixes.has(code)) return mixes.get(code);
    return cached(mixesAt, key, code, () => resolveMix(code, (c) => itemAt(c, at)));
  };

  return { items, mixes, itemAt, mixAt };
}

// Editing a catalog item in one go: its details, the client rate and every
// supplier quote's prices, and the client status. This works out, from what
// was typed, which saves to make and in what order, and says it in words.
// Pure, so the rules are tested without the screen.

import { PRICING_LABELS } from '@rolling-forecast/domain';
import type { CatalogItem, PricingModel, RentalTerms, SupplierRate } from './api';
import { readDayPrices } from './day-types-view';
import { draftFrom, readRental, type RentalDraft } from './rental-view';

export type ClientStatus = 'Draft' | 'Submitted' | 'Agreed';
export type QuoteStatus = SupplierRate['status'];

export interface DetailsDraft {
  code: string;
  description: string;
  /** The picked value of the Disciplines list, '' for none. */
  disciplineId: string;
  /** The picked value of the Units list. */
  unitId: string;
  side: string;
  pricing: PricingModel;
  minHireDays: string;
  fallbackMarginKey: string;
  /** The item this one is a variant of, '' for none, and the variant's name. */
  parentId: string;
  variant: string;
}

/** Prices as typed, for every pricing model, so switching model keeps what was there. */
export interface PricesDraft {
  /** Base price: the unit price, or the labor price on days with no day price. */
  base: string;
  /** Labor prices by day type code or 'overnight'; blank = uplift or base. */
  days: Record<string, string>;
  /** Rental: day price, periods and charges. */
  rental: RentalDraft;
}

export interface ItemDraft {
  details: DetailsDraft;
  client: PricesDraft;
  status: ClientStatus;
  /** Whether a new or waiting proposal goes into the forecast now. */
  useNow: boolean;
  suppliers: Record<string, PricesDraft & { status: QuoteStatus }>;
}

const str = (v: number | undefined) => (v === undefined ? '' : String(v));

export function pricesFrom(rate: number | undefined, dayPrices: Record<string, number> | undefined, rental: RentalTerms | undefined, dayKeys: readonly string[]): PricesDraft {
  return {
    base: rate === undefined ? '' : String(rate),
    days: Object.fromEntries(dayKeys.map((k) => [k, str(dayPrices?.[k])])),
    rental: draftFrom(rate, rental),
  };
}

export function startDraft(item: CatalogItem, supplierRates: readonly SupplierRate[], dayKeys: readonly string[]): ItemDraft {
  const from = item.proposed ?? item.active;
  return {
    details: {
      code: item.code,
      description: item.description,
      disciplineId: item.disciplineId ?? '',
      unitId: item.unitId ?? '',
      side: item.side,
      pricing: item.pricing,
      minHireDays: String(item.minHireDays ?? 0),
      fallbackMarginKey: item.fallbackMarginKey ?? '',
      parentId: item.parentId ?? '',
      variant: item.variant ?? '',
    },
    client: pricesFrom(from?.rate, from?.dayPrices, from?.rental, dayKeys),
    status: asStatus(from?.agreement),
    useNow: true,
    suppliers: Object.fromEntries(supplierRates.map((r) => [r.id, { ...pricesFrom(r.rate, r.dayPrices, r.rental, dayKeys), status: r.status }])),
  };
}

const asStatus = (a: string | undefined): ClientStatus => (a === 'Submitted' || a === 'Agreed' ? a : 'Draft');

export type ReadPrices = { rate: number; dayPrices?: Record<string, number>; rental?: RentalTerms };

/** Reads typed prices under a pricing model. Blank everywhere = null (no price). */
export function readPrices(model: PricingModel, d: PricesDraft): ReadPrices | null | { error: string } {
  if (model === 'Rental') {
    const r = d.rental;
    if (!r.day.trim() && !r.periods.some((p) => p.price.trim()) && !r.dropOff.trim() && !r.pickUp.trim()) return null;
    const read = readRental(r);
    return 'error' in read ? read : { rate: read.rate, rental: read.rental };
  }
  const t = d.base.replace(/[\s,$]/g, '');
  const dayTyped = model === 'Labor' ? d.days : {};
  const days = readDayPrices(dayTyped);
  if (!t) return Object.values(dayTyped).some((v) => v.trim()) ? { error: 'Enter the base price as well as the day prices' } : null;
  const rate = Number(t);
  if (!Number.isFinite(rate) || rate < 0) return { error: `${d.base.trim()} is not a price` };
  if ('error' in days) return days;
  return model === 'Labor' ? { rate, dayPrices: days.prices } : { rate };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isError = (r: ReadPrices | null | { error: string }): r is { error: string } => !!r && 'error' in r;

export type SaveStep =
  | { kind: 'item'; body: Record<string, unknown> }
  | { kind: 'supplier'; id: string; supplier: string; body: Record<string, unknown> }
  | { kind: 'propose'; body: { itemId: string; rate: number; agreement: ClientStatus; dayPrices?: Record<string, number>; rental?: RentalTerms } }
  | { kind: 'adopt' }
  | { kind: 'agreement'; agreement: 'Submitted' | 'Agreed' };

export interface SavePlan {
  steps: SaveStep[];
  /** What saving does, one line per change, for the person to read before saving. */
  words: string[];
  /** A new proposal is made or one is waiting: the person chooses now or later. */
  asksWhen: boolean;
}

const STATUS_WORD: Record<ClientStatus, string> = { Draft: 'draft', Submitted: 'submitted', Agreed: 'agreed' };

/** What the person may change: the two rights split the form. Left out, a part is allowed. */
export interface SaveRights {
  costs: boolean;
  /** Item details and supplier quotes: the right to maintain the catalog. */
  details?: boolean;
  /** Client prices and client status: the right to work on client rates. */
  clientRates?: boolean;
}

/**
 * The saves for an edited item, in order: details, supplier quotes, then the
 * client rate (propose, adopt, or a status change on the rate in use).
 */
export function planSave(item: CatalogItem, supplierRates: readonly SupplierRate[], start: ItemDraft, draft: ItemDraft, opts: SaveRights): SavePlan | { error: string } {
  const steps: SaveStep[] = [];
  const words: string[] = [];
  const d = draft.details;
  const model = d.pricing;
  const mayDetails = opts.details ?? true;
  const mayRates = opts.clientRates ?? true;

  // Details.
  if (mayDetails && !same(d, start.details)) {
    if (!d.code.trim()) return { error: 'The item needs a code' };
    if (!d.description.trim()) return { error: 'The item needs a description' };
    if (!d.unitId) return { error: 'Pick the item’s unit' };
    const minHire = Number(d.minHireDays || 0);
    if (!Number.isInteger(minHire) || minHire < 0 || minHire > 365) return { error: 'Minimum hire days is a whole number from 0 to 365' };
    const body: Record<string, unknown> = { description: d.description.trim(), disciplineId: d.disciplineId || null, unitId: d.unitId, side: d.side, pricing: d.pricing, minHireDays: minHire };
    if (opts.costs) body.fallbackMarginKey = d.fallbackMarginKey.trim();
    if (d.parentId !== start.details.parentId || d.variant !== start.details.variant) Object.assign(body, { parentId: d.parentId || null, variant: d.parentId ? d.variant.trim() : '' });
    if (d.code.trim() !== item.code) body.code = d.code.trim();
    steps.push({ kind: 'item', body });
    words.push(d.pricing !== item.pricing ? `Save the item details and price it as ${PRICING_LABELS[d.pricing]}` : 'Save the item details');
  }

  // Supplier quotes, changed in place.
  if (opts.costs && mayDetails) {
    for (const r of supplierRates) {
      const now = draft.suppliers[r.id];
      const was = start.suppliers[r.id];
      if (!now || !was) continue;
      const read = readPrices(model, now);
      if (isError(read)) return { error: `${r.supplier}: ${read.error}` };
      const before = readPrices(model, was);
      const pricesChanged = !same(read, isError(before) ? null : before);
      if (!pricesChanged && now.status === was.status) continue;
      if (pricesChanged && !read) return { error: `${r.supplier}: enter a price, or set the quote to Expired` };
      const body: Record<string, unknown> = {};
      if (pricesChanged && read) Object.assign(body, read);
      if (now.status !== was.status) body.status = now.status;
      steps.push({ kind: 'supplier', id: r.id, supplier: r.supplier, body });
      words.push(`Update the ${r.supplier} quote${now.status !== was.status ? ` (${now.status.toLowerCase()})` : ''}`);
    }
  }

  // Client rate.
  let asksWhen = false;
  if (mayRates && d.side !== 'Cost') {
    const read = readPrices(model, draft.client);
    if (isError(read)) return { error: read.error };
    const before = readPrices(model, start.client);
    const pricesChanged = !same(read, isError(before) ? null : before);
    const waiting = item.proposed;
    const from = waiting ?? item.active;
    const statusChanged = draft.status !== asStatus(from?.agreement);
    const status = STATUS_WORD[draft.status];
    if (pricesChanged && !read) {
      if (from) return { error: 'Enter a client price. Remove the item instead if it is no longer priced.' };
    } else if (pricesChanged || (waiting && statusChanged) || (!waiting && statusChanged && draft.status === 'Draft' && item.active)) {
      // A new version of the client rate: a proposal (replacing any waiting one).
      const prices = read ?? { rate: from!.rate };
      steps.push({ kind: 'propose', body: { itemId: item.id, ...prices, agreement: draft.status } });
      asksWhen = true;
      if (draft.useNow) {
        steps.push({ kind: 'adopt' });
        words.push(`Use the new client rate in the forecast now, ${status}`);
      } else {
        words.push(`Save the client rate as a proposal, ${status}. The forecast keeps ${item.active ? `v${item.active.version}` : 'no rate'} until it is adopted`);
      }
    } else if (waiting) {
      asksWhen = true;
      if (draft.useNow) {
        steps.push({ kind: 'adopt' });
        words.push(`Adopt proposal v${waiting.version} into the forecast`);
      }
    } else if (statusChanged && item.active && draft.status !== 'Draft') {
      steps.push({ kind: 'agreement', agreement: draft.status });
      words.push(`Mark the client rate in use ${status}`);
    }
  }
  return { steps, words, asksWhen };
}

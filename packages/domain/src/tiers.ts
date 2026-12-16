// Tiers: how firm a figure is, and the range placed around it.
//
// The quantity tiers range every line's revenue by the line's tier: a
// rate-card line's quantities, a Fixed line's amount, and the revenue
// assumption of a line still at Allowance.
//
// The tier lists are system lists. Their names and order are the same in every
// program and cannot be changed, because stored rows, rates and the forecast
// calculation all refer to them. A program sets only the percentages.
// Each list runs from least firm to most firm.

import { z } from 'zod';

export const QUANTITY_TIERS = ['Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual'] as const;
export const CLIENT_RATE_TIERS = ['Draft', 'Submitted', 'Agreed'] as const;
export const SUPPLIER_RATE_TIERS = ['Estimated', 'Quoted', 'Signed'] as const;
export const COST_COMMITMENT_TIERS = ['Margin assumption', 'PO issued', 'Invoiced'] as const;
/**
 * Tier lists the forecast no longer uses. Revenue commitment tiers ranged
 * lump-sum revenue until every line took the quantity tiers. The percentages a
 * program stored for them are kept in the database and read by nothing.
 */
export const RETIRED_TIER_LISTS = { revenueCommitment: ['Assumption', 'Budget approved', 'Fixed contract'] } as const;

export type QuantityTier = (typeof QUANTITY_TIERS)[number];
export type ClientRateTier = (typeof CLIENT_RATE_TIERS)[number];
export type SupplierRateTier = (typeof SUPPLIER_RATE_TIERS)[number];
export type CostCommitmentTier = (typeof COST_COMMITMENT_TIERS)[number];

export const TIER_LISTS = {
  quantity: QUANTITY_TIERS,
  clientRate: CLIENT_RATE_TIERS,
  supplierRate: SUPPLIER_RATE_TIERS,
  costCommitment: COST_COMMITMENT_TIERS,
} as const;
export type TierList = keyof typeof TIER_LISTS;
export const TIER_LIST_KEYS = Object.keys(TIER_LISTS) as TierList[];

/** Lists that hold cost-side figures, kept from people who do not see costs. */
export const COST_TIER_LISTS: readonly TierList[] = ['supplierRate', 'costCommitment'];

export interface TierBand {
  tier: string;
  /** Downside, as a fraction: -0.1 is 10% below. */
  low: number;
  /** Upside, as a fraction: 0.25 is 25% above. */
  high: number;
}
export type BandLists = Record<TierList, TierBand[]>;

const starter = (rows: readonly (readonly [string, number, number])[]): TierBand[] => rows.map(([tier, low, high]) => ({ tier, low, high }));

/** The percentages every new program starts with. A program may change the percentages, never the names. */
export const STARTER_BANDS: BandLists = {
  quantity: starter([
    ['Allowance', -0.3, 0.25],
    ['Estimate', -0.15, 0.15],
    ['Submitted', -0.1, 0.1],
    ['Approved', -0.05, 0.05],
    ['Actual', 0, 0],
  ]),
  clientRate: starter([
    ['Draft', -0.1, 0],
    ['Submitted', -0.05, 0],
    ['Agreed', 0, 0],
  ]),
  supplierRate: starter([
    ['Estimated', -0.1, 0.25],
    ['Quoted', -0.05, 0.1],
    ['Signed', 0, 0.02],
  ]),
  costCommitment: starter([
    ['Margin assumption', -0.15, 0.3],
    ['PO issued', -0.02, 0.05],
    ['Invoiced', 0, 0],
  ]),
};

/** The quantity tiers a venue plan moves rows to. Fixed: submitting lifts rows to Submitted, client sign-off to Approved. */
export const PLAN_TIERS = { submitted: 'Submitted', signedOff: 'Approved' } as const satisfies Record<string, QuantityTier>;

const tierBand = z
  .object({ tier: z.string(), low: z.number().min(-1).max(5), high: z.number().min(-1).max(5) })
  .refine((b) => b.low <= b.high, 'The low percentage cannot be above the high percentage');

/** One list's percentages: every tier of the list, by its fixed name, in the fixed order. */
const fixedList = (list: TierList) =>
  z.array(tierBand).refine((rows) => rows.length === TIER_LISTS[list].length && rows.every((r, i) => r.tier === TIER_LISTS[list][i]), {
    message: `Tier names and order are fixed: ${TIER_LISTS[list].join(', ')}`,
  });

/** A change to tier percentages. Only the lists sent are changed; names and order must be the fixed ones. */
export const bandsUpdateSchema = z
  .object({
    quantity: fixedList('quantity'),
    clientRate: fixedList('clientRate'),
    supplierRate: fixedList('supplierRate'),
    costCommitment: fixedList('costCommitment'),
  })
  .partial();
export type BandsUpdate = z.infer<typeof bandsUpdateSchema>;

/** Orders stored band rows into the fixed lists; a tier with no stored row takes its starter percentages. */
export function bandLists(rows: readonly { list: string; tier: string; low: number; high: number }[]): BandLists {
  const out = {} as BandLists;
  for (const list of TIER_LIST_KEYS) {
    out[list] = TIER_LISTS[list].map((tier, i) => {
      const row = rows.find((r) => r.list === list && r.tier === tier);
      return row ? { tier, low: row.low, high: row.high } : { ...STARTER_BANDS[list][i]! };
    });
  }
  return out;
}

/** Converts the band lists to the engine's lookup shape. The engine's lump-sum bands are the cost commitment tiers. */
export function bandsToEngine(b: BandLists) {
  const toRecord = (l: readonly TierBand[]) => Object.fromEntries(l.map((x) => [x.tier, { low: x.low, high: x.high }]));
  return {
    quantity: toRecord(b.quantity),
    clientRate: toRecord(b.clientRate),
    supplierRate: toRecord(b.supplierRate),
    lumpSum: toRecord(b.costCommitment),
  };
}

export const isQuantityTier = (value: string): value is QuantityTier => (QUANTITY_TIERS as readonly string[]).includes(value);

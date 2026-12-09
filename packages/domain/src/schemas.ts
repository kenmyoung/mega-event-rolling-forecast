// Input schemas shared by the API and, later, the web app.

import { z } from 'zod';
import { ROLES } from './roles.js';

const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const tierBand = z.object({
  tier: z.string().trim().min(1).max(60),
  low: z.number().min(-1).max(5),
  high: z.number().min(-1).max(5),
});

/** Tiers in display order, weakest first. Tier names must be unique within a list. */
const tierList = z
  .array(tierBand)
  .max(20)
  .refine((l) => new Set(l.map((b) => b.tier)).size === l.length, 'Tier names must be unique');

/** Confidence bands per tier (PRG-04), stored as ordered lists so tier order is kept. */
export const bandsSchema = z.object({
  quantity: tierList,
  clientRate: tierList,
  supplierRate: tierList,
  lumpSum: tierList,
});
export type BandLists = z.infer<typeof bandsSchema>;

/** Converts ordered band lists to the engine's lookup shape. */
export function bandsToEngine(b: BandLists) {
  const toRecord = (l: BandLists['quantity']) => Object.fromEntries(l.map((x) => [x.tier, { low: x.low, high: x.high }]));
  return {
    quantity: toRecord(b.quantity),
    clientRate: toRecord(b.clientRate),
    supplierRate: toRecord(b.supplierRate),
    lumpSum: toRecord(b.lumpSum),
  };
}

export const programCreateSchema = z.object({
  code: z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(200),
  client: z.string().trim().max(200).default(''),
  currency: z.string().length(3).toUpperCase(),
  asOfDate: isoDate,
  phasingStart: month,
  phasingMonths: z.number().int().min(1).max(120),
  contingencyBudget: z.number().min(0),
  managementReservePct: z.number().min(0).max(1),
  executivesSeeCosts: z.boolean().default(false),
  bands: bandsSchema,
});
export type ProgramCreate = z.infer<typeof programCreateSchema>;

/** Updates carry the version the client last read (optimistic locking, NFR-06). */
export const programUpdateSchema = programCreateSchema.omit({ code: true }).partial().extend({ version: z.number().int() });

export const phaseDatesSchema = z
  .object({
    exclusiveUseStart: isoDate,
    installStart: isoDate,
    competitionStart: isoDate,
    transitionStart: isoDate,
    derigStart: isoDate,
    derigEnd: isoDate,
  })
  .partial();

export const venueCreateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(200),
  cluster: z.string().trim().max(100).default(''),
  clusterManagerId: z.string().uuid().nullable().default(null),
  installationManagerId: z.string().uuid().nullable().default(null),
  phaseDates: phaseDatesSchema.default({}),
  isShared: z.boolean().default(false),
});
export const venueUpdateSchema = venueCreateSchema.partial().extend({ version: z.number().int() });

export const REFERENCE_LISTS = ['workstream', 'category', 'subcategory', 'unit', 'labor_phase'] as const;
export const referenceCreateSchema = z.object({
  list: z.enum(REFERENCE_LISTS),
  value: z.string().trim().min(1).max(100),
  sortOrder: z.number().int().default(0),
});

/** Soft delete always needs a reason (NFR-04). */
export const deleteSchema = z.object({ reason: z.string().trim().min(3).max(500), version: z.number().int() });

export const memberSchema = z.object({ userId: z.string().uuid(), role: z.enum(ROLES) });

// ---- Catalog and rate cards (RCT-01 to RCT-08) ----

const code = z.string().trim().min(1).max(64);
const money = z.number().finite().min(0);
const share = z.number().min(0).max(1);
const note = z.string().trim().max(1000).default('');

export const ITEM_SIDES = ['Sell', 'Cost', 'Both'] as const;
export const CLIENT_AGREEMENTS = ['Proposed', 'Submitted', 'Agreed'] as const;
export const SUPPLIER_RATE_STATUSES = ['Quoted', 'Signed', 'Expired'] as const;

export const catalogItemCreateSchema = z.object({
  code,
  discipline: z.string().trim().max(100).default(''),
  description: z.string().trim().max(500).default(''),
  unit: z.string().trim().min(1).max(40),
  side: z.enum(ITEM_SIDES).default('Sell'),
  minHireDays: z.number().int().min(0).max(365).default(0),
  /** Key of the assumption holding this item's fallback margin. */
  fallbackMarginKey: z.string().trim().max(64).default(''),
  variant: z.string().trim().max(100).default(''),
  parentCode: z.string().trim().max(64).default(''),
});
export const catalogItemUpdateSchema = catalogItemCreateSchema.omit({ code: true }).partial().extend({ version: z.number().int() });

/** Propose new client rates. An item with an open proposal has it replaced. */
export const clientRateProposalSchema = z.object({
  note,
  items: z.array(z.object({ itemId: z.string().uuid(), rate: money })).min(1).max(5000),
});

/** Adopt proposals: Proposed becomes Active and the old Active is superseded. Omit itemIds for every open proposal. */
export const clientRateAdoptSchema = z.object({ note, itemIds: z.array(z.string().uuid()).min(1).max(5000).optional() });

/**
 * Move Active client rates to Submitted or Agreed as one versioned change (RCT-08).
 * Omit itemIds to apply to the whole card.
 */
export const clientRateAgreementSchema = z.object({
  note,
  agreement: z.enum(['Submitted', 'Agreed']),
  itemIds: z.array(z.string().uuid()).min(1).max(5000).optional(),
});

export const supplierCreateSchema = z.object({ name: z.string().trim().min(1).max(200) });

export const supplierRateCreateSchema = z.object({
  supplierId: z.string().uuid(),
  itemId: z.string().uuid(),
  status: z.enum(SUPPLIER_RATE_STATUSES),
  rate: money,
  share: share.default(1),
  reference: z.string().trim().max(200).default(''),
});
export const supplierRateUpdateSchema = supplierRateCreateSchema.omit({ supplierId: true, itemId: true }).partial().extend({ version: z.number().int() });

export const recipeCreateSchema = z.object({
  clientItemId: z.string().uuid(),
  componentItemId: z.string().uuid(),
  /** Component quantity per client unit, including waste. */
  factor: z.number().positive().max(10000),
});

export const mixCreateSchema = z.object({
  code,
  description: z.string().trim().max(500).default(''),
  unit: z.string().trim().max(40).default(''),
  components: z
    .array(z.object({ itemId: z.string().uuid(), share }))
    .min(1)
    .max(50)
    .refine((c) => Math.abs(c.reduce((s, x) => s + x.share, 0) - 1) <= 0.001, 'Shares must total 100%'),
});

/** A new assumption (first version is Active). Versioning and preview arrive with milestone 3. */
export const assumptionCreateSchema = z.object({
  key: code,
  value: z.number().finite(),
  driverType: z.string().trim().max(100).default(''),
  description: z.string().trim().max(500).default(''),
  unit: z.string().trim().max(40).default(''),
  confidence: z.string().trim().max(40).default(''),
  owner: z.string().trim().max(100).default(''),
});

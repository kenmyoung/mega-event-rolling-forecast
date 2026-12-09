// Input schemas shared by the API and, later, the web app.

import { z } from 'zod';
import { ROLES } from './roles.js';

const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const band = z.object({ low: z.number().min(-1).max(5), high: z.number().min(-1).max(5) });

export const bandsSchema = z.object({
  quantity: z.record(band),
  clientRate: z.record(band),
  supplierRate: z.record(band),
  lumpSum: z.record(band),
});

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

// Input schemas shared by the API and, later, the web app.

import { z } from 'zod';
import { RIGHTS, VENUE_ACCESS } from './roles.js';
import { VENUE_PASTE_MAX } from './venues.js';
import { LINE_PASTE_MAX } from './line-limits.js';
import { PO_DESCRIPTION_MAX, RISK_PASTE_MAX, RISK_TITLE_MAX } from './orders-risks.js';
import { CLIENT_RATE_TIERS, QUANTITY_TIERS, SUPPLIER_RATE_TIERS } from './tiers.js';

const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
/** A date that exists on the calendar (2030-02-31 does not). */
const calendarDate = isoDate.refine((d) => new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, 'That date is not on the calendar');
/**
 * Where the program's deal stands with the client, earliest first. While a
 * program is still being pursued nothing has been awarded, so every revenue
 * figure reads as an assumption however firm its rates look.
 */
export const PROGRAM_STAGES = ['Pursuit', 'Awarded', 'Contracted'] as const;
export type ProgramStage = (typeof PROGRAM_STAGES)[number];

export const programCreateSchema = z.object({
  code: z.string().trim().min(2).max(32).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(200),
  client: z.string().trim().max(200).default(''),
  stage: z.enum(PROGRAM_STAGES).default('Pursuit'),
  currency: z.string().length(3).toUpperCase(),
  asOfDate: isoDate,
  phasingStart: month,
  phasingMonths: z.number().int().min(1).max(120),
  contingencyBudget: z.number().min(0).default(0),
  managementReservePct: z.number().min(0).max(1).default(0),
  drawdownApprovalThreshold: z.number().min(0).default(0),
});
export type ProgramCreate = z.infer<typeof programCreateSchema>;

/** Updates carry the version the client last read (optimistic locking, NFR-06). */
export const programUpdateSchema = programCreateSchema.partial().extend({ version: z.number().int() });

/** Program setup creates a venue and names its owner; the owner keeps the rest on the Venue plan page. */
export const venueCreateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(200),
  ownerId: z.string().uuid().nullable().default(null),
  /** The venue's kind: true for the program-wide venue. A program has one at most. */
  isShared: z.boolean().default(false),
});
export const venueUpdateSchema = venueCreateSchema.partial().extend({ version: z.number().int() });

/** Several venues added at once. A cluster is named as it is in the Clusters list, or left out. */
export const venuePasteSchema = z.object({
  venues: z
    .array(z.object({ code: z.string().trim().min(1).max(32), name: z.string().trim().min(1).max(200), cluster: z.string().trim().max(100).default('') }))
    .min(1)
    .max(VENUE_PASTE_MAX),
});

/** Retire or restore a venue. */
export const venueRetireSchema = z.object({ retired: z.boolean(), version: z.number().int() });

const text = (max: number) => z.string().trim().max(max).default('');

/** Venue details kept on the Venue plan page by the venue's owner. */
export const venueDetailsSchema = z.object({
  addressLine1: text(200),
  addressLine2: text(200),
  city: text(100),
  region: text(100),
  postalCode: text(20),
  country: text(100),
  contactName: text(200),
  contactPhone: text(40),
  contactEmail: z.union([z.literal(''), z.string().trim().email('Enter an email address like name@example.com').max(200)]).default(''),
  installManagerId: z.string().uuid().nullable().default(null),
  /** One of the program's clusters, or none. */
  clusterId: z.string().uuid().nullable().default(null),
  version: z.number().int(),
});
export type VenueDetails = z.infer<typeof venueDetailsSchema>;

export const venueWindowSchema = z
  .object({
    id: z.string().uuid().optional(),
    /** The window's own name. */
    label: z.string().trim().min(1, 'Give the window a name').max(60),
    /** One of the program's phases, or null for a window that is information only. */
    phaseId: z.string().uuid().nullable().default(null),
    start: calendarDate,
    end: calendarDate,
  })
  .refine((w) => w.end >= w.start, { message: 'End is before start', path: ['end'] });

export const venueWindowsSchema = z.object({
  windows: z
    .array(venueWindowSchema)
    .max(200)
    .superRefine((list, ctx) => {
      const seen = new Map<string, number>();
      list.forEach((w, i) => {
        const key = w.label.trim().toLowerCase();
        if (seen.has(key)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Another window is already called ${w.label}`, path: [i, 'label'] });
        else seen.set(key, i);
      });
    }),
  version: z.number().int(),
});

/** Soft delete always needs a reason (NFR-04). */
export const deleteSchema = z.object({ reason: z.string().trim().min(3).max(500), version: z.number().int() });

export const memberSchema = z.object({ userId: z.string().uuid(), roleId: z.string().uuid() });

/** A role: a name the program chooses, the rights it holds and which venues those rights reach. */
export const roleCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  venueAccess: z.enum(VENUE_ACCESS).default('all'),
  rights: z
    .array(z.enum(RIGHTS))
    .max(RIGHTS.length)
    .default([])
    .transform((r) => [...new Set(r)]),
});
export const roleUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  venueAccess: z.enum(VENUE_ACCESS).optional(),
  rights: z
    .array(z.enum(RIGHTS))
    .max(RIGHTS.length)
    .transform((r) => [...new Set(r)])
    .optional(),
});

/** A person who can be added to programs. With Microsoft sign-in they are matched by email on first sign-in. */
export const userCreateSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  displayName: z.string().trim().min(1).max(200),
});

/** Parts of an existing program's setup a new program can start from. */
export const PROGRAM_COPY_PARTS = ['roles', 'bands', 'lists', 'assumptions', 'dayTypes'] as const;
export const programCopySchema = z.object({
  programId: z.string().uuid(),
  parts: z.array(z.enum(PROGRAM_COPY_PARTS)).min(1),
});

// ---- Catalog and rate cards (RCT-01 to RCT-08) ----

const code = z.string().trim().min(1).max(64);
const money = z.number().finite().min(0);
const share = z.number().min(0).max(1);
const note = z.string().trim().max(1000).default('');

// ---- Day types, holidays, shifts and labor day prices ----

/** A weekday belongs to one day type at most and one day type covers holidays, so there can be this many. */
export const DAY_TYPE_MAX = 8;
export const SHIFT_MAX = 12;
/** The shifts a new program starts with. The first is the standard shift, which prices at the day's own price. */
export const STARTER_SHIFTS = ['Day', 'Overnight'] as const;

const upliftKey = z.string().trim().max(64).optional();
const recordId = z.string().uuid().optional();
const dayName = z.string().trim().min(1).max(60);

/**
 * A program's labor day types, holiday list and shifts as they are edited:
 * one whole set, saved together. A day type or shift with an id is an
 * existing one; one without is new; one left out is removed.
 * The uplift fields hold the key of a Labor uplift assumption.
 */
export const dayRatesSchema = z.object({
  dayTypes: z
    .array(
      z.object({
        id: recordId,
        name: dayName,
        weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
        holidays: z.boolean().default(false),
        clientUpliftId: upliftKey,
        supplierUpliftId: upliftKey,
        retired: z.boolean().default(false),
      }),
    )
    .max(60)
    .default([]),
  holidays: z.array(z.object({ date: isoDate, name: z.string().trim().max(100).default('') })).max(500).default([]),
  shifts: z
    .array(z.object({ id: recordId, name: dayName, clientUpliftId: upliftKey, supplierUpliftId: upliftKey, retired: z.boolean().default(false) }))
    .max(60)
    .default([]),
});
export type DayRatesInput = z.infer<typeof dayRatesSchema>;
export const dayRatesUpdateSchema = z.object({ dayRates: dayRatesSchema, version: z.number().int() });

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const sameName = (v: string) => v.trim().toLowerCase();

interface DayTypeLike {
  name: string;
  weekdays: readonly number[];
  holidays: boolean;
  retired?: boolean;
}

/**
 * The first thing wrong with a set of day types, holidays and shifts, or null.
 * A day of the week belongs to one day type at most and one day type at most
 * covers holidays, so no order is needed: a holiday always wins over its weekday.
 * Retired day types cover nothing and are left out of those checks.
 */
export function dayRatesProblem(s: { dayTypes: readonly DayTypeLike[]; holidays: readonly { date: string }[]; shifts?: readonly { name: string; retired?: boolean }[] }): string | null {
  const names = new Set<string>();
  for (const t of s.dayTypes) {
    if (!t.name.trim()) return 'Every day type needs a name';
    if (names.has(sameName(t.name))) return `Two day types are named ${t.name.trim()}`;
    names.add(sameName(t.name));
  }
  const live = s.dayTypes.filter((t) => !t.retired);
  if (live.length > DAY_TYPE_MAX) return `A program can have up to ${DAY_TYPE_MAX} day types`;
  const taken = new Map<number, string>();
  let holidays = '';
  for (const t of live) {
    if (!t.weekdays.length && !t.holidays) return `${t.name} covers no days`;
    for (const d of t.weekdays) {
      if (taken.has(d) && taken.get(d) !== t.name) return `${WEEKDAY_NAMES[d]} is covered by both ${taken.get(d)} and ${t.name}`;
      taken.set(d, t.name);
    }
    if (t.holidays) {
      if (holidays) return `Holidays are covered by both ${holidays} and ${t.name}`;
      holidays = t.name;
    }
  }
  if (new Set(s.holidays.map((h) => h.date)).size !== s.holidays.length) return 'A holiday date is listed twice';
  const shiftNames = new Set<string>();
  for (const x of s.shifts ?? []) {
    if (!x.name.trim()) return 'Every shift needs a name';
    if (shiftNames.has(sameName(x.name))) return `Two shifts are named ${x.name.trim()}`;
    shiftNames.add(sameName(x.name));
  }
  if ((s.shifts ?? []).filter((x) => !x.retired).length > SHIFT_MAX) return `A program can have up to ${SHIFT_MAX} shifts`;
  return null;
}

/** Day types in the order the calculation reads them: the one that covers holidays first, so a holiday wins over its weekday. */
export function holidaysFirst<T extends { holidays: boolean }>(dayTypes: readonly T[]): T[] {
  return [...dayTypes.filter((t) => t.holidays), ...dayTypes.filter((t) => !t.holidays)];
}

/** Prices by the id of a day type or of a shift. */
export const dayPricesSchema = z.record(z.string().uuid(), money).refine((r) => Object.keys(r).length <= DAY_TYPE_MAX + SHIFT_MAX, 'Too many day prices');

/** Which side of the rate card an item is on: a system list. Cost reads "Cost only". */
export const ITEM_SIDES = ['Sell', 'Cost', 'Both'] as const;
export type ItemSide = (typeof ITEM_SIDES)[number];
export const SIDE_LABELS: Record<ItemSide, string> = { Sell: 'Sell', Cost: 'Cost only', Both: 'Both' };

/** How an item is priced: Labor (day-type prices), Rental (hire periods and charges) or Unit, shown as "Per unit" (one price per unit). A system list. */
export const PRICING_MODELS = ['Labor', 'Rental', 'Unit'] as const;
export type PricingModel = (typeof PRICING_MODELS)[number];
export const PRICING_LABELS: Record<PricingModel, string> = { Labor: 'Labor', Rental: 'Rental', Unit: 'Per unit' };

/** The states of a client rate version: a system list. One Active and one Proposed per item at most. */
export const RATE_LIFECYCLES = ['Active', 'Proposed', 'Superseded'] as const;

/**
 * The rental part of a client rate or supplier quote. The rate's own price is
 * the one-day price; periods are the longer ones the card offers (as many as
 * it has). Drop-off and pick-up are charged once per unit hired.
 */
export const rentalTermsSchema = z.object({
  periods: z
    .array(z.object({ name: z.string().trim().min(1).max(40), days: z.number().int().min(1).max(366), price: money }))
    .max(12)
    .default([])
    .refine((p) => new Set(p.map((x) => x.days)).size === p.length, 'Each period needs its own length'),
  dropOff: money.optional(),
  pickUp: money.optional(),
  /** Shortest hire this side charges for. Left out = the item's minimum hire. */
  minHireDays: z.number().int().min(0).max(365).optional(),
});
export type RentalTermsInput = z.infer<typeof rentalTermsSchema>;
/** How firm a client rate is: the client rate tiers. */
export const CLIENT_AGREEMENTS = CLIENT_RATE_TIERS;
/** The states of a supplier quote: a system list. Quoted and Signed are live; Expired is kept for the record and prices nothing. */
export const SUPPLIER_RATE_STATUSES = ['Quoted', 'Signed', 'Expired'] as const;

const link = z.string().uuid();
const itemFields = {
  code,
  description: z.string().trim().min(1, 'Give the item a description').max(500),
  /** A value of the program's Units list. */
  unitId: link,
  /** A value of the program's Disciplines list, or none. */
  disciplineId: link.nullable().default(null),
  side: z.enum(ITEM_SIDES).default('Sell'),
  pricing: z.enum(PRICING_MODELS).default('Unit'),
  minHireDays: z.number().int().min(0).max(365).default(0),
  /** Key of the Margin assumption holding this item's estimated cost margin. Stored as a link to the assumption. */
  fallbackMarginKey: z.string().trim().max(64).default(''),
  variant: z.string().trim().max(100).default(''),
  /** The item this one is a variant of, or none. */
  parentId: link.nullable().default(null),
};
export const catalogItemCreateSchema = z.object(itemFields);
/** A changed code is carried to every live quantity row and team position that names the item. */
export const catalogItemUpdateSchema = z.object(itemFields).partial().extend({ version: z.number().int() });
/** Retire or restore an item, a mix or a supplier. */
export const retireSchema = z.object({ retired: z.boolean(), version: z.number().int() });

/** Propose new client rates. An item with an open proposal has it replaced. */
export const clientRateProposalSchema = z.object({
  note,
  /** dayPrices left out keeps the item's current day prices. */
  /** rental left out keeps the item's current hire periods and charges. */
  /** agreement: the client status the proposal carries when adopted (default Draft = not submitted). */
  items: z
    .array(z.object({ itemId: z.string().uuid(), rate: money, dayPrices: dayPricesSchema.optional(), rental: rentalTermsSchema.optional(), agreement: z.enum(CLIENT_AGREEMENTS).optional() }))
    .min(1)
    .max(5000),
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

const supplierFields = {
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).default(''),
  address: z.string().trim().max(500).default(''),
};
export const supplierCreateSchema = z.object(supplierFields);
export const supplierUpdateSchema = z.object(supplierFields).partial().extend({ version: z.number().int() });

export const supplierRateCreateSchema = z.object({
  supplierId: z.string().uuid(),
  itemId: z.string().uuid(),
  status: z.enum(SUPPLIER_RATE_STATUSES),
  rate: money,
  reference: z.string().trim().max(200).default(''),
  dayPrices: dayPricesSchema.default({}),
  rental: rentalTermsSchema.default({}),
  /** The supplier's live quote for this item, if it has one, becomes Expired. Without this a second live quote is refused. */
  replace: z.boolean().default(false),
});
export const supplierRateUpdateSchema = supplierRateCreateSchema.omit({ supplierId: true, itemId: true, replace: true }).partial().extend({ version: z.number().int() });

/** The share of an assignment's work a supplier gets, as a fraction: 1 is all of it. */
export const ASSIGNMENT_SHARE_TOLERANCE = 0.001;
const assignmentSuppliers = z.array(z.object({ supplierId: z.string().uuid(), share: z.number().min(0).max(1) })).max(20);
const optionalLink = z.string().uuid().nullable().default(null);
/**
 * A supplier assignment says who does the work. Where it applies: one line,
 * one venue, or (neither) the whole program. What it covers: one catalog item,
 * every item of one discipline, or (neither) everything.
 */
export const supplierAssignmentCreateSchema = z.object({ venueId: optionalLink, lineId: optionalLink, itemId: optionalLink, disciplineId: optionalLink, suppliers: assignmentSuppliers });
/** Where an assignment applies and what it covers do not change: remove it and add another. */
export const supplierAssignmentUpdateSchema = z.object({ suppliers: assignmentSuppliers, version: z.number().int() });

/** What is wrong with the suppliers of an assignment, in words for the person, or null when they are fine. */
export function assignmentSuppliersProblem(list: readonly { supplierId: string; share: number }[]): string | null {
  if (!list.length) return 'Pick at least one supplier.';
  if (new Set(list.map((s) => s.supplierId)).size !== list.length) return 'A supplier can be named once in an assignment.';
  if (list.some((s) => !(s.share > 0))) return 'Each supplier needs a share above 0%.';
  const total = list.reduce((t, s) => t + s.share, 0);
  if (Math.abs(total - 1) > ASSIGNMENT_SHARE_TOLERANCE) return `The shares add up to ${Math.round(total * 1000) / 10}%. They must add up to 100%.`;
  return null;
}

export const recipeCreateSchema = z.object({
  clientItemId: z.string().uuid(),
  componentItemId: z.string().uuid(),
  /** Component quantity per client unit, including waste. */
  factor: z.number().positive().max(10000),
});

const mixComponents = z
  .array(z.object({ itemId: z.string().uuid(), share }))
  .min(1)
  .max(50)
  .refine((c) => new Set(c.map((x) => x.itemId)).size === c.length, 'An item can be in a mix once')
  .refine((c) => Math.abs(c.reduce((s, x) => s + x.share, 0) - 1) <= 0.001, 'Shares must total 100%');
const mixFields = {
  code,
  description: z.string().trim().max(500).default(''),
  /** A value of the program's Units list, or none. */
  unitId: link.nullable().default(null),
  components: mixComponents,
};
export const mixCreateSchema = z.object(mixFields);
export const mixUpdateSchema = z.object(mixFields).partial().extend({ version: z.number().int() });

// ---- Rate-card import (RCT-04, INT-01) ----

/** A regular expression, checked for validity. */
const pattern = z.string().max(200).refine((p) => { try { new RegExp(p); return true; } catch { return false; } }, 'Not a valid pattern');

/** A spreadsheet column letter, e.g. "A" or "AB". */
const column = z.string().trim().toUpperCase().regex(/^[A-Z]{1,3}$/, 'Use a column letter, e.g. "F"');

/** A price column that loads onto the main item (a day-type price, rental period or charge) rather than as a variant. */
const onMain = (x: { dayTypes?: string[]; period?: unknown; charge?: unknown }) => !!x.dayTypes?.length || !!x.period || !!x.charge;

export const rateCardSheetMappingSchema = z
  .object({
    sheet: z.string().min(1).max(100),
    /** File the sheet is in, when the import has several files. Defaults to the first file with this sheet. */
    file: z.string().max(255).optional(),
    /** Shown in the load log, e.g. the card's name. Defaults to the sheet name. */
    label: z.string().trim().max(100).default(''),
    /** 1-based row holding the column headings; data starts below it. */
    headerRow: z.number().int().min(1).max(1000),
    kind: z.enum(['client', 'supplier']).default('client'),
    /** Supplier name, for supplier cards. */
    supplier: z.string().trim().max(200).default(''),
    supplierStatus: z.enum(['Quoted', 'Signed']).default('Quoted'),
    columns: z.object({
      code: column,
      /** One or more columns, joined with " – " to form the description. */
      description: z.union([column.transform((c) => [c]), z.array(column).max(6)]).default([]),
      unit: column.optional(),
      discipline: column.optional(),
      /** Quantity band column (e.g. "1 to 999"), used to describe volume tiers in the load log. */
      tier: column.optional(),
    }),
    /** Only cells matching this pattern count as item codes; other text in the code column is a heading. */
    codePattern: pattern.optional(),
    /** Codes matching this pattern are skipped and noted in the load log (e.g. surcharges handled elsewhere). */
    exclude: pattern.optional(),
    /** Treat a price of 0 as "not offered" rather than a free item. */
    zeroMeansNotOffered: z.boolean().default(true),
    /** Values used where a column is not mapped or a cell is empty. Only used for new items. */
    defaults: z
      .object({
        discipline: z.string().trim().max(100).default(''),
        unit: z.string().trim().max(40).default(''),
        side: z.enum(ITEM_SIDES).default('Sell'),
        fallbackMarginKey: z.string().trim().max(64).default(''),
        /** Pricing model for new items. Left out = Rental where the sheet maps rental periods or charges, Labor where it maps day types, else Unit. */
        pricing: z.enum(PRICING_MODELS).optional(),
      })
      .default({}),
    /** Overrides for new items whose code matches a pattern, applied in order (later rules win). */
    rules: z
      .array(
        z.object({
          match: pattern,
          discipline: z.string().trim().max(100).optional(),
          unit: z.string().trim().max(40).optional(),
          side: z.enum(ITEM_SIDES).optional(),
          fallbackMarginKey: z.string().trim().max(64).optional(),
          pricing: z.enum(PRICING_MODELS).optional(),
        }),
      )
      .max(50)
      .default([]),
    /**
     * One or more price columns. Each extra column becomes a linked variant item
     * whose code is the row's code plus the suffix (e.g. "-RENT").
     */
    rates: z
      .array(
        z.object({
          column,
          suffix: z.string().trim().max(20).default(''),
          variant: z.string().trim().max(100).default(''),
          /** Unit for this price column when it differs from the row's unit. */
          unit: z.string().trim().max(40).optional(),
          /** Where this column has no price, use this one instead; that column's own variant is then not loaded for the row. */
          orColumn: column.optional(),
          /** Skip this price where it equals the row's main (unsuffixed) price, e.g. a Sunday rate equal to the weekday rate. */
          onlyIfDifferent: z.boolean().default(false),
          /** New items from this column use this fallback margin instead of the sheet default. */
          fallbackMarginKey: z.string().trim().max(64).optional(),
          /**
           * Load this column as the main item's price for these day types (codes from
           * Program setup) or 'overnight', instead of as a variant item.
           */
          dayTypes: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
          /** Load this column as a rental period on the main item (name as the card has it, length in days). */
          period: z.object({ name: z.string().trim().min(1).max(40), days: z.number().int().min(1).max(366) }).optional(),
          /** Load this column as the main item's drop-off or pick-up charge, per unit. */
          charge: z.enum(['dropOff', 'pickUp']).optional(),
        }),
      )
      .min(1)
      .max(20)
      .refine((r) => {
        const variants = r.filter((x) => !onMain(x));
        return new Set(variants.map((x) => x.suffix)).size === variants.length;
      }, 'Each price column needs its own code suffix')
      .refine((r) => r.every((x) => !onMain(x) || x.suffix === ''), 'A day-type, rental period or charge column loads onto the main item, so it takes no code suffix')
      .refine((r) => r.every((x) => [x.dayTypes?.length ? 1 : 0, x.period ? 1 : 0, x.charge ? 1 : 0].reduce((a, b) => a + b, 0) <= 1), 'A price column is a day type, a rental period or a charge, not more than one')
      .refine((r) => {
        const lengths = r.filter((x) => x.period).map((x) => x.period!.days);
        return new Set(lengths).size === lengths.length;
      }, 'Each rental period column needs its own length'),
  })
  .refine((s) => s.kind === 'client' || s.supplier.length > 0, { message: 'Supplier cards need a supplier name', path: ['supplier'] });

export const rateCardMappingSchema = z.object({
  /** Agreement status for rates loaded from this file. */
  agreement: z.enum(CLIENT_AGREEMENTS).default('Submitted'),
  /**
   * A code repeated within one sheet with different values: load the repeat
   * under a suffixed code ("-B", "-C"…) or keep only the first.
   */
  onDuplicate: z.enum(['suffix', 'first']).default('suffix'),
  /** Round loaded prices to this many decimal places. Leave out to load prices exactly as in the file. */
  roundTo: z.number().int().min(0).max(6).optional(),
  /** Sheets in priority order: where two client sheets price the same code differently, the earlier one wins. */
  sheets: z.array(rateCardSheetMappingSchema).min(1).max(20),
  note: z.string().trim().max(1000).default(''),
  /**
   * Units and disciplines the program's lists lack, settled in the preview with a
   * value from the list: the file's value (capitals ignored) → the list value.
   */
  listPicks: z
    .object({
      unit: z.record(z.string().max(100), z.string().trim().min(1).max(100)).default({}),
      discipline: z.record(z.string().max(100), z.string().trim().min(1).max(100)).default({}),
    })
    .default({}),
});
export type RateCardMapping = z.infer<typeof rateCardMappingSchema>;

export const importCommitSchema = z.object({ version: z.number().int() });

// ---- Forecast lines and quantities (FCL-01 to FCL-05) ----

/** Expense lines hold cost only, from cost rows, with no revenue. */
export const COMMERCIAL_MODELS = ['Rate card', 'Fixed', 'Expense'] as const;

const listPick = z.string().uuid();
const lineFields = {
  /** What the line is, in a few words. Shown beside its code. */
  description: z.string().trim().max(120).default(''),
  /** Optional for an Expense line: blank = the program's shared (program-wide) venue, created if missing. */
  venueId: z.string().uuid().nullable().default(null),
  /** Values of the Workstreams, Revenue categories and Expense categories lists. */
  workstreamId: listPick,
  /** Needed on a Rate card or Fixed line; an Expense line has none. */
  revenueCategoryId: listPick.nullable().default(null),
  /** Needed on an Expense line; optional on the others. */
  expenseCategoryId: listPick.nullable().default(null),
  startMonth: month.nullable().default(null),
  endMonth: month.nullable().default(null),
  model: z.enum(COMMERCIAL_MODELS).default('Rate card'),
  revenueAssumptionKey: z.string().trim().max(64).default(''),
  marginAssumptionKey: z.string().trim().max(64).default(''),
  /** A Fixed line's amount: what is submitted to the client and approved. Only a Fixed line has one. */
  amount: z.number().finite().min(0).max(1e12).nullable().default(null),
  note: z.string().trim().max(1000).default(''),
};
type LineShape = {
  model: (typeof COMMERCIAL_MODELS)[number]; venueId: string | null; revenueCategoryId: string | null; expenseCategoryId: string | null; revenueAssumptionKey: string;
  startMonth: string | null; endMonth: string | null; amount?: number | null;
};
/** What a line's commercial model asks of its other fields, as the first problem found. */
export function lineProblem(l: LineShape): { message: string; path: string } | null {
  if (l.startMonth && l.endMonth && l.startMonth > l.endMonth) return { message: 'End month is before start month', path: 'endMonth' };
  if (l.model !== 'Fixed' && l.amount != null) return { message: 'Only a Fixed line has an amount', path: 'amount' };
  if (l.model === 'Expense') {
    if (l.revenueCategoryId) return { message: 'An Expense line has no revenue category', path: 'revenueCategoryId' };
    if (!l.expenseCategoryId) return { message: 'Pick an expense category', path: 'expenseCategoryId' };
    if (l.revenueAssumptionKey) return { message: 'An Expense line has no revenue, so it takes no revenue assumption', path: 'revenueAssumptionKey' };
    return null;
  }
  if (l.venueId === null) return { message: 'Pick a venue', path: 'venueId' };
  if (!l.revenueCategoryId) return { message: 'Pick a revenue category', path: 'revenueCategoryId' };
  return null;
}
const checkLine = (l: LineShape, ctx: z.RefinementCtx) => {
  const p = lineProblem(l);
  if (p) ctx.addIssue({ code: z.ZodIssueCode.custom, message: p.message, path: [p.path] });
};

/** A new line. Its code is given by the app. Its owner is the person adding it unless another team member, or nobody (null), is named. */
export const lineCreateSchema = z.object({ ...lineFields, ownerId: z.string().uuid().nullable().optional() }).superRefine(checkLine);
/** Line edits. The code never changes. The commercial model's rules are checked against the line as it will be. */
export const lineUpdateSchema = z
  .object({ ...lineFields, venueId: z.string().uuid(), workstreamId: listPick, ownerId: z.string().uuid().nullable() })
  .partial()
  .extend({ version: z.number().int() });

/** Several lines added at once, as the paste on the Forecast lines page sends them: names as the lists spell them, the venue by its code. */
export const linePasteSchema = z.object({
  lines: z
    .array(
      z.object({
        description: z.string().trim().max(120).default(''),
        venue: z.string().trim().max(32).default(''),
        workstream: z.string().trim().min(1).max(100),
        model: z.enum(COMMERCIAL_MODELS).default('Rate card'),
        revenueCategory: z.string().trim().max(100).default(''),
        expenseCategory: z.string().trim().max(100).default(''),
        startMonth: month.nullable().default(null),
        endMonth: month.nullable().default(null),
      }),
    )
    .min(1)
    .max(LINE_PASTE_MAX),
});

const qty = z.number().finite().min(0).max(1e9);

/**
 * A new quantity row: a catalog item or a mix, and the figures its shape takes.
 * A row has no tier of its own: it is at its line's tier.
 * The item's pricing model gives the shape: a Labor item takes crew and days,
 * a Rental item units and days, and an item priced per unit, or a mix, a quantity.
 */
export const quantityRowSchema = z
  .object({
    itemId: z.string().uuid().optional(),
    mixId: z.string().uuid().optional(),
    quantity: qty.optional(),
    crew: qty.optional(),
    units: qty.optional(),
    days: qty.optional(),
    /** Labor with no window: a value of the Phases list. A row on a window shows its window's phase. */
    phaseId: z.string().uuid().nullable().default(null),
    /** Labor: the window at the line's venue the row is placed on. Left out, the row's days are not set. */
    windowId: z.string().uuid().nullable().default(null),
    billable: z.boolean().default(true),
    /** Labor: one of the program's shifts. Left out, the row is on the standard shift. */
    shiftId: z.string().uuid().optional(),
    note: z.string().trim().max(500).default(''),
  })
  .refine((r) => !!r.itemId !== !!r.mixId, { message: 'Pick a catalog item or a mix', path: ['itemId'] });
export type QuantityRowInput = z.infer<typeof quantityRowSchema>;

/** Row edits: any of the row's fields, with the version last read. An old row's uplift can only be cleared. */
export const quantityRowUpdateSchema = z
  .object({
    itemId: z.string().uuid(), mixId: z.string().uuid(), quantity: qty, crew: qty, days: qty, units: qty,
    phaseId: z.string().uuid().nullable(), windowId: z.string().uuid().nullable(), billable: z.boolean(), uplift: z.literal(0), shiftId: z.string().uuid(), note: z.string().trim().max(500),
  })
  .partial()
  .extend({ version: z.number().int() })
  .refine((r) => !(r.itemId && r.mixId), { message: 'Pick a catalog item or a mix', path: ['itemId'] });

// ---- Commitments, purchase orders and invoices (CMT-01 to CMT-04) ----

/**
 * What the client has committed to is the line's tier, so the only client
 * record is an invoice, which is an actual. It has no type to choose.
 */
export const PO_STATUSES = ['Open', 'Closed', 'Cancelled'] as const;
const amount = z.number().finite().min(-1e12).max(1e12);

/** A client invoice. Its reference is the finance system's number. */
const commitmentFields = z.object({
  reference: code,
  /** A line that earns revenue (Rate card or Fixed), or a workstream's team: exactly one. */
  lineId: z.string().uuid().nullable().optional(),
  teamId: z.string().uuid().nullable().optional(),
  /** No longer chosen: accepted only as what it always is, so an older caller keeps working. */
  type: z.literal('Invoice').optional(),
  amount,
  date: isoDate.nullable().default(null),
  note: z.string().trim().max(1000).default(''),
});
export const commitmentCreateSchema = commitmentFields.refine((c) => !c.lineId !== !c.teamId, { message: 'Pick a forecast line or a workstream team', path: ['lineId'] });
export const commitmentUpdateSchema = commitmentFields.omit({ reference: true }).partial().extend({ version: z.number().int() });

/** A purchase order. Its number is the finance system's; it can be corrected. */
export const purchaseOrderCreateSchema = z.object({
  poNumber: code,
  /** One of the program's suppliers that is not retired. */
  supplierId: z.string().uuid(),
  /** What the order buys, in a few words. */
  description: z.string().trim().max(PO_DESCRIPTION_MAX).default(''),
  lineId: z.string().uuid(),
  status: z.enum(PO_STATUSES).default('Open'),
  amount,
  /** Revenue covered: the part of the line's revenue this order's cost pays for. An Expense line has none. */
  sellValueCovered: amount.default(0),
  issuedOn: isoDate.nullable().default(null),
  note: z.string().trim().max(1000).default(''),
});
export const purchaseOrderUpdateSchema = purchaseOrderCreateSchema.partial().extend({ version: z.number().int() });

export const invoiceCreateSchema = z.object({
  invoiceNumber: code,
  amount,
  invoicedOn: isoDate.nullable().default(null),
  note: z.string().trim().max(1000).default(''),
});

/**
 * Mapping for a tabular import of purchase orders, supplier invoices, client
 * commitments, expense-line cost rows or people's one-time team costs.
 */
export const RECORD_IMPORT_KINDS = ['purchase_orders', 'supplier_invoices', 'client_commitments', 'expense_rows', 'one_time_costs'] as const;
/** Every kind of import, a system list the database checks. */
export const IMPORT_KINDS = ['rate_card', ...RECORD_IMPORT_KINDS] as const;
/** Where an import is: a system list the database checks. */
export const IMPORT_STATUSES = ['uploaded', 'previewed', 'committed', 'discarded'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
/** How a snapshot was taken: on demand, or by the month-end run. A system list the database checks. */
export const SNAPSHOT_KINDS = ['manual', 'month_end'] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];
export const recordImportMappingSchema = z.object({
  kind: z.enum(RECORD_IMPORT_KINDS),
  sheet: z.string().min(1).max(100),
  file: z.string().max(255).optional(),
  headerRow: z.number().int().min(1).max(1000),
  /** Field name → column letter. Required fields depend on the kind. */
  columns: z.record(z.string(), column),
  /** Values for fields with no column, e.g. { status: "Open" }. */
  defaults: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  note: z.string().trim().max(1000).default(''),
});
export type RecordImportMapping = z.infer<typeof recordImportMappingSchema>;

// ---- Risk and contingency (RSK-01 to RSK-04) ----

export const RISK_STATUSES = ['Open', 'Occurred', 'Closed'] as const;
export const DRAWDOWN_STATUSES = ['Pending', 'Approved', 'Rejected'] as const;
const impact = z.number().finite().min(0).max(1e12);

const riskFields = z.object({
  title: z.string().trim().min(1).max(RISK_TITLE_MAX),
  status: z.enum(RISK_STATUSES).default('Open'),
  probability: z.number().min(0).max(1),
  min: impact,
  mostLikely: impact,
  max: impact,
  lineId: z.string().uuid().nullable().default(null),
  trigger: z.string().trim().max(1000).default(''),
  response: z.string().trim().max(1000).default(''),
});
const ordered = (r: { min?: number; mostLikely?: number; max?: number }) =>
  r.min === undefined || r.mostLikely === undefined || r.max === undefined || (r.min <= r.mostLikely && r.mostLikely <= r.max);
const orderMsg = { message: 'Impacts must run minimum ≤ most likely ≤ maximum', path: ['mostLikely'] };

/** A person on the program's team, or null for nobody. */
const riskOwner = z.string().uuid().nullable();
/** A new risk gets its code from the app. Left out, its owner is whoever adds it. */
export const riskCreateSchema = riskFields.extend({ ownerId: riskOwner.optional() }).refine(ordered, orderMsg);
export const riskUpdateSchema = riskFields.partial().extend({ ownerId: riskOwner.optional(), version: z.number().int() });

/** Several risks added at once, as the paste on the risk register sends them: the line by its code and the owner by name. */
export const riskPasteSchema = z.object({
  risks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(RISK_TITLE_MAX),
        probability: z.number().min(0).max(1),
        min: impact,
        mostLikely: impact,
        max: impact,
        lineCode: z.string().trim().max(64).default(''),
        owner: z.string().trim().max(200).default(''),
      }),
    )
    .min(1)
    .max(RISK_PASTE_MAX),
});
export { ordered as impactsOrdered };

export const drawdownCreateSchema = z.object({
  riskId: z.string().uuid(),
  lineId: z.string().uuid(),
  amount: z.number().finite().positive().max(1e12),
  date: isoDate,
  note: z.string().trim().max(1000).default(''),
});
export const drawdownDecisionSchema = z.object({ version: z.number().int(), note: z.string().trim().max(1000).default('') });

// ------------------------------------------------------------------ team plan

export const EMPLOYMENT_TYPES = ['Employee', 'Contractor'] as const;

const dateWindow = z.object({ from: isoDate, to: isoDate }).refine((w) => w.from <= w.to, 'A window must end on or after its start');

/** Headcount per week, keyed by the week's first day. Zero weeks are dropped. */
export const teamWeeksSchema = z
  .record(isoDate, z.number().min(0).max(10_000))
  .refine((w) => Object.keys(w).length <= 1000, 'At most 1000 weeks')
  .transform((w) => Object.fromEntries(Object.entries(w).filter(([, n]) => n > 0)));

const teamPositionFields = {
  /** A value of the Workstreams list. The position's code is given by the app. */
  workstreamId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  employment: z.enum(EMPLOYMENT_TYPES).default('Employee'),
  /** The charge-out role: a catalog item priced as Labor, or none. */
  roleItemId: z.string().uuid().nullable().default(null),
  annualSalary: money.default(0),
  dayCost: money.default(0),
  benefitsAssumptionKey: z.string().trim().max(64).default(''),
  bonusAssumptionKey: z.string().trim().max(64).default(''),
  bonusMonth: month.nullable().default(null),
  chargedShare: share.default(1),
  unchargedWindows: z.array(dateWindow).max(50).default([]),
  weeks: teamWeeksSchema.default({}),
  openSeatsFrom: isoDate.nullable().default(null),
  note,
};
export const teamPositionCreateSchema = z.object(teamPositionFields);
/**
 * Several positions in one step (a staffing sheet). Each names its workstream
 * by the list value's id or by its name; a name the list lacks is added when
 * the loader may maintain lists.
 */
export const teamPositionBulkSchema = z.object({
  positions: z
    .array(
      z
        .object({ ...teamPositionFields, workstreamId: z.string().uuid().optional(), workstream: z.string().trim().min(1).max(120).optional() })
        .refine((p) => p.workstreamId || p.workstream, { message: 'Pick a workstream', path: ['workstreamId'] }),
    )
    .min(1)
    .max(500),
});
export const teamPositionUpdateSchema = z.object(teamPositionFields).partial().extend({ version: z.number().int() });
/** Moves a team through its steps; the version is the team's. */
export const teamStepSchema = z.object({ version: z.number().int() });

export const teamSettingsSchema = z.object({
  daysPerWeek: z.number().min(1).max(7),
  workingDaysPerYear: z.number().min(1).max(366),
  /** Weeks a seat stays empty after a departure, or after it fell due unfilled. */
  timeToFillWeeks: z.number().min(0).max(104).optional(),
  version: z.number().int(),
});

export const teamActualSchema = z.object({
  positionId: z.string().uuid(),
  /** A person's payroll actual. Absent = the whole position's month. */
  personId: z.string().uuid().nullable().default(null),
  month,
  days: z.number().min(0).default(0),
  cost: money,
  source: z.string().trim().max(200).default(''),
});

export const TEAM_PERSON_STATUSES = ['Offer', 'Confirmed'] as const;
export const TEAM_END_REASONS = ['Resigned', 'Terminated', 'Moved', 'End of role'] as const;

const teamPersonFields = {
  positionId: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  status: z.enum(TEAM_PERSON_STATUSES).default('Confirmed'),
  startDate: isoDate,
  endDate: isoDate.nullable().default(null),
  annualSalary: money.default(0),
  dayCost: money.default(0),
  benefits: z.number().min(0).max(5).nullable().default(null),
  endReason: z.union([z.enum(TEAM_END_REASONS), z.literal('')]).default(''),
  keepBonus: z.boolean().nullable().default(null),
  replacesId: z.string().uuid().nullable().default(null),
  /** Share of full time, 0–1. */
  fte: z.number().gt(0).max(1).default(1),
  /** Moved in from another position: one-time costs don't apply. */
  movedIn: z.boolean().default(false),
  note,
};
const datesInOrder = (p: { startDate?: string; endDate?: string | null }) => !p.startDate || !p.endDate || p.endDate >= p.startDate;
const reasonNeedsEnd = (p: { endReason?: string; endDate?: string | null }) => !p.endReason || p.endDate !== null;

/** A person filling a seat on a position. */
export const teamPersonCreateSchema = z
  .object(teamPersonFields)
  .refine(datesInOrder, 'The end date must be on or after the start date')
  .refine(reasonNeedsEnd, 'Give a last day with an end reason');
export const teamPersonUpdateSchema = z
  .object(teamPersonFields)
  .partial()
  .extend({ version: z.number().int() })
  .refine(datesInOrder, 'The end date must be on or after the start date');
/**
 * Moves a person to another position: their record on this one ends the day
 * before `startDate` (end reason Moved) and a new record starts on the other,
 * linked to it, with no one-time costs.
 */
export const teamMoveSchema = z.object({ positionId: z.string().uuid(), startDate: isoDate, version: z.number().int() });

/** Several people in one step, each on a position named by its code. */
export const teamPeopleBulkSchema = z.object({
  people: z
    .array(
      z
        .object({
          positionCode: z.string().trim().min(1).max(64),
          name: z.string().trim().min(1).max(200),
          status: z.enum(TEAM_PERSON_STATUSES).default('Confirmed'),
          startDate: isoDate,
          endDate: isoDate.nullable().default(null),
          fte: z.number().gt(0).max(1).default(1),
          annualSalary: money.nullable().default(null),
          dayCost: money.nullable().default(null),
        })
        .refine(datesInOrder, 'The end date must be on or after the start date'),
    )
    .min(1)
    .max(500),
});

/** Records that a person left: their last day and why. */
export const teamDepartureSchema = z.object({ endDate: isoDate, endReason: z.enum(TEAM_END_REASONS), keepBonus: z.boolean().nullable().default(null), version: z.number().int() });

export const TEAM_ONE_TIME_BASES = ['Salary %', 'Per person'] as const;
export const TEAM_ONE_TIME_SCOPES = ['Employees', 'Contractors', 'All', 'Positions'] as const;

/** A one-time cost per new person in a seat, such as onboarding or IT equipment. */
export const teamOneTimeRuleCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    basis: z.enum(TEAM_ONE_TIME_BASES),
    assumptionKey: z.string().trim().min(1).max(64),
    offsetMonths: z.number().int().min(-24).max(24).default(0),
    spreadMonths: z.number().int().min(1).max(36).default(1),
    appliesTo: z.enum(TEAM_ONE_TIME_SCOPES).default('All'),
    positionIds: z.array(z.string().uuid()).max(500).default([]),
    everyNewPerson: z.boolean().default(true),
    note,
  })
  .refine((r) => r.appliesTo !== 'Positions' || r.positionIds.length > 0, { message: 'Pick at least one position', path: ['positionIds'] });
export const teamOneTimeRuleUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    basis: z.enum(TEAM_ONE_TIME_BASES),
    assumptionKey: z.string().trim().min(1).max(64),
    offsetMonths: z.number().int().min(-24).max(24),
    spreadMonths: z.number().int().min(1).max(36),
    appliesTo: z.enum(TEAM_ONE_TIME_SCOPES),
    positionIds: z.array(z.string().uuid()).max(500),
    everyNewPerson: z.boolean(),
    note,
  })
  .partial()
  .extend({ version: z.number().int() });

/** A person's own amount for a one-time cost. Both null = back to the rule's forecast. */
export const teamOneTimeEntrySchema = z.object({
  amount: money.nullable().default(null),
  actual: money.nullable().default(null),
  actualMonth: month.nullable().default(null),
  note: z.string().trim().max(1000).default(''),
});

/** How firm an expense row's cost is: the supplier rate tiers. */
export const EXPENSE_BASES = SUPPLIER_RATE_TIERS;

const expenseRowFields = {
  description: z.string().trim().min(1).max(200),
  quantity: z.number().finite().min(0),
  /** A value of the Units list, or none. */
  unitId: z.string().uuid().nullable().default(null),
  /** Typed unit cost; ignored when an assumption is set. */
  unitCost: money.default(0),
  unitCostAssumptionKey: z.string().trim().max(64).default(''),
  basis: z.enum(EXPENSE_BASES).default('Estimated'),
  /** 'YYYY-MM' the cost falls in; null = spread over the line's months. */
  month: month.nullable().default(null),
  note: z.string().trim().max(1000).default(''),
};
/** A cost row on an Expense line. */
export const expenseRowSchema = z.object(expenseRowFields);
export const expenseRowUpdateSchema = z
  .object(expenseRowFields)
  .partial()
  .extend({ version: z.number().int() });

/** A quantity row's days on a venue plan: ISO date → people or units that day. */
export const rowDaysSchema = z.object({
  daily: z.record(isoDate, z.number().min(0).max(100_000)).refine((d) => Object.keys(d).length <= 1000, 'At most 1,000 days'),
  version: z.number().int(),
});

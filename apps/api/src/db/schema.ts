// Database schema. Every program-owned row carries program_id (NFR-12),
// who/when columns, a version for optimistic locking (NFR-06) and soft-delete
// columns with a reason (NFR-04). Every write is recorded in audit_events (NFR-03).

import { sql } from 'drizzle-orm';
import { ASSUMPTION_PURPOSES, ASSUMPTION_STATUSES, CLIENT_RATE_TIERS, COMMERCIAL_MODELS, DRAWDOWN_STATUSES, EMPLOYMENT_TYPES, PO_STATUSES, TEAM_END_REASONS, TEAM_ONE_TIME_BASES, TEAM_ONE_TIME_SCOPES, TEAM_PERSON_STATUSES, RISK_STATUSES, ITEM_SIDES, PRICING_MODELS, PLAN_STATUSES, PROGRAM_STAGES, PURPOSE_VALUE_TYPE, LINE_TIERS, QUANTITY_TIERS, RATE_LIFECYCLES, REFERENCE_LISTS, RETIRED_TIER_LISTS, REVISION_STATES, RIGHTS, SUPPLIER_RATE_STATUSES, SUPPLIER_RATE_TIERS, TIER_LISTS, VALUE_TYPES, VENUE_ACCESS } from '@rolling-forecast/domain';
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** A quoted SQL list of fixed values, for check constraints on fields that hold a system list value. */
const oneOf = (values: readonly string[]) => sql.raw(values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', '));

const audited = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => users.id),
  version: integer('version').notNull().default(1),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by').references(() => users.id),
  deleteReason: text('delete_reason'),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  isSystemAdmin: boolean('is_system_admin').notNull().default(false),
  /** Subject id from the identity provider, set on first SSO sign-in. */
  externalId: text('external_id').unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const programs = pgTable(
  'programs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    client: text('client').notNull().default(''),
    /** Pursuit, Awarded or Contracted: a system list. */
    stage: text('stage').notNull().default('Pursuit'),
    currency: text('currency').notNull(),
    asOfDate: date('as_of_date').notNull(),
    /** First day of the first phasing month. */
    phasingStart: date('phasing_start').notNull(),
    phasingMonths: integer('phasing_months').notNull(),
    contingencyBudget: numeric('contingency_budget', { precision: 18, scale: 2 }).notNull().default('0'),
    managementReservePct: numeric('management_reserve_pct', { precision: 9, scale: 6 }).notNull().default('0'),
    /** Contingency drawdowns above this amount need approval by someone other than the requester (RSK-04). */
    drawdownApprovalThreshold: numeric('drawdown_approval_threshold', { precision: 18, scale: 2 }).notNull().default('0'),
    /** Team plan: working days in a headcount-week, and in a year (turns annual pay into a day cost). */
    teamDaysPerWeek: numeric('team_days_per_week', { precision: 6, scale: 3 }).notNull().default('5'),
    teamWorkingDaysPerYear: numeric('team_working_days_per_year', { precision: 6, scale: 2 }).notNull().default('260'),
    /** Team plan: weeks a seat stays empty after a departure, or after it fell due unfilled. */
    teamTimeToFillWeeks: numeric('team_time_to_fill_weeks', { precision: 6, scale: 2 }).notNull().default('4'),
    ...audited(),
  },
  (t) => [uniqueIndex('programs_code_live').on(t.code).where(sql`${t.deletedAt} is null`), check('programs_stage_listed', sql`${t.stage} in (${oneOf(PROGRAM_STAGES)})`)],
);

/**
 * Tier percentages (PRG-04). The tier lists are system lists: the names and
 * their order are fixed by the application, and a program holds one row per
 * tier with the range placed around figures at that tier.
 */
export const tierBands = pgTable(
  'tier_bands',
  {
    programId: uuid('program_id').notNull().references(() => programs.id),
    list: text('list').notNull(),
    tier: text('tier').notNull(),
    low: numeric('low', { precision: 9, scale: 6 }).notNull(),
    high: numeric('high', { precision: 9, scale: 6 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.programId, t.list, t.tier] }),
    check('tier_bands_low_not_above_high', sql`${t.low} <= ${t.high}`),
    check(
      'tier_bands_tier_listed',
      sql.join(
        // A retired list's stored percentages stay valid: they are kept and read by nothing.
        Object.entries({ ...TIER_LISTS, ...RETIRED_TIER_LISTS }).map(([list, tiers]) => sql`(${t.list} = ${sql.raw(`'${list}'`)} and ${t.tier} in (${oneOf(tiers)}))`),
        sql` or `,
      ),
    ),
  ],
);

/** A program's roles. Program data: named and changed by the program, never referred to by name in the application. */
export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    name: text('name').notNull(),
    /** Which venues the role's forecast rights reach: all, or only venues the person is assigned to. */
    venueAccess: text('venue_access').notNull().default('all'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...audited(),
  },
  (t) => [
    uniqueIndex('roles_name_live').on(t.programId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    // Lets a membership point at (program, role) together, so a member can only hold a role of their own program.
    unique('roles_program_id_id').on(t.programId, t.id),
    check('roles_venue_access_listed', sql`${t.venueAccess} in (${oneOf(VENUE_ACCESS)})`),
  ],
);

/** The rights a role holds. Rights are a system list. */
export const roleRights = pgTable(
  'role_rights',
  {
    roleId: uuid('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
    rightKey: text('right_key').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.rightKey] }), check('role_rights_right_listed', sql`${t.rightKey} in (${oneOf(RIGHTS)})`)],
);

export const programMembers = pgTable(
  'program_members',
  {
    programId: uuid('program_id').notNull().references(() => programs.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    roleId: uuid('role_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.programId, t.userId, t.roleId] }),
    foreignKey({ name: 'program_members_role_fk', columns: [t.programId, t.roleId], foreignColumns: [roles.programId, roles.id] }),
  ],
);

export const venues = pgTable(
  'venues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    /** One of the program's clusters, or none. */
    clusterId: uuid('cluster_id').references(() => referenceItems.id),
    /** Named in Program setup. Can keep this venue's details and windows on its Venue plan page. */
    ownerId: uuid('owner_id').references(() => users.id),
    installManagerId: uuid('install_manager_id').references(() => users.id),
    addressLine1: text('address_line1').notNull().default(''),
    addressLine2: text('address_line2').notNull().default(''),
    city: text('city').notNull().default(''),
    region: text('region').notNull().default(''),
    postalCode: text('postal_code').notNull().default(''),
    country: text('country').notNull().default(''),
    /** A person at the venue, not a program member. */
    contactName: text('contact_name').notNull().default(''),
    contactPhone: text('contact_phone').notNull().default(''),
    contactEmail: text('contact_email').notNull().default(''),
    /** When the venue's windows (venue_windows) last changed. */
    windowsUpdatedAt: timestamp('windows_updated_at', { withTimezone: true }),
    /** The venue's kind: true for the program-wide venue, which holds lines that belong to no one venue. A program has one at most. */
    isShared: boolean('is_shared').notNull().default(false),
    /** A retired venue keeps its lines, plan and history and is not offered for new lines. */
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    /** Venue plan workflow: draft, submitted (to the client) or signed_off. */
    planStatus: text('plan_status').notNull().default('draft'),
    /** Bumped when a signed-off plan is reopened for changes. */
    planVersion: integer('plan_version').notNull().default(1),
    planStatusAt: timestamp('plan_status_at', { withTimezone: true }),
    planStatusBy: uuid('plan_status_by').references(() => users.id),
    ...audited(),
  },
  (t) => [
    // Codes and names are each unique within a program, ignoring capitals and spaces at the ends.
    uniqueIndex('venues_code_live').on(t.programId, sql`lower(btrim(${t.code}))`).where(sql`${t.deletedAt} is null`),
    uniqueIndex('venues_name_live').on(t.programId, sql`lower(btrim(${t.name}))`).where(sql`${t.deletedAt} is null`),
    uniqueIndex('venues_one_program_wide').on(t.programId).where(sql`${t.isShared} and ${t.deletedAt} is null`),
    index('venues_program').on(t.programId),
    check('venues_plan_status_listed', sql`${t.planStatus} in (${oneOf(PLAN_STATUSES)})`),
  ],
);

/**
 * A venue's windows: named date ranges in the order the team set. A window
 * with a phase is one labor rows can be placed on; one without is information
 * only. A venue can have several windows of the same phase.
 */
export const venueWindows = pgTable(
  'venue_windows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    venueId: uuid('venue_id').notNull().references(() => venues.id),
    /** The window's own name. */
    label: text('label').notNull(),
    /** One of the program's phases, or none for a window that is information only. */
    phaseId: uuid('phase_id').references(() => referenceItems.id),
    /** First and last day, inclusive. */
    start: date('starts_on').notNull(),
    end: date('ends_on').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...audited(),
  },
  (t) => [
    uniqueIndex('venue_windows_label_live').on(t.venueId, sql`lower(btrim(${t.label}))`).where(sql`${t.deletedAt} is null`),
    index('venue_windows_venue').on(t.venueId),
    index('venue_windows_program').on(t.programId),
    check('venue_windows_dates', sql`${t.end} >= ${t.start}`),
  ],
);

/**
 * Program lists: workstreams, revenue and expense categories, units, phases,
 * disciplines and clusters. One row per value. A retired value is no longer
 * offered for new records but stays on the records that have it.
 */
export const referenceItems = pgTable(
  'reference_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    list: text('list').notNull(),
    value: text('value').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    ...audited(),
  },
  (t) => [
    // Names are unique within a list, ignoring capitals and spaces at the ends.
    uniqueIndex('reference_live').on(t.programId, t.list, sql`lower(btrim(${t.value}))`).where(sql`${t.deletedAt} is null`),
    // The Subcategories list was removed; its old rows are kept, deleted, for the record.
    check('reference_items_list_known', sql`${t.list} in (${oneOf(REFERENCE_LISTS)}) or (${t.list} = 'subcategory' and ${t.deletedAt} is not null)`),
  ],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    programId: uuid('program_id').references(() => programs.id),
    actorId: uuid('actor_id').references(() => users.id),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    entity: text('entity').notNull(),
    entityId: text('entity_id').notNull(),
    action: text('action').notNull(), // create | update | delete | add_member | remove_member
    before: jsonb('before'),
    after: jsonb('after'),
  },
  (t) => [index('audit_entity').on(t.entity, t.entityId), index('audit_program_at').on(t.programId, t.at)],
);

// ---- Catalog and rate cards ----
// Business version numbers are `version_no`; `version` is the optimistic-lock counter.

/** A group of rate changes made together (a proposal, an adoption, an agreement, an import). Append-only. */
export const rateChanges = pgTable(
  'rate_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    kind: text('kind').notNull(), // propose | adopt | agreement | load
    note: text('note').notNull().default(''),
    itemCount: integer('item_count').notNull(),
    detail: jsonb('detail').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id),
  },
  (t) => [index('rate_changes_program').on(t.programId, t.createdAt)],
);

/**
 * An assumption: a named figure other records point at. The key is generated
 * and never changes, so it is safe to show and to match on. The value lives
 * on its versions (the assumptions table below).
 */
export const assumptionDefs = pgTable(
  'assumption_defs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    key: text('key').notNull(),
    description: text('description').notNull().default(''),
    purpose: text('purpose').notNull(),
    valueType: text('value_type').notNull(),
    /** What a money or number value is per: a value of the Units list. */
    perUnitId: uuid('per_unit_id').references(() => referenceItems.id),
    /** Who looks after it. Empty only on assumptions from before owners were people. */
    ownerId: uuid('owner_id').references(() => users.id),
    ...audited(),
  },
  (t) => [
    // Keys are never reused, so this covers retired and deleted assumptions too.
    uniqueIndex('assumption_defs_key').on(t.programId, t.key),
    unique('assumption_defs_id_key').on(t.id, t.key),
    check('assumption_defs_purpose_listed', sql`${t.purpose} in (${oneOf(ASSUMPTION_PURPOSES)})`),
    check('assumption_defs_value_type_listed', sql`${t.valueType} in (${oneOf(VALUE_TYPES)})`),
    check(
      'assumption_defs_value_type_fits',
      sql.join(
        ASSUMPTION_PURPOSES.map((p) => (PURPOSE_VALUE_TYPE[p] ? sql`(${t.purpose} = ${sql.raw(`'${p}'`)} and ${t.valueType} = ${sql.raw(`'${PURPOSE_VALUE_TYPE[p]}'`)})` : sql`${t.purpose} = ${sql.raw(`'${p}'`)}`)),
        sql` or `,
      ),
    ),
    check('assumption_defs_per_fits', sql`${t.perUnitId} is null or ${t.valueType} <> 'Percentage'`),
  ],
);

/** The versions of an assumption's value. At most one Active and one Proposed each. */
export const assumptions = pgTable(
  'assumptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    defId: uuid('def_id').notNull(),
    /** The assumption's key, kept beside the link; the database holds the two together. */
    key: text('key').notNull(),
    versionNo: integer('version_no').notNull(),
    status: text('status').notNull(),
    value: numeric('value').notNull(),
    /** Why the value was set or changed. */
    note: text('note').notNull().default(''),
    ...audited(),
  },
  (t) => [
    uniqueIndex('assumptions_version').on(t.programId, t.key, t.versionNo),
    uniqueIndex('assumptions_one_active').on(t.programId, t.key).where(sql`${t.status} = 'Active' and ${t.deletedAt} is null`),
    uniqueIndex('assumptions_one_proposed').on(t.programId, t.key).where(sql`${t.status} = 'Proposed' and ${t.deletedAt} is null`),
    foreignKey({ name: 'assumptions_def', columns: [t.defId, t.key], foreignColumns: [assumptionDefs.id, assumptionDefs.key] }),
    check('assumptions_status_listed', sql`${t.status} in (${oneOf(ASSUMPTION_STATUSES)})`),
  ],
);

/**
 * A catalog item. Its unit, discipline, estimated cost margin and parent are
 * links; the code is the one on the rate card and can change. A retired item
 * is not offered for new records and keeps pricing the ones that have it.
 */
export const catalogItems = pgTable(
  'catalog_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    code: text('code').notNull(),
    /** A value of the Disciplines list, or none. */
    disciplineId: uuid('discipline_id').references(() => referenceItems.id),
    description: text('description').notNull().default(''),
    /** A value of the Units list. Empty only on items that had no unit before units were links. */
    unitId: uuid('unit_id').references(() => referenceItems.id),
    /** Sell, Cost (shown as Cost only) or Both: a system list. */
    side: text('side').notNull().default('Sell'),
    /** How the item is priced: Labor, Rental or Unit (shown as Per unit). A system list. */
    pricing: text('pricing').notNull().default('Unit'),
    minHireDays: integer('min_hire_days').notNull().default(0),
    /** The Margin assumption that estimates the cost where no supplier quote does. */
    estimatedMarginId: uuid('estimated_margin_id').references(() => assumptionDefs.id),
    variant: text('variant').notNull().default(''),
    /** The item this one is a variant of. */
    parentId: uuid('parent_id').references((): AnyPgColumn => catalogItems.id),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    ...audited(),
  },
  (t) => [
    // Codes are unique ignoring capitals and spaces at the ends. The API also keeps them apart from mix codes.
    uniqueIndex('catalog_code_live').on(t.programId, sql`lower(btrim(${t.code}))`).where(sql`${t.deletedAt} is null`),
    index('catalog_parent').on(t.parentId),
    check('catalog_items_side_listed', sql`${t.side} in (${oneOf(ITEM_SIDES)})`),
    check('catalog_items_pricing_listed', sql`${t.pricing} in (${oneOf(PRICING_MODELS)})`),
    check('catalog_items_not_own_parent', sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  ],
);

/** Client rate versions. At most one Active and one Proposed per item (RCT-02). */
export const clientRates = pgTable(
  'client_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    itemId: uuid('item_id').notNull().references(() => catalogItems.id),
    versionNo: integer('version_no').notNull(),
    /** Active, Proposed or Superseded: a system list. */
    lifecycle: text('lifecycle').notNull(),
    /** How firm the rate is: a client rate tier. */
    agreement: text('agreement').notNull(),
    rate: numeric('rate').notNull(),
    /** Rental items: hire periods and drop-off / pick-up charges (the rate is the one-day price). */
    rental: jsonb('rental').notNull().default({}),
    changeId: uuid('change_id').references(() => rateChanges.id),
    ...audited(),
  },
  (t) => [
    uniqueIndex('client_rates_version').on(t.itemId, t.versionNo),
    uniqueIndex('client_rates_one_active').on(t.itemId).where(sql`${t.lifecycle} = 'Active' and ${t.deletedAt} is null`),
    uniqueIndex('client_rates_one_proposed').on(t.itemId).where(sql`${t.lifecycle} = 'Proposed' and ${t.deletedAt} is null`),
    index('client_rates_program').on(t.programId),
    check('client_rates_agreement_listed', sql`${t.agreement} in (${oneOf(CLIENT_RATE_TIERS)})`),
    check('client_rates_lifecycle_listed', sql`${t.lifecycle} in (${oneOf(RATE_LIFECYCLES)})`),
  ],
);

/** A supplier: its own record. A retired supplier is not offered for new quotes and keeps the ones it has. */
export const suppliers = pgTable(
  'suppliers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    address: text('address').notNull().default(''),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    ...audited(),
  },
  // Names are unique ignoring capitals and spaces at the ends.
  (t) => [uniqueIndex('suppliers_name_live').on(t.programId, sql`lower(btrim(${t.name}))`).where(sql`${t.deletedAt} is null`)],
);

export const supplierRates = pgTable(
  'supplier_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    supplierId: uuid('supplier_id').notNull().references(() => suppliers.id),
    itemId: uuid('item_id').notNull().references(() => catalogItems.id),
    /** Quoted, Signed or Expired: a system list. */
    status: text('status').notNull(),
    rate: numeric('rate').notNull(),
    /** No longer read: who does the work is a supplier assignment. Kept so earlier data is not dropped. */
    share: numeric('share').notNull().default('1'),
    /** Rental items: hire periods and drop-off / pick-up charges (the rate is the one-day price). */
    rental: jsonb('rental').notNull().default({}),
    reference: text('reference').notNull().default(''),
    ...audited(),
  },
  (t) => [
    index('supplier_rates_item').on(t.itemId),
    index('supplier_rates_program').on(t.programId),
    // A supplier has one live quote for an item; earlier ones are Expired.
    uniqueIndex('supplier_rates_one_live').on(t.supplierId, t.itemId).where(sql`${t.status} <> 'Expired' and ${t.deletedAt} is null`),
    check('supplier_rates_status_listed', sql`${t.status} in (${oneOf(SUPPLIER_RATE_STATUSES)})`),
  ],
);

/**
 * Who does the work. A quote says what a supplier charges; an assignment says
 * which supplier, or which split of suppliers, a row's cost is taken from.
 *
 * Where it applies: one line, one venue, or (both empty) the whole program.
 * What it covers: one catalog item, every item of one discipline, or (both
 * empty) everything. There is one live assignment for each place and cover.
 */
export const supplierAssignments = pgTable(
  'supplier_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    venueId: uuid('venue_id').references((): AnyPgColumn => venues.id),
    lineId: uuid('line_id').references((): AnyPgColumn => forecastLines.id),
    itemId: uuid('item_id').references(() => catalogItems.id),
    disciplineId: uuid('discipline_id').references(() => referenceItems.id),
    ...audited(),
  },
  (t) => [
    index('supplier_assignments_program').on(t.programId),
    uniqueIndex('supplier_assignments_one_live')
      .on(t.programId, sql`coalesce(${t.venueId}, '00000000-0000-0000-0000-000000000000')`, sql`coalesce(${t.lineId}, '00000000-0000-0000-0000-000000000000')`, sql`coalesce(${t.itemId}, '00000000-0000-0000-0000-000000000000')`, sql`coalesce(${t.disciplineId}, '00000000-0000-0000-0000-000000000000')`)
      .where(sql`${t.deletedAt} is null`),
    check('supplier_assignments_one_place', sql`${t.venueId} is null or ${t.lineId} is null`),
    check('supplier_assignments_one_cover', sql`${t.itemId} is null or ${t.disciplineId} is null`),
  ],
);

/** The suppliers of an assignment: one with the whole of it, or several with a share each (0 to 1). */
export const supplierAssignmentShares = pgTable(
  'supplier_assignment_shares',
  {
    assignmentId: uuid('assignment_id').notNull().references(() => supplierAssignments.id, { onDelete: 'cascade' }),
    supplierId: uuid('supplier_id').notNull().references(() => suppliers.id),
    share: numeric('share').notNull(),
  },
  (t) => [primaryKey({ columns: [t.assignmentId, t.supplierId] }), index('supplier_assignment_shares_supplier').on(t.supplierId), check('supplier_assignment_shares_positive', sql`${t.share} > 0`)],
);

/**
 * Labor day types: the days of the week and holidays a program prices apart
 * from the rest. A day of the week belongs to one live day type at most and one
 * at most covers holidays, which the API checks; a holiday wins over its weekday.
 */
export const dayTypes = pgTable(
  'day_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    name: text('name').notNull(),
    /** Days of the week it covers, 0 = Sunday … 6 = Saturday. */
    weekdays: jsonb('weekdays').notNull().default([]),
    /** Covers the program's holiday list. */
    holidays: boolean('holidays').notNull().default(false),
    /** The uplift used where a rate has no price for this day type. */
    clientUpliftId: uuid('client_uplift_id').references(() => assumptionDefs.id),
    supplierUpliftId: uuid('supplier_uplift_id').references(() => assumptionDefs.id),
    /** A retired day type covers nothing; the prices rates hold for it are kept. */
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
    /** The code it had while day types were program settings. Old snapshots and saved import layouts name it. */
    legacyCode: text('legacy_code'),
    ...audited(),
  },
  (t) => [
    uniqueIndex('day_types_name_live').on(t.programId, sql`lower(btrim(${t.name}))`).where(sql`${t.deletedAt} is null`),
    check('day_types_cover', sql`${t.retiredAt} is not null or ${t.holidays} or jsonb_array_length(${t.weekdays}) > 0`),
  ],
);

/** A program's holidays: one row per date. */
export const holidays = pgTable(
  'holidays',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    date: date('date').notNull(),
    name: text('name').notNull().default(''),
    ...audited(),
  },
  (t) => [uniqueIndex('holidays_date_live').on(t.programId, t.date).where(sql`${t.deletedAt} is null`)],
);

/**
 * The shifts a labor row can be worked on. One per program is the standard
 * shift, which prices at the day's own price; the others can carry a price on
 * each rate and an uplift.
 */
export const shifts = pgTable(
  'shifts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    name: text('name').notNull(),
    standard: boolean('standard').notNull().default(false),
    /** The uplift used where a rate has no price for this shift. */
    clientUpliftId: uuid('client_uplift_id').references(() => assumptionDefs.id),
    supplierUpliftId: uuid('supplier_uplift_id').references(() => assumptionDefs.id),
    /** A retired shift is not offered for new rows; rows already on it keep it. */
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
    /** 'overnight' on the shift that was built in before shifts were a list. Old snapshots and saved import layouts name it. */
    legacyCode: text('legacy_code'),
    ...audited(),
  },
  (t) => [
    uniqueIndex('shifts_name_live').on(t.programId, sql`lower(btrim(${t.name}))`).where(sql`${t.deletedAt} is null`),
    uniqueIndex('shifts_one_standard').on(t.programId).where(sql`${t.standard} and ${t.deletedAt} is null`),
    check('shifts_standard_plain', sql`not ${t.standard} or (${t.clientUpliftId} is null and ${t.supplierUpliftId} is null and ${t.retiredAt} is null and ${t.deletedAt} is null)`),
  ],
);

/** A price a client rate or a supplier quote carries for one day type or one shift. */
export const rateDayPrices = pgTable(
  'rate_day_prices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    clientRateId: uuid('client_rate_id').references(() => clientRates.id),
    supplierRateId: uuid('supplier_rate_id').references(() => supplierRates.id),
    dayTypeId: uuid('day_type_id').references(() => dayTypes.id),
    shiftId: uuid('shift_id').references(() => shifts.id),
    price: numeric('price').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('rate_day_prices_one_rate', sql`(${t.clientRateId} is null) <> (${t.supplierRateId} is null)`),
    check('rate_day_prices_one_key', sql`(${t.dayTypeId} is null) <> (${t.shiftId} is null)`),
    uniqueIndex('rate_day_prices_once').on(sql`coalesce(${t.clientRateId}, ${t.supplierRateId})`, sql`coalesce(${t.dayTypeId}, ${t.shiftId})`),
    index('rate_day_prices_program').on(t.programId),
    index('rate_day_prices_day_type').on(t.dayTypeId),
    index('rate_day_prices_shift').on(t.shiftId),
  ],
);

/** Component recipes for client items (RCT-05). */
export const recipes = pgTable(
  'recipes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    clientItemId: uuid('client_item_id').notNull().references(() => catalogItems.id),
    componentItemId: uuid('component_item_id').notNull().references(() => catalogItems.id),
    factor: numeric('factor').notNull(),
    ...audited(),
  },
  (t) => [uniqueIndex('recipes_pair_live').on(t.clientItemId, t.componentItemId).where(sql`${t.deletedAt} is null`)],
);

/** A blend of client items sold under one code. A retired mix is not offered for new rows and keeps pricing the ones that have it. */
export const mixProfiles = pgTable(
  'mix_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    code: text('code').notNull(),
    description: text('description').notNull().default(''),
    /** A value of the Units list, or none. */
    unitId: uuid('unit_id').references(() => referenceItems.id),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    ...audited(),
  },
  // Codes are unique ignoring capitals and spaces at the ends. The API also keeps them apart from item codes.
  (t) => [uniqueIndex('mix_code_live').on(t.programId, sql`lower(btrim(${t.code}))`).where(sql`${t.deletedAt} is null`)],
);

export const mixComponents = pgTable(
  'mix_components',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mixId: uuid('mix_id').notNull().references(() => mixProfiles.id),
    itemId: uuid('item_id').notNull().references(() => catalogItems.id),
    share: numeric('share').notNull(),
  },
  (t) => [uniqueIndex('mix_components_pair').on(t.mixId, t.itemId)],
);

/** An uploaded file moving through upload → preview → commit (INT-01). */
export const imports = pgTable(
  'imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    kind: text('kind').notNull(), // rate_card
    fileName: text('file_name').notNull(),
    sha256: text('sha256').notNull(),
    status: text('status').notNull(), // uploaded | previewed | committed | discarded
    /** The workbook's values, as read at upload. */
    sheets: jsonb('sheets').notNull(),
    mapping: jsonb('mapping'),
    /** The previewed plan, including its load log. */
    plan: jsonb('plan'),
    changeId: uuid('change_id').references(() => rateChanges.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').references(() => users.id),
    version: integer('version').notNull().default(1),
  },
  (t) => [index('imports_program').on(t.programId, t.createdAt)],
);

// ---- Forecast lines and quantities (FCL-01 to FCL-05) ----

export const forecastLines = pgTable(
  'forecast_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    /** Given by the app (L-001 and up) and never changed; lines loaded with their own codes keep them. */
    code: text('code').notNull(),
    /** What the line is, in a few words, shown beside the code. */
    description: text('description').notNull().default(''),
    venueId: uuid('venue_id').notNull().references(() => venues.id),
    /** Links to the Workstreams, Revenue categories and Expense categories lists. */
    workstreamId: uuid('workstream_id').notNull().references(() => referenceItems.id),
    /** Rate card and Fixed lines have one; Expense lines have none. */
    revenueCategoryId: uuid('revenue_category_id').references(() => referenceItems.id),
    /** Expense lines have one; other lines may. */
    expenseCategoryId: uuid('expense_category_id').references(() => referenceItems.id),
    /** A person on the program's team; null = nobody yet. */
    ownerId: uuid('owner_id').references(() => users.id),
    /** 'YYYY-MM' */
    startMonth: text('start_month'),
    endMonth: text('end_month'),
    model: text('model').notNull().default('Rate card'), // Rate card | Fixed | Expense
    /** The line's revenue estimate and margin: links to assumptions with those purposes. */
    revenueAssumptionId: uuid('revenue_assumption_id').references(() => assumptionDefs.id),
    marginAssumptionId: uuid('margin_assumption_id').references(() => assumptionDefs.id),
    /**
     * How far the line has matured: Allowance, Estimate, Submitted or Approved. At Allowance the forecast counts the
     * revenue assumption; from Estimate on, a rate-card line's quantity rows or a Fixed line's amount. An Expense line
     * has no revenue and stays at Allowance.
     */
    tier: text('tier').notNull().default('Allowance'),
    /** An open revision of an approved line: draft, or submitted to the client. The approved figure stays in the forecast until the revision is approved. */
    revision: text('revision'),
    /** When the tier or the revision last moved, and who moved it. */
    tierAt: timestamp('tier_at', { withTimezone: true }),
    tierBy: uuid('tier_by').references(() => users.id),
    /** A Fixed line's amount: what is submitted to the client and approved. No other line has one. */
    amount: numeric('amount'),
    /** While a Fixed line is revised: the amount the client approved, which the forecast still counts. */
    approvedAmount: numeric('approved_amount'),
    note: text('note').notNull().default(''),
    ...audited(),
  },
  (t) => [
    check('forecast_lines_tier_listed', sql`${t.tier} in (${oneOf(LINE_TIERS)})`),
    check('forecast_lines_revision_listed', sql`${t.revision} is null or (${t.revision} in (${oneOf(REVISION_STATES)}) and ${t.tier} = 'Approved')`),
    check('forecast_lines_expense_no_tier', sql`${t.model} <> 'Expense' or ${t.tier} = 'Allowance'`),
    check('forecast_lines_amount_fixed', sql`${t.amount} is null or ${t.model} = 'Fixed'`),
    check('forecast_lines_approved_amount_revision', sql`${t.approvedAmount} is null or ${t.revision} is not null`),
    // Codes are compared ignoring capitals and spaces at the ends.
    uniqueIndex('forecast_lines_code_live').on(t.programId, sql`lower(btrim(${t.code}))`).where(sql`${t.deletedAt} is null`),
    index('forecast_lines_venue').on(t.venueId),
    index('forecast_lines_workstream').on(t.workstreamId),
    check('forecast_lines_model_listed', sql`${t.model} in (${oneOf(COMMERCIAL_MODELS)})`),
    check(
      'forecast_lines_category_fits',
      sql`(${t.model} = 'Expense' and ${t.revenueCategoryId} is null and ${t.expenseCategoryId} is not null) or (${t.model} <> 'Expense' and ${t.revenueCategoryId} is not null)`,
    ),
  ],
);

/**
 * Quantities against a line. A row links to a catalog item or a mix, and the
 * item's pricing model gives the row its shape: a Labor item a crew and days,
 * a Rental item units and days, anything else a plain quantity.
 */
export const quantityRows = pgTable(
  'quantity_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    lineId: uuid('line_id').notNull().references(() => forecastLines.id),
    /** The catalog item or the mix the row is for: one of the two. */
    itemId: uuid('item_id').references(() => catalogItems.id),
    mixId: uuid('mix_id').references(() => mixProfiles.id),
    /** Only on rows from before rows linked to the catalog, whose code matched nothing: that code, kept as text. */
    legacyCode: text('legacy_code'),
    /** No longer read or written: a row is at its line's tier. Kept for rows from before lines had one. */
    tier: text('tier').notNull().default('Allowance'),
    /**
     * A copy of a row as the client approved it, kept while its line is revised. The forecast counts a line's held
     * rows; the rows beside them are the revision, which replace them when the client approves it.
     */
    held: boolean('held').notNull().default(false),
    /** The row a held copy was taken from. */
    heldFrom: uuid('held_from').references((): AnyPgColumn => quantityRows.id),
    /** A plain quantity row: quantity in the item's unit. */
    quantity: numeric('quantity'),
    /** Labor: crew size; rental: units. */
    count: numeric('count'),
    /** Labor and rental: days. */
    days: numeric('days'),
    /** Labor with no window: the phase of work, from the Phases list. A row on a window shows its window's phase. */
    phaseId: uuid('phase_id').references(() => referenceItems.id),
    /** Labor: the window at the line's venue the row is placed on. None = days not set. */
    windowId: uuid('window_id').references(() => venueWindows.id),
    /** Labor and rental on a venue plan: ISO date → people or units that day. Null = days not entered; count and days then stand alone. */
    daily: jsonb('daily'),
    billable: boolean('billable').notNull().default(true),
    /** No longer entered: kept where an old row has one, and can only be cleared. */
    uplift: numeric('uplift').notNull().default('0'),
    /** Labor: the shift worked, one of the program's shifts. Only a labor row has one. */
    shiftId: uuid('shift_id').references(() => shifts.id),
    note: text('note').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    ...audited(),
  },
  (t) => [
    index('quantity_rows_line').on(t.lineId),
    index('quantity_rows_program').on(t.programId),
    check('quantity_rows_tier_listed', sql`${t.tier} in (${oneOf(QUANTITY_TIERS)})`),
    check('quantity_rows_one_target', sql`(${t.itemId} is not null)::int + (${t.mixId} is not null)::int + (${t.legacyCode} is not null)::int = 1`),
    // Windows and phases belong to labor rows, which are the rows with a shift.
    check('quantity_rows_labor_window', sql`${t.shiftId} is not null or (${t.windowId} is null and ${t.phaseId} is null)`),
    check('quantity_rows_window_phase', sql`${t.windowId} is null or ${t.phaseId} is null`),
    index('quantity_rows_window').on(t.windowId),
    index('quantity_rows_item').on(t.itemId),
    index('quantity_rows_mix').on(t.mixId),
  ],
);

/** Cost rows on Expense lines: spending that doesn't come from a rate card. */
export const expenseRows = pgTable(
  'expense_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    lineId: uuid('line_id').notNull().references(() => forecastLines.id),
    description: text('description').notNull(),
    quantity: numeric('quantity').notNull().default('1'),
    /** A value of the Units list, or none. */
    unitId: uuid('unit_id').references(() => referenceItems.id),
    unitCost: numeric('unit_cost', { precision: 18, scale: 2 }).notNull().default('0'),
    /** The assumption holding the unit cost; none = the typed unit cost. */
    unitCostAssumptionId: uuid('unit_cost_assumption_id').references(() => assumptionDefs.id),
    /** How firm the cost is: a supplier rate tier. */
    basis: text('basis').notNull().default('Estimated'),
    /** 'YYYY-MM'; null = spread over the line's months. */
    month: text('month'),
    note: text('note').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    ...audited(),
  },
  (t) => [
    index('expense_rows_line').on(t.lineId),
    index('expense_rows_program').on(t.programId),
    check('expense_rows_basis_listed', sql`${t.basis} in (${oneOf(SUPPLIER_RATE_TIERS)})`),
  ],
);

// ---- Commitments, purchase orders and invoices (CMT-01 to CMT-04) ----

/**
 * Client invoices against a line that earns revenue, or against a workstream's
 * team on the team plan: one or the other. The table keeps the name it had
 * when it also held budgets, contracts and change orders.
 */
export const clientCommitments = pgTable(
  'client_commitments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    reference: text('reference').notNull(),
    lineId: uuid('line_id').references(() => forecastLines.id),
    teamId: uuid('team_id').references((): AnyPgColumn => teamWorkstreams.id),
    type: text('type').notNull().default('Invoice'),
    amount: numeric('amount').notNull(),
    date: date('date'),
    note: text('note').notNull().default(''),
    ...audited(),
  },
  (t) => [
    // References are unique ignoring capitals and spaces at the ends.
    uniqueIndex('client_commitments_ref_live').on(t.programId, sql`lower(btrim(${t.reference}))`).where(sql`${t.deletedAt} is null`),
    index('client_commitments_line').on(t.lineId),
    index('client_commitments_team').on(t.teamId),
    check('client_commitments_one_target', sql`(${t.lineId} is null) <> (${t.teamId} is null)`),
    // The only client record is an invoice. Budgets, contracts and change orders from before are kept as removed rows.
    check('client_commitments_invoice_only', sql`${t.type} = 'Invoice' or ${t.deletedAt} is not null`),
  ],
);

export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    /** The finance system's number, typed. It can be corrected. */
    poNumber: text('po_number').notNull(),
    /** What was typed before orders linked to a supplier record. Read by nothing. */
    supplier: text('supplier').notNull().default(''),
    /** The supplier record. Every order entered or edited has one; only an order from before the link that named no supplier has none. */
    supplierId: uuid('supplier_id').references(() => suppliers.id),
    /** What the order buys, in a few words. */
    description: text('description').notNull().default(''),
    lineId: uuid('line_id').notNull().references(() => forecastLines.id),
    /** Open, Closed or Cancelled: a system list. */
    status: text('status').notNull(),
    amount: numeric('amount').notNull(),
    /** Revenue covered: the part of the line's revenue this order's cost pays for. */
    sellValueCovered: numeric('sell_value_covered').notNull().default('0'),
    issuedOn: date('issued_on'),
    note: text('note').notNull().default(''),
    ...audited(),
  },
  (t) => [
    // PO numbers are unique ignoring capitals and spaces at the ends.
    uniqueIndex('purchase_orders_number_live').on(t.programId, sql`lower(btrim(${t.poNumber}))`).where(sql`${t.deletedAt} is null`),
    index('purchase_orders_line').on(t.lineId),
    index('purchase_orders_supplier').on(t.supplierId),
    check('purchase_orders_status_listed', sql`${t.status} in (${oneOf(PO_STATUSES)})`),
  ],
);

/**
 * Supplier invoices against a PO; a PO's invoiced total is their sum. A
 * number is unique within its supplier, across that supplier's orders: the
 * routes and the import check that, and the index below holds it within one order.
 */
export const supplierInvoices = pgTable(
  'supplier_invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    purchaseOrderId: uuid('purchase_order_id').notNull().references(() => purchaseOrders.id),
    invoiceNumber: text('invoice_number').notNull(),
    amount: numeric('amount').notNull(),
    invoicedOn: date('invoiced_on'),
    note: text('note').notNull().default(''),
    ...audited(),
  },
  (t) => [
    uniqueIndex('supplier_invoices_number_live').on(t.purchaseOrderId, sql`lower(btrim(${t.invoiceNumber}))`).where(sql`${t.deletedAt} is null`),
    index('supplier_invoices_po').on(t.purchaseOrderId),
  ],
);

/**
 * Snapshots (SNP-01): the frozen engine input and its result. Immutable; a
 * database trigger refuses updates and deletes.
 */
export const snapshots = pgTable(
  'snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    label: text('label').notNull(),
    /** manual (on demand) or month_end (scheduled). */
    kind: text('kind').notNull(),
    /** For month-end snapshots: the month closed, YYYY-MM. */
    period: text('period'),
    takenAt: timestamp('taken_at', { withTimezone: true }).notNull().defaultNow(),
    takenBy: uuid('taken_by').references(() => users.id),
    revenueEac: numeric('revenue_eac', { precision: 18, scale: 2 }).notNull(),
    costEac: numeric('cost_eac', { precision: 18, scale: 2 }).notNull(),
    grossProfit: numeric('gross_profit', { precision: 18, scale: 2 }).notNull(),
    input: jsonb('input').notNull(),
    result: jsonb('result').notNull(),
  },
  (t) => [
    index('snapshots_program').on(t.programId, t.takenAt),
    uniqueIndex('snapshots_month_end').on(t.programId, t.period).where(sql`${t.kind} = 'month_end'`),
  ],
);

/** Risk register (RSK-01): probability and a three-point impact, priced by PERT. */
export const risks = pgTable(
  'risks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    /** Given by the app (R-001 and up) and never changed; risks from before keep the codes they were typed with. */
    code: text('code').notNull(),
    title: text('title').notNull(),
    /** Open, Occurred or Closed: a system list. Only Open risks count towards exposure. */
    status: text('status').notNull().default('Open'),
    probability: numeric('probability', { precision: 9, scale: 6 }).notNull(),
    minImpact: numeric('min_impact', { precision: 18, scale: 2 }).notNull(),
    likelyImpact: numeric('likely_impact', { precision: 18, scale: 2 }).notNull(),
    maxImpact: numeric('max_impact', { precision: 18, scale: 2 }).notNull(),
    /** What was typed before the owner was a link. Read by nothing. */
    owner: text('owner').notNull().default(''),
    /** A person on the program's team; null = nobody. */
    ownerId: uuid('owner_id').references(() => users.id),
    lineId: uuid('line_id').references(() => forecastLines.id),
    trigger: text('trigger').notNull().default(''),
    response: text('response').notNull().default(''),
    ...audited(),
  },
  (t) => [
    uniqueIndex('risks_code_live').on(t.programId, t.code).where(sql`${t.deletedAt} is null`),
    index('risks_program').on(t.programId),
    check('risks_status_listed', sql`${t.status} in (${oneOf(RISK_STATUSES)})`),
  ],
);

/**
 * Contingency drawdowns (RSK-02, RSK-04). Only Approved drawdowns count as
 * drawn. Small ones are approved on entry; larger ones wait for an approver.
 */
export const contingencyDrawdowns = pgTable(
  'contingency_drawdowns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    /** Given by the app (D-001 and up) and never changed, so an approval can be referred to by number. */
    number: text('number').notNull(),
    riskId: uuid('risk_id').notNull().references(() => risks.id),
    lineId: uuid('line_id').notNull().references(() => forecastLines.id),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    date: date('date').notNull(),
    note: text('note').notNull().default(''),
    /** Pending, Approved or Rejected: a system list. */
    status: text('status').notNull(),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note').notNull().default(''),
    ...audited(),
  },
  (t) => [
    index('drawdowns_program').on(t.programId),
    index('drawdowns_risk').on(t.riskId),
    uniqueIndex('drawdowns_number').on(t.programId, t.number),
    check('drawdowns_status_listed', sql`${t.status} in (${oneOf(DRAWDOWN_STATUSES)})`),
  ],
);

/**
 * Each workstream's team on the team plan: one tier for all its positions,
 * moved by the same steps as a forecast line with no venue plan. A client
 * invoice can name a team; what is invoiced is the team's Actual.
 */
export const teamWorkstreams = pgTable(
  'team_workstreams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    workstreamId: uuid('workstream_id').notNull().references(() => referenceItems.id),
    /** Allowance, Estimate, Submitted or Approved. */
    tier: text('tier').notNull().default('Allowance'),
    /** An open revision of an approved team: draft, or submitted to the client. */
    revision: text('revision'),
    tierAt: timestamp('tier_at', { withTimezone: true }),
    tierBy: uuid('tier_by').references(() => users.id),
    ...audited(),
  },
  (t) => [
    uniqueIndex('team_workstreams_one_live').on(t.programId, t.workstreamId).where(sql`${t.deletedAt} is null`),
    check('team_workstreams_tier_listed', sql`${t.tier} in (${oneOf(LINE_TIERS)})`),
    check('team_workstreams_revision_listed', sql`${t.revision} is null or (${t.revision} in (${oneOf(REVISION_STATES)}) and ${t.tier} = 'Approved')`),
  ],
);

/**
 * Program team positions: a weekly headcount, a pay basis and a charge rule.
 * Pay fields (salary, day cost) are seen only with pay.view.
 */
export const teamPositions = pgTable(
  'team_positions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    /** Given by the app (P-001 and up) and never changed; positions from before keep theirs. */
    code: text('code').notNull(),
    /** The Workstreams list value the position reports under. Its team (team_workstreams) holds the tier. */
    workstreamId: uuid('workstream_id').notNull().references(() => referenceItems.id),
    /** The workstream's name as typed before it was a link. No longer read. */
    area: text('area').notNull().default(''),
    title: text('title').notNull(),
    /** Employee | Contractor */
    employment: text('employment').notNull().default('Employee'),
    /** Catalog item whose client rate is the charge-out day rate; null = none. */
    roleItemId: uuid('role_item_id').references(() => catalogItems.id),
    /** A code from before the charge-out role was a link that names no item. Earns nothing; shown as not in the catalog. */
    legacyRoleCode: text('legacy_role_code'),
    /** The item's code as typed before it was a link. No longer read. */
    roleCode: text('role_code').notNull().default(''),
    /** Before the tier belonged to the workstream's team. No longer read. */
    tier: text('tier').notNull().default('Allowance'),
    annualSalary: numeric('annual_salary', { precision: 18, scale: 2 }).notNull().default('0'),
    dayCost: numeric('day_cost', { precision: 18, scale: 2 }).notNull().default('0'),
    /** Links to assumptions with the purpose Team cost rate. */
    benefitsAssumptionId: uuid('benefits_assumption_id').references(() => assumptionDefs.id),
    bonusAssumptionId: uuid('bonus_assumption_id').references(() => assumptionDefs.id),
    /** The keys as typed before they were links. No longer read. */
    benefitsAssumptionKey: text('benefits_assumption_key').notNull().default(''),
    bonusAssumptionKey: text('bonus_assumption_key').notNull().default(''),
    /** 'YYYY-MM'; null = month of the last day worked. */
    bonusMonth: text('bonus_month'),
    chargedShare: numeric('charged_share', { precision: 9, scale: 6 }).notNull().default('1'),
    /** [{ from, to }] inclusive ISO dates. */
    unchargedWindows: jsonb('uncharged_windows').notNull().default([]),
    /** { 'YYYY-MM-DD' (week start): headcount } */
    weeks: jsonb('weeks').notNull().default({}),
    /**
     * While the position's team has a revision open: what the client approved
     * (weeks, role item id, charged share, uncharged windows), which the
     * forecast still counts. Null otherwise, and on a position added in the revision.
     */
    approved: jsonb('approved'),
    /** Expected start for open seats, 'YYYY-MM-DD'; null = worked out from the plan and time to fill. */
    openSeatsFrom: text('open_seats_from'),
    note: text('note').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    ...audited(),
  },
  (t) => [
    // Codes are compared ignoring capitals and spaces at the ends.
    uniqueIndex('team_positions_code_key_live').on(t.programId, sql`lower(btrim(${t.code}))`).where(sql`${t.deletedAt} is null`),
    index('team_positions_program').on(t.programId),
    index('team_positions_workstream').on(t.workstreamId),
    index('team_positions_role_item').on(t.roleItemId),
    check('team_positions_tier_listed', sql`${t.tier} in (${oneOf(QUANTITY_TIERS)})`),
    check('team_positions_employment_listed', sql`${t.employment} in (${oneOf(EMPLOYMENT_TYPES)})`),
  ],
);

/**
 * People filling a position's seats, each with their own dates and pay.
 * Salaries are seen only with pay.view.
 */
export const teamPeople = pgTable(
  'team_people',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    positionId: uuid('position_id').notNull().references(() => teamPositions.id),
    name: text('name').notNull(),
    /** Offer | Confirmed */
    status: text('status').notNull().default('Confirmed'),
    startDate: text('start_date').notNull(),
    /** Last day, inclusive; null = to the end of the position's plan. */
    endDate: text('end_date'),
    annualSalary: numeric('annual_salary', { precision: 18, scale: 2 }).notNull().default('0'),
    dayCost: numeric('day_cost', { precision: 18, scale: 2 }).notNull().default('0'),
    /** Benefits fraction overriding the position's assumption; null = the assumption. */
    benefits: numeric('benefits', { precision: 9, scale: 6 }),
    /** '' | Resigned | Terminated | Moved | End of role */
    endReason: text('end_reason').notNull().default(''),
    /** Null = by end reason. */
    keepBonus: boolean('keep_bonus'),
    /** The person on the same position this one replaced: someone with a last day. One person replaces another at most once. */
    replacesId: uuid('replaces_id').references((): AnyPgColumn => teamPeople.id),
    /** The person's record on the position they moved from, set by Move. */
    movedFromId: uuid('moved_from_id').references((): AnyPgColumn => teamPeople.id),
    /** Share of full time, 0–1. */
    fte: numeric('fte', { precision: 5, scale: 4 }).notNull().default('1'),
    /** Already onboarded (moved within the program, or onboarded elsewhere), so one-time costs don't apply. */
    movedIn: boolean('moved_in').notNull().default(false),
    note: text('note').notNull().default(''),
    ...audited(),
  },
  (t) => [
    index('team_people_program').on(t.programId),
    index('team_people_position').on(t.positionId),
    check('team_people_status_listed', sql`${t.status} in (${oneOf(TEAM_PERSON_STATUSES)})`),
    check('team_people_end_reason_listed', sql`${t.endReason} = '' or ${t.endReason} in (${oneOf(TEAM_END_REASONS)})`),
    // The same name starting the same day twice on one position is one person entered twice.
    uniqueIndex('team_people_name_start_live').on(t.positionId, sql`lower(btrim(${t.name}))`, t.startDate).where(sql`${t.deletedAt} is null`),
    uniqueIndex('team_people_replaces_live').on(t.replacesId).where(sql`${t.deletedAt} is null and ${t.replacesId} is not null`),
    uniqueIndex('team_people_moved_from_live').on(t.movedFromId).where(sql`${t.deletedAt} is null and ${t.movedFromId} is not null`),
  ],
);

/**
 * One-time costs paid for each new person in a seat (onboarding, equipment):
 * a % of salary or an amount per person, held in an assumption.
 */
export const teamOneTimeRules = pgTable(
  'team_one_time_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    name: text('name').notNull(),
    /** Salary % | Per person */
    basis: text('basis').notNull(),
    /** A Team cost rate assumption for Salary %, a Unit cost one for Per person. Null only on a cost carried from before whose key named nothing. */
    assumptionId: uuid('assumption_id').references(() => assumptionDefs.id),
    /** The key as typed before it was a link. No longer read. */
    assumptionKey: text('assumption_key').notNull().default(''),
    offsetMonths: integer('offset_months').notNull().default(0),
    spreadMonths: integer('spread_months').notNull().default(1),
    /** Employees | Contractors | All | Positions */
    appliesTo: text('applies_to').notNull().default('All'),
    /** Position ids from before the picks were links (team_one_time_rule_positions). No longer read. */
    positionIds: jsonb('position_ids').notNull().default([]),
    everyNewPerson: boolean('every_new_person').notNull().default(true),
    note: text('note').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    ...audited(),
  },
  (t) => [
    // Names are compared ignoring capitals and spaces at the ends.
    uniqueIndex('team_one_time_rules_name_key_live').on(t.programId, sql`lower(btrim(${t.name}))`).where(sql`${t.deletedAt} is null`),
    index('team_one_time_rules_program').on(t.programId),
    check('team_one_time_rules_basis_listed', sql`${t.basis} in (${oneOf(TEAM_ONE_TIME_BASES)})`),
    check('team_one_time_rules_applies_listed', sql`${t.appliesTo} in (${oneOf(TEAM_ONE_TIME_SCOPES)})`),
  ],
);

/** The positions a one-time cost picks, when it applies to picked positions. */
export const teamOneTimeRulePositions = pgTable(
  'team_one_time_rule_positions',
  {
    ruleId: uuid('rule_id').notNull().references(() => teamOneTimeRules.id, { onDelete: 'cascade' }),
    positionId: uuid('position_id').notNull().references(() => teamPositions.id),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.positionId] }), index('team_one_time_rule_positions_position').on(t.positionId)],
);

/** A person's own amount for a one-time cost: an override, and the actual once paid. */
export const teamOneTimeEntries = pgTable(
  'team_one_time_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    personId: uuid('person_id').notNull().references(() => teamPeople.id),
    ruleId: uuid('rule_id').notNull().references(() => teamOneTimeRules.id),
    /** Override of the forecast; null = the rule's amount. */
    amount: numeric('amount', { precision: 18, scale: 2 }),
    /** Amount actually paid; null = not recorded. */
    actual: numeric('actual', { precision: 18, scale: 2 }),
    /** 'YYYY-MM' the actual was paid; null = the forecast's first month. */
    actualMonth: text('actual_month'),
    note: text('note').notNull().default(''),
    ...audited(),
  },
  (t) => [uniqueIndex('team_one_time_entries_live').on(t.personId, t.ruleId).where(sql`${t.deletedAt} is null`), index('team_one_time_entries_program').on(t.programId)],
);

/**
 * Pay or timesheet actuals per month: per person (replacing that person's
 * planned cost) or per position (replacing the whole position's month).
 */
export const teamActuals = pgTable(
  'team_actuals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    positionId: uuid('position_id').notNull().references(() => teamPositions.id),
    personId: uuid('person_id').references(() => teamPeople.id),
    month: text('month').notNull(),
    days: numeric('days', { precision: 12, scale: 3 }).notNull().default('0'),
    cost: numeric('cost', { precision: 18, scale: 2 }).notNull(),
    source: text('source').notNull().default(''),
    ...audited(),
  },
  (t) => [
    uniqueIndex('team_actuals_month_live').on(t.positionId, t.month).where(sql`${t.deletedAt} is null and ${t.personId} is null`),
    uniqueIndex('team_actuals_person_month_live').on(t.personId, t.month).where(sql`${t.deletedAt} is null and ${t.personId} is not null`),
    index('team_actuals_program').on(t.programId),
  ],
);

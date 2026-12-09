// Database schema. Every program-owned row carries program_id (NFR-12),
// who/when columns, a version for optimistic locking (NFR-06) and soft-delete
// columns with a reason (NFR-04). Every write is recorded in audit_events (NFR-03).

import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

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
    currency: text('currency').notNull(),
    asOfDate: date('as_of_date').notNull(),
    /** First day of the first phasing month. */
    phasingStart: date('phasing_start').notNull(),
    phasingMonths: integer('phasing_months').notNull(),
    contingencyBudget: numeric('contingency_budget', { precision: 18, scale: 2 }).notNull().default('0'),
    managementReservePct: numeric('management_reserve_pct', { precision: 9, scale: 6 }).notNull().default('0'),
    executivesSeeCosts: boolean('executives_see_costs').notNull().default(false),
    /** Confidence bands per tier (PRG-04), in the engine's Bands shape. */
    bands: jsonb('bands').notNull(),
    ...audited(),
  },
  (t) => [uniqueIndex('programs_code_live').on(t.code).where(sql`${t.deletedAt} is null`)],
);

export const programMembers = pgTable(
  'program_members',
  {
    programId: uuid('program_id').notNull().references(() => programs.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    role: text('role').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.programId, t.userId, t.role] })],
);

export const venues = pgTable(
  'venues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    cluster: text('cluster').notNull().default(''),
    clusterManagerId: uuid('cluster_manager_id').references(() => users.id),
    installationManagerId: uuid('installation_manager_id').references(() => users.id),
    /** Phase dates: exclusive use, install, competition, transition, derig. */
    phaseDates: jsonb('phase_dates').notNull().default({}),
    /** The bucket for lines shared across venues. */
    isShared: boolean('is_shared').notNull().default(false),
    ...audited(),
  },
  (t) => [
    uniqueIndex('venues_code_live').on(t.programId, t.code).where(sql`${t.deletedAt} is null`),
    index('venues_program').on(t.programId),
  ],
);

export const referenceItems = pgTable(
  'reference_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id').notNull().references(() => programs.id),
    list: text('list').notNull(),
    value: text('value').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...audited(),
  },
  (t) => [uniqueIndex('reference_live').on(t.programId, t.list, t.value).where(sql`${t.deletedAt} is null`)],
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

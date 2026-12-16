-- Roles & Rights, and tiers as system lists.
--
-- Roles become program data (roles, role_rights) and memberships link to a
-- role. Tier names and order are fixed; a program keeps only percentages
-- (tier_bands). Existing data is carried over: every member keeps the rights
-- they had, every tier keeps its percentages where the name carries over, and
-- stored tier values are renamed to the fixed names.
CREATE TABLE "role_rights" (
	"role_id" uuid NOT NULL,
	"right_key" text NOT NULL,
	CONSTRAINT "role_rights_role_id_right_key_pk" PRIMARY KEY("role_id","right_key"),
	CONSTRAINT "role_rights_right_listed" CHECK ("role_rights"."right_key" in ('program.read', 'forecast.view', 'costs.view', 'program.manage', 'roles.manage', 'members.manage', 'venues.manage', 'reference.manage', 'catalog.manage', 'client_rates.manage', 'assumptions.propose', 'assumptions.adopt', 'lines.manage', 'quantities.edit', 'plan.submit', 'plan.approve', 'commitments.manage', 'snapshots.take', 'risks.manage', 'contingency.draw', 'contingency.approve', 'team.manage', 'pay.view', 'team.staff', 'team.people.view'))
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"name" text NOT NULL,
	"venue_access" text DEFAULT 'all' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text,
	CONSTRAINT "roles_program_id_id" UNIQUE("program_id","id"),
	CONSTRAINT "roles_venue_access_listed" CHECK ("roles"."venue_access" in ('all', 'assigned'))
);
--> statement-breakpoint
CREATE TABLE "tier_bands" (
	"program_id" uuid NOT NULL,
	"list" text NOT NULL,
	"tier" text NOT NULL,
	"low" numeric(9, 6) NOT NULL,
	"high" numeric(9, 6) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "tier_bands_program_id_list_tier_pk" PRIMARY KEY("program_id","list","tier"),
	CONSTRAINT "tier_bands_low_not_above_high" CHECK ("tier_bands"."low" <= "tier_bands"."high"),
	CONSTRAINT "tier_bands_tier_listed" CHECK (("tier_bands"."list" = 'quantity' and "tier_bands"."tier" in ('Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual')) or ("tier_bands"."list" = 'clientRate' and "tier_bands"."tier" in ('Draft', 'Submitted', 'Agreed')) or ("tier_bands"."list" = 'supplierRate' and "tier_bands"."tier" in ('Estimated', 'Quoted', 'Signed')) or ("tier_bands"."list" = 'costCommitment' and "tier_bands"."tier" in ('Margin assumption', 'PO issued', 'Invoiced')) or ("tier_bands"."list" = 'revenueCommitment' and "tier_bands"."tier" in ('Assumption', 'Budget approved', 'Fixed contract')))
);
--> statement-breakpoint
ALTER TABLE "role_rights" ADD CONSTRAINT "role_rights_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tier_bands" ADD CONSTRAINT "tier_bands_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tier_bands" ADD CONSTRAINT "tier_bands_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "roles_name_live" ON "roles" USING btree ("program_id",lower("name")) WHERE "roles"."deleted_at" is null;
--> statement-breakpoint
-- Each program gets the roles it had, as its own rows, holding the rights
-- those roles carried. legacy_key ties them to the old role text until the
-- memberships are moved, and is dropped below.
ALTER TABLE "roles" ADD COLUMN "legacy_key" text;
--> statement-breakpoint
INSERT INTO "roles" ("program_id", "name", "venue_access", "sort_order", "legacy_key")
SELECT p."id", s."name", s."venue_access", s."sort_order", s."legacy_key"
FROM "programs" p
CROSS JOIN (VALUES
  ('steering_committee', 'Steering Committee', 'all', 0),
  ('program_director', 'Program Director', 'all', 1),
  ('finance_lead', 'Finance / Commercial lead', 'all', 2),
  ('area_manager', 'Production / Install / Logistics manager', 'all', 3),
  ('venue_cluster_manager', 'Venue Owner', 'assigned', 4),
  ('installation_manager', 'Install Manager', 'assigned', 5),
  ('executive_viewer', 'Executive viewer', 'all', 6),
  ('hr', 'HR', 'assigned', 7)
) AS s("legacy_key", "name", "venue_access", "sort_order");
--> statement-breakpoint
-- A membership with a role text the application never issued keeps its row, as a role that can only open the program.
INSERT INTO "roles" ("program_id", "name", "venue_access", "sort_order", "legacy_key")
SELECT DISTINCT m."program_id", m."role", 'assigned', 100, m."role"
FROM "program_members" m
WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."program_id" = m."program_id" AND r."legacy_key" = m."role");
--> statement-breakpoint
INSERT INTO "role_rights" ("role_id", "right_key")
SELECT r."id", s."right_key"
FROM "roles" r
JOIN (VALUES
  ('steering_committee', 'program.read'),
  ('steering_committee', 'forecast.view'),
  ('steering_committee', 'costs.view'),
  ('steering_committee', 'program.manage'),
  ('steering_committee', 'assumptions.adopt'),
  ('steering_committee', 'contingency.approve'),
  ('program_director', 'program.read'),
  ('program_director', 'forecast.view'),
  ('program_director', 'costs.view'),
  ('program_director', 'program.manage'),
  ('program_director', 'roles.manage'),
  ('program_director', 'members.manage'),
  ('program_director', 'venues.manage'),
  ('program_director', 'reference.manage'),
  ('program_director', 'catalog.manage'),
  ('program_director', 'client_rates.manage'),
  ('program_director', 'assumptions.propose'),
  ('program_director', 'assumptions.adopt'),
  ('program_director', 'lines.manage'),
  ('program_director', 'quantities.edit'),
  ('program_director', 'plan.submit'),
  ('program_director', 'plan.approve'),
  ('program_director', 'commitments.manage'),
  ('program_director', 'snapshots.take'),
  ('program_director', 'risks.manage'),
  ('program_director', 'contingency.draw'),
  ('program_director', 'contingency.approve'),
  ('program_director', 'team.manage'),
  ('program_director', 'pay.view'),
  ('program_director', 'team.staff'),
  ('program_director', 'team.people.view'),
  ('finance_lead', 'program.read'),
  ('finance_lead', 'forecast.view'),
  ('finance_lead', 'costs.view'),
  ('finance_lead', 'catalog.manage'),
  ('finance_lead', 'client_rates.manage'),
  ('finance_lead', 'assumptions.propose'),
  ('finance_lead', 'assumptions.adopt'),
  ('finance_lead', 'lines.manage'),
  ('finance_lead', 'quantities.edit'),
  ('finance_lead', 'plan.submit'),
  ('finance_lead', 'plan.approve'),
  ('finance_lead', 'commitments.manage'),
  ('finance_lead', 'snapshots.take'),
  ('finance_lead', 'risks.manage'),
  ('finance_lead', 'contingency.draw'),
  ('finance_lead', 'team.manage'),
  ('finance_lead', 'pay.view'),
  ('finance_lead', 'team.staff'),
  ('finance_lead', 'team.people.view'),
  ('area_manager', 'program.read'),
  ('area_manager', 'forecast.view'),
  ('area_manager', 'costs.view'),
  ('area_manager', 'assumptions.propose'),
  ('area_manager', 'lines.manage'),
  ('area_manager', 'quantities.edit'),
  ('area_manager', 'plan.submit'),
  ('area_manager', 'plan.approve'),
  ('area_manager', 'risks.manage'),
  ('area_manager', 'team.people.view'),
  ('venue_cluster_manager', 'program.read'),
  ('venue_cluster_manager', 'forecast.view'),
  ('venue_cluster_manager', 'quantities.edit'),
  ('venue_cluster_manager', 'plan.submit'),
  ('venue_cluster_manager', 'plan.approve'),
  ('installation_manager', 'program.read'),
  ('installation_manager', 'forecast.view'),
  ('installation_manager', 'quantities.edit'),
  ('installation_manager', 'plan.submit'),
  ('installation_manager', 'plan.approve'),
  ('executive_viewer', 'program.read'),
  ('executive_viewer', 'forecast.view'),
  ('hr', 'program.read'),
  ('hr', 'pay.view'),
  ('hr', 'team.staff'),
  ('hr', 'team.people.view')
) AS s("legacy_key", "right_key") ON s."legacy_key" = r."legacy_key";
--> statement-breakpoint
INSERT INTO "role_rights" ("role_id", "right_key")
SELECT r."id", 'program.read' FROM "roles" r
WHERE NOT EXISTS (SELECT 1 FROM "role_rights" x WHERE x."role_id" = r."id");
--> statement-breakpoint
-- The "executives see costs" program setting becomes the right itself on that program's role.
INSERT INTO "role_rights" ("role_id", "right_key")
SELECT r."id", 'costs.view' FROM "roles" r JOIN "programs" p ON p."id" = r."program_id"
WHERE r."legacy_key" = 'executive_viewer' AND p."executives_see_costs"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Memberships link to the role.
ALTER TABLE "program_members" ADD COLUMN "role_id" uuid;
--> statement-breakpoint
UPDATE "program_members" m SET "role_id" = r."id"
FROM "roles" r WHERE r."program_id" = m."program_id" AND r."legacy_key" = m."role";
--> statement-breakpoint
ALTER TABLE "program_members" ALTER COLUMN "role_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "program_members" DROP CONSTRAINT "program_members_program_id_user_id_role_pk";
--> statement-breakpoint
ALTER TABLE "program_members" ADD CONSTRAINT "program_members_program_id_user_id_role_id_pk" PRIMARY KEY("program_id","user_id","role_id");
--> statement-breakpoint
ALTER TABLE "program_members" ADD CONSTRAINT "program_members_role_fk" FOREIGN KEY ("program_id","role_id") REFERENCES "public"."roles"("program_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "program_members" DROP COLUMN "role";
--> statement-breakpoint
ALTER TABLE "roles" DROP COLUMN "legacy_key";
--> statement-breakpoint
-- Tier percentages: one row per fixed tier. A program keeps the percentages
-- it had for a tier of the same name, or of the name it replaces; a quantity
-- list with no Estimate tier gives its second tier's percentages to Estimate.
-- Any other tier starts on the standard percentages.
INSERT INTO "tier_bands" ("program_id", "list", "tier", "low", "high")
SELECT p."id", s."list", s."tier",
  COALESCE(LEAST((b."elem"->>'low')::numeric, (b."elem"->>'high')::numeric), s."low"),
  COALESCE(GREATEST((b."elem"->>'low')::numeric, (b."elem"->>'high')::numeric), s."high")
FROM "programs" p
CROSS JOIN (VALUES
  ('quantity', 'Allowance', 'quantity', 'Allowance', -0.3::numeric, 0.25::numeric),
  ('quantity', 'Estimate', 'quantity', 'Estimate', -0.15::numeric, 0.15::numeric),
  ('quantity', 'Submitted', 'quantity', 'Submitted', -0.1::numeric, 0.1::numeric),
  ('quantity', 'Approved', 'quantity', 'Approved', -0.05::numeric, 0.05::numeric),
  ('quantity', 'Actual', 'quantity', 'Actual', 0::numeric, 0::numeric),
  ('clientRate', 'Draft', 'clientRate', 'Proposed', -0.1::numeric, 0::numeric),
  ('clientRate', 'Submitted', 'clientRate', 'Submitted', -0.05::numeric, 0::numeric),
  ('clientRate', 'Agreed', 'clientRate', 'Agreed', 0::numeric, 0::numeric),
  ('supplierRate', 'Estimated', 'supplierRate', 'Fallback', -0.1::numeric, 0.25::numeric),
  ('supplierRate', 'Quoted', 'supplierRate', 'Quoted', -0.05::numeric, 0.1::numeric),
  ('supplierRate', 'Signed', 'supplierRate', 'Signed', 0::numeric, 0.02::numeric),
  ('costCommitment', 'Margin assumption', 'lumpSum', 'Target margin', -0.15::numeric, 0.3::numeric),
  ('costCommitment', 'PO issued', 'lumpSum', 'PO issued', -0.02::numeric, 0.05::numeric),
  ('costCommitment', 'Invoiced', 'lumpSum', 'Invoiced', 0::numeric, 0::numeric),
  ('revenueCommitment', 'Assumption', 'lumpSum', 'Assumption', -0.3::numeric, 0.25::numeric),
  ('revenueCommitment', 'Budget approved', 'lumpSum', 'Budget approved', -0.15::numeric, 0.15::numeric),
  ('revenueCommitment', 'Fixed contract', 'lumpSum', 'Fixed contract', -0.05::numeric, 0.05::numeric)
) AS s("list", "tier", "old_list", "old_name", "low", "high")
LEFT JOIN LATERAL (
  SELECT e."elem"
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p."bands"->s."old_list") = 'array' THEN p."bands"->s."old_list" ELSE '[]'::jsonb END) WITH ORDINALITY AS e("elem", "ord")
  WHERE e."elem"->>'tier' IN (s."tier", s."old_name") OR (s."list" = 'quantity' AND s."tier" = 'Estimate' AND e."ord" = 2 AND e."elem"->>'tier' NOT IN ('Allowance', 'Submitted', 'Approved', 'Actual'))
  ORDER BY (e."elem"->>'tier' IN (s."tier", s."old_name")) DESC
  LIMIT 1
) b ON true;
--> statement-breakpoint
-- Stored tier values take the fixed names. A quantity tier that is not one of
-- the five becomes Estimate when it was the program's second tier, otherwise
-- Allowance, the least firm.
UPDATE "quantity_rows" q SET "tier" = CASE WHEN q."tier" = p."bands"->'quantity'->1->>'tier' THEN 'Estimate' ELSE 'Allowance' END
FROM "programs" p
WHERE p."id" = q."program_id" AND q."tier" NOT IN ('Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual');
--> statement-breakpoint
UPDATE "team_positions" t SET "tier" = CASE WHEN t."tier" = p."bands"->'quantity'->1->>'tier' THEN 'Estimate' ELSE 'Allowance' END
FROM "programs" p
WHERE p."id" = t."program_id" AND t."tier" NOT IN ('Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual');
--> statement-breakpoint
UPDATE "client_rates" SET "agreement" = 'Draft' WHERE "agreement" NOT IN ('Draft', 'Submitted', 'Agreed');
--> statement-breakpoint
UPDATE "expense_rows" SET "basis" = 'Estimated' WHERE "basis" NOT IN ('Estimated', 'Quoted', 'Signed');
--> statement-breakpoint
UPDATE "programs" SET "stage" = 'Contracted' WHERE "stage" NOT IN ('Pursuit', 'Awarded', 'Contracted');
--> statement-breakpoint
ALTER TABLE "expense_rows" ALTER COLUMN "basis" SET DEFAULT 'Estimated';
--> statement-breakpoint
ALTER TABLE "programs" ALTER COLUMN "stage" SET DEFAULT 'Pursuit';
--> statement-breakpoint
ALTER TABLE "programs" DROP COLUMN "executives_see_costs";
--> statement-breakpoint
ALTER TABLE "programs" DROP COLUMN "bands";
--> statement-breakpoint
ALTER TABLE "programs" DROP COLUMN "venue_plan_tiers";
--> statement-breakpoint
ALTER TABLE "client_rates" ADD CONSTRAINT "client_rates_agreement_listed" CHECK ("client_rates"."agreement" in ('Draft', 'Submitted', 'Agreed'));
--> statement-breakpoint
ALTER TABLE "expense_rows" ADD CONSTRAINT "expense_rows_basis_listed" CHECK ("expense_rows"."basis" in ('Estimated', 'Quoted', 'Signed'));
--> statement-breakpoint
ALTER TABLE "programs" ADD CONSTRAINT "programs_stage_listed" CHECK ("programs"."stage" in ('Pursuit', 'Awarded', 'Contracted'));
--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_tier_listed" CHECK ("quantity_rows"."tier" in ('Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual'));
--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_tier_listed" CHECK ("team_positions"."tier" in ('Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual'));

CREATE TABLE "team_one_time_rule_positions" (
	"rule_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	CONSTRAINT "team_one_time_rule_positions_rule_id_position_id_pk" PRIMARY KEY("rule_id","position_id")
);
--> statement-breakpoint
CREATE TABLE "team_workstreams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"workstream_id" uuid NOT NULL,
	"tier" text DEFAULT 'Allowance' NOT NULL,
	"revision" text,
	"tier_at" timestamp with time zone,
	"tier_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text,
	CONSTRAINT "team_workstreams_tier_listed" CHECK ("team_workstreams"."tier" in ('Allowance', 'Estimate', 'Submitted', 'Approved')),
	CONSTRAINT "team_workstreams_revision_listed" CHECK ("team_workstreams"."revision" is null or ("team_workstreams"."revision" in ('draft', 'submitted') and "team_workstreams"."tier" = 'Approved'))
);
--> statement-breakpoint
DROP INDEX "team_one_time_rules_name_live";--> statement-breakpoint
DROP INDEX "team_positions_code_live";--> statement-breakpoint
ALTER TABLE "client_commitments" ALTER COLUMN "line_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ALTER COLUMN "assumption_key" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "team_positions" ALTER COLUMN "area" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "team_positions" ALTER COLUMN "tier" SET DEFAULT 'Allowance';--> statement-breakpoint
ALTER TABLE "client_commitments" ADD COLUMN "team_id" uuid;--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD COLUMN "assumption_id" uuid;--> statement-breakpoint
ALTER TABLE "team_people" ADD COLUMN "moved_from_id" uuid;--> statement-breakpoint
ALTER TABLE "team_positions" ADD COLUMN "workstream_id" uuid;--> statement-breakpoint
ALTER TABLE "team_positions" ADD COLUMN "role_item_id" uuid;--> statement-breakpoint
ALTER TABLE "team_positions" ADD COLUMN "legacy_role_code" text;--> statement-breakpoint
ALTER TABLE "team_positions" ADD COLUMN "benefits_assumption_id" uuid;--> statement-breakpoint
ALTER TABLE "team_positions" ADD COLUMN "bonus_assumption_id" uuid;--> statement-breakpoint
ALTER TABLE "team_positions" ADD COLUMN "approved" jsonb;--> statement-breakpoint
-- Carry the team plan into links. Nothing is removed: each typed value stays in its column, read by nothing, and no figure moves.

-- Values outside their fixed lists take the list's plain value.
UPDATE "team_positions" SET "employment" = 'Employee' WHERE "employment" NOT IN ('Employee', 'Contractor');--> statement-breakpoint
UPDATE "team_people" SET "status" = 'Confirmed' WHERE "status" NOT IN ('Offer', 'Confirmed');--> statement-breakpoint
UPDATE "team_people" SET "end_reason" = 'End of role' WHERE "end_reason" <> '' AND "end_reason" NOT IN ('Resigned', 'Terminated', 'Moved', 'End of role');--> statement-breakpoint
UPDATE "team_one_time_rules" SET "basis" = 'Per person' WHERE "basis" NOT IN ('Salary %', 'Per person');--> statement-breakpoint
UPDATE "team_one_time_rules" SET "applies_to" = 'All' WHERE "applies_to" NOT IN ('Employees', 'Contractors', 'All', 'Positions');--> statement-breakpoint

-- Codes, names and people that differ only by capitals or end spaces: the later one gets " (2)", " (3)" and so on.
UPDATE "team_positions" p SET "code" = btrim(p."code") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("code")) ORDER BY "created_at", "id") AS "rn"
    FROM "team_positions" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = p."id" AND x."rn" > 1;--> statement-breakpoint
UPDATE "team_one_time_rules" r SET "name" = btrim(r."name") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("name")) ORDER BY "created_at", "id") AS "rn"
    FROM "team_one_time_rules" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = r."id" AND x."rn" > 1;--> statement-breakpoint
UPDATE "team_people" p SET "name" = btrim(p."name") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "position_id", lower(btrim("name")), "start_date" ORDER BY "created_at", "id") AS "rn"
    FROM "team_people" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = p."id" AND x."rn" > 1;--> statement-breakpoint

-- A workstream typed on a position that its program's list lacks joins the end of the list. A position with none gets "Unassigned".
INSERT INTO "reference_items" ("program_id", "list", "value", "sort_order")
  SELECT n."program_id", 'workstream', n."value",
    coalesce((SELECT max(r."sort_order") FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'workstream'), -1) + row_number() OVER (PARTITION BY n."program_id" ORDER BY n."value")
  FROM (
    SELECT "program_id", min(coalesce(nullif(btrim("area"), ''), 'Unassigned')) AS "value"
    FROM "team_positions" GROUP BY "program_id", lower(coalesce(nullif(btrim("area"), ''), 'Unassigned'))
  ) n
  WHERE NOT EXISTS (
    SELECT 1 FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'workstream' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(n."value")
  );--> statement-breakpoint
UPDATE "team_positions" p SET "workstream_id" = (
    SELECT r."id" FROM "reference_items" r
    WHERE r."program_id" = p."program_id" AND r."list" = 'workstream' AND r."deleted_at" IS NULL
      AND lower(btrim(r."value")) = lower(coalesce(nullif(btrim(p."area"), ''), 'Unassigned'))
    ORDER BY r."sort_order", r."id" LIMIT 1
  );--> statement-breakpoint
ALTER TABLE "team_positions" ALTER COLUMN "workstream_id" SET NOT NULL;--> statement-breakpoint

-- A charge-out role links to the catalog item with exactly its code, the way it was priced until now. A code that names no item is kept as text and earns nothing, as before.
UPDATE "team_positions" p SET "role_item_id" = i."id"
  FROM "catalog_items" i WHERE i."program_id" = p."program_id" AND i."deleted_at" IS NULL AND i."code" = p."role_code" AND p."role_code" <> '';--> statement-breakpoint
UPDATE "team_positions" SET "legacy_role_code" = "role_code" WHERE "role_code" <> '' AND "role_item_id" IS NULL;--> statement-breakpoint

-- A key that names one of the program's assumptions becomes a link to it; a key that names none is cleared.
UPDATE "team_positions" p SET "benefits_assumption_id" = d."id"
  FROM "assumption_defs" d WHERE d."program_id" = p."program_id" AND d."key" = p."benefits_assumption_key" AND p."benefits_assumption_key" <> '';--> statement-breakpoint
UPDATE "team_positions" p SET "bonus_assumption_id" = d."id"
  FROM "assumption_defs" d WHERE d."program_id" = p."program_id" AND d."key" = p."bonus_assumption_key" AND p."bonus_assumption_key" <> '';--> statement-breakpoint
UPDATE "team_one_time_rules" r SET "assumption_id" = d."id"
  FROM "assumption_defs" d WHERE d."program_id" = r."program_id" AND d."key" = r."assumption_key" AND r."assumption_key" <> '';--> statement-breakpoint

-- The positions a one-time cost picked become link rows. An id that names no position of the program is left out, as it was.
INSERT INTO "team_one_time_rule_positions" ("rule_id", "position_id")
  SELECT DISTINCT r."id", p."id"
  FROM "team_one_time_rules" r
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(r."position_ids") = 'array' THEN r."position_ids" ELSE '[]'::jsonb END) AS e("value")
    JOIN "team_positions" p ON p."id"::text = e."value" AND p."program_id" = r."program_id" AND p."deleted_at" IS NULL;--> statement-breakpoint

-- Replaces points at a live person, and one person is replaced once at most: the earliest replacement keeps the link.
UPDATE "team_people" p SET "replaces_id" = NULL
  WHERE p."replaces_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "team_people" o WHERE o."id" = p."replaces_id" AND o."program_id" = p."program_id" AND o."deleted_at" IS NULL
  );--> statement-breakpoint
UPDATE "team_people" p SET "replaces_id" = NULL
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "replaces_id" ORDER BY "start_date", "created_at", "id") AS "rn"
    FROM "team_people" WHERE "deleted_at" IS NULL AND "replaces_id" IS NOT NULL
  ) x WHERE x."id" = p."id" AND x."rn" > 1;--> statement-breakpoint

-- Each workstream with positions gets its team, at the least firm tier among its positions. Nothing was invoiced against a team, so Actual counts as Approved.
INSERT INTO "team_workstreams" ("program_id", "workstream_id", "tier")
  SELECT p."program_id", p."workstream_id",
    (ARRAY['Allowance', 'Estimate', 'Submitted', 'Approved'])[min(CASE p."tier" WHEN 'Allowance' THEN 1 WHEN 'Estimate' THEN 2 WHEN 'Submitted' THEN 3 ELSE 4 END)]
  FROM "team_positions" p WHERE p."deleted_at" IS NULL
  GROUP BY p."program_id", p."workstream_id";--> statement-breakpoint
ALTER TABLE "team_one_time_rule_positions" ADD CONSTRAINT "team_one_time_rule_positions_rule_id_team_one_time_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."team_one_time_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_rule_positions" ADD CONSTRAINT "team_one_time_rule_positions_position_id_team_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."team_positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_workstreams" ADD CONSTRAINT "team_workstreams_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_workstreams" ADD CONSTRAINT "team_workstreams_workstream_id_reference_items_id_fk" FOREIGN KEY ("workstream_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_workstreams" ADD CONSTRAINT "team_workstreams_tier_by_users_id_fk" FOREIGN KEY ("tier_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_workstreams" ADD CONSTRAINT "team_workstreams_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_workstreams" ADD CONSTRAINT "team_workstreams_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_workstreams" ADD CONSTRAINT "team_workstreams_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_one_time_rule_positions_position" ON "team_one_time_rule_positions" USING btree ("position_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_workstreams_one_live" ON "team_workstreams" USING btree ("program_id","workstream_id") WHERE "team_workstreams"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "client_commitments" ADD CONSTRAINT "client_commitments_team_id_team_workstreams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."team_workstreams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD CONSTRAINT "team_one_time_rules_assumption_id_assumption_defs_id_fk" FOREIGN KEY ("assumption_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_replaces_id_team_people_id_fk" FOREIGN KEY ("replaces_id") REFERENCES "public"."team_people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_moved_from_id_team_people_id_fk" FOREIGN KEY ("moved_from_id") REFERENCES "public"."team_people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_workstream_id_reference_items_id_fk" FOREIGN KEY ("workstream_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_role_item_id_catalog_items_id_fk" FOREIGN KEY ("role_item_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_benefits_assumption_id_assumption_defs_id_fk" FOREIGN KEY ("benefits_assumption_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_bonus_assumption_id_assumption_defs_id_fk" FOREIGN KEY ("bonus_assumption_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_commitments_team" ON "client_commitments" USING btree ("team_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_one_time_rules_name_key_live" ON "team_one_time_rules" USING btree ("program_id",lower(btrim("name"))) WHERE "team_one_time_rules"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "team_people_name_start_live" ON "team_people" USING btree ("position_id",lower(btrim("name")),"start_date") WHERE "team_people"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "team_people_replaces_live" ON "team_people" USING btree ("replaces_id") WHERE "team_people"."deleted_at" is null and "team_people"."replaces_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "team_people_moved_from_live" ON "team_people" USING btree ("moved_from_id") WHERE "team_people"."deleted_at" is null and "team_people"."moved_from_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "team_positions_code_key_live" ON "team_positions" USING btree ("program_id",lower(btrim("code"))) WHERE "team_positions"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "team_positions_workstream" ON "team_positions" USING btree ("workstream_id");--> statement-breakpoint
CREATE INDEX "team_positions_role_item" ON "team_positions" USING btree ("role_item_id");--> statement-breakpoint
ALTER TABLE "client_commitments" ADD CONSTRAINT "client_commitments_one_target" CHECK (("client_commitments"."line_id" is null) <> ("client_commitments"."team_id" is null));--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD CONSTRAINT "team_one_time_rules_basis_listed" CHECK ("team_one_time_rules"."basis" in ('Salary %', 'Per person'));--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD CONSTRAINT "team_one_time_rules_applies_listed" CHECK ("team_one_time_rules"."applies_to" in ('Employees', 'Contractors', 'All', 'Positions'));--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_status_listed" CHECK ("team_people"."status" in ('Offer', 'Confirmed'));--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_end_reason_listed" CHECK ("team_people"."end_reason" = '' or "team_people"."end_reason" in ('Resigned', 'Terminated', 'Moved', 'End of role'));--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_employment_listed" CHECK ("team_positions"."employment" in ('Employee', 'Contractor'));
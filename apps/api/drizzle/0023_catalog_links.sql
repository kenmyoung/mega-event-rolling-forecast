DROP INDEX "catalog_code_live";--> statement-breakpoint
DROP INDEX "mix_code_live";--> statement-breakpoint
DROP INDEX "suppliers_name_live";--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "discipline_id" uuid;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "unit_id" uuid;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "estimated_margin_id" uuid;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mix_profiles" ADD COLUMN "unit_id" uuid;--> statement-breakpoint
ALTER TABLE "mix_profiles" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "address" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_discipline_id_reference_items_id_fk" FOREIGN KEY ("discipline_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_unit_id_reference_items_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_estimated_margin_id_assumption_defs_id_fk" FOREIGN KEY ("estimated_margin_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_parent_id_catalog_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mix_profiles" ADD CONSTRAINT "mix_profiles_unit_id_reference_items_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Carry what each program has into the new links. Nothing is removed.

-- Values outside the fixed lists take the list's default, so the checks below hold.
UPDATE "catalog_items" SET "side" = 'Sell' WHERE "side" NOT IN ('Sell', 'Cost', 'Both');--> statement-breakpoint
UPDATE "catalog_items" SET "pricing" = 'Unit' WHERE "pricing" NOT IN ('Labor', 'Rental', 'Unit');--> statement-breakpoint
UPDATE "client_rates" SET "lifecycle" = 'Superseded' WHERE "lifecycle" NOT IN ('Active', 'Proposed', 'Superseded');--> statement-breakpoint
UPDATE "supplier_rates" SET "status" = 'Expired' WHERE "status" NOT IN ('Quoted', 'Signed', 'Expired');--> statement-breakpoint

-- Item codes that differ only by capitals or end spaces: the first keeps its code, a later one
-- gets a number after it, carried to the quantity rows and team positions that name it.
CREATE TEMPORARY TABLE "_recoded" AS
  SELECT "id", "program_id", "code" AS "old_code", btrim("code") || ' (' || "rn" || ')' AS "new_code"
  FROM (
    SELECT "id", "program_id", "code", row_number() OVER (PARTITION BY "program_id", lower(btrim("code")) ORDER BY "created_at", "id") AS "rn"
    FROM "catalog_items" WHERE "deleted_at" IS NULL
  ) x WHERE x."rn" > 1;--> statement-breakpoint
UPDATE "quantity_rows" q SET "code" = r."new_code" FROM "_recoded" r WHERE q."program_id" = r."program_id" AND q."code" = r."old_code";--> statement-breakpoint
UPDATE "team_positions" t SET "role_code" = r."new_code" FROM "_recoded" r WHERE t."program_id" = r."program_id" AND t."role_code" = r."old_code";--> statement-breakpoint
UPDATE "catalog_items" c SET "parent_code" = r."new_code" FROM "_recoded" r WHERE c."program_id" = r."program_id" AND c."parent_code" = r."old_code";--> statement-breakpoint
UPDATE "catalog_items" c SET "code" = r."new_code" FROM "_recoded" r WHERE c."id" = r."id";--> statement-breakpoint
DROP TABLE "_recoded";--> statement-breakpoint
-- The same for mixes and for supplier names.
UPDATE "mix_profiles" m SET "code" = btrim(m."code") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("code")) ORDER BY "created_at", "id") AS "rn"
    FROM "mix_profiles" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = m."id" AND x."rn" > 1;--> statement-breakpoint
UPDATE "suppliers" s SET "name" = btrim(s."name") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("name")) ORDER BY "created_at", "id") AS "rn"
    FROM "suppliers" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = s."id" AND x."rn" > 1;--> statement-breakpoint

-- A supplier keeps one live quote for an item: the newest. Earlier ones become Expired.
UPDATE "supplier_rates" r SET "status" = 'Expired', "version" = r."version" + 1, "updated_at" = now()
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "supplier_id", "item_id" ORDER BY "created_at" DESC, "id" DESC) AS "rn"
    FROM "supplier_rates" WHERE "deleted_at" IS NULL AND "status" <> 'Expired'
  ) x WHERE x."id" = r."id" AND x."rn" > 1;--> statement-breakpoint

-- A unit or discipline an item or mix names that its program's list lacks joins the end of the list.
INSERT INTO "reference_items" ("program_id", "list", "value", "sort_order")
  SELECT n."program_id", 'unit', n."value",
    coalesce((SELECT max(r."sort_order") FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'unit'), -1) + row_number() OVER (PARTITION BY n."program_id" ORDER BY n."value")
  FROM (
    SELECT u."program_id", min(btrim(u."unit")) AS "value"
    FROM (SELECT "program_id", "unit" FROM "catalog_items" UNION ALL SELECT "program_id", "unit" FROM "mix_profiles") u
    WHERE btrim(u."unit") <> ''
    GROUP BY u."program_id", lower(btrim(u."unit"))
  ) n
  WHERE NOT EXISTS (
    SELECT 1 FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'unit' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(n."value")
  );--> statement-breakpoint
INSERT INTO "reference_items" ("program_id", "list", "value", "sort_order")
  SELECT n."program_id", 'discipline', n."value",
    coalesce((SELECT max(r."sort_order") FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'discipline'), -1) + row_number() OVER (PARTITION BY n."program_id" ORDER BY n."value")
  FROM (
    SELECT "program_id", min(btrim("discipline")) AS "value"
    FROM "catalog_items"
    WHERE btrim("discipline") <> ''
    GROUP BY "program_id", lower(btrim("discipline"))
  ) n
  WHERE NOT EXISTS (
    SELECT 1 FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'discipline' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(n."value")
  );--> statement-breakpoint
UPDATE "catalog_items" c SET "unit_id" = r."id" FROM "reference_items" r
  WHERE r."program_id" = c."program_id" AND r."list" = 'unit' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(btrim(c."unit")) AND btrim(c."unit") <> '';--> statement-breakpoint
UPDATE "catalog_items" c SET "discipline_id" = r."id" FROM "reference_items" r
  WHERE r."program_id" = c."program_id" AND r."list" = 'discipline' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(btrim(c."discipline")) AND btrim(c."discipline") <> '';--> statement-breakpoint
UPDATE "mix_profiles" m SET "unit_id" = r."id" FROM "reference_items" r
  WHERE r."program_id" = m."program_id" AND r."list" = 'unit' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(btrim(m."unit")) AND btrim(m."unit") <> '';--> statement-breakpoint

-- The margin an item names by key, and the parent a variant names by code, become links.
UPDATE "catalog_items" c SET "estimated_margin_id" = d."id" FROM "assumption_defs" d
  WHERE d."program_id" = c."program_id" AND d."key" = c."fallback_margin_key" AND c."fallback_margin_key" <> '';--> statement-breakpoint
UPDATE "catalog_items" c SET "parent_id" = p."id" FROM "catalog_items" p
  WHERE p."program_id" = c."program_id" AND p."code" = c."parent_code" AND p."deleted_at" IS NULL AND p."id" <> c."id" AND c."parent_code" <> '';--> statement-breakpoint
-- An item with no description takes its code, so every item says what it is.
UPDATE "catalog_items" SET "description" = "code" WHERE btrim("description") = '';--> statement-breakpoint
CREATE INDEX "catalog_parent" ON "catalog_items" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_rates_one_live" ON "supplier_rates" USING btree ("supplier_id","item_id") WHERE "supplier_rates"."status" <> 'Expired' and "supplier_rates"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_code_live" ON "catalog_items" USING btree ("program_id",lower(btrim("code"))) WHERE "catalog_items"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "mix_code_live" ON "mix_profiles" USING btree ("program_id",lower(btrim("code"))) WHERE "mix_profiles"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_name_live" ON "suppliers" USING btree ("program_id",lower(btrim("name"))) WHERE "suppliers"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "catalog_items" DROP COLUMN "discipline";--> statement-breakpoint
ALTER TABLE "catalog_items" DROP COLUMN "unit";--> statement-breakpoint
ALTER TABLE "catalog_items" DROP COLUMN "fallback_margin_key";--> statement-breakpoint
ALTER TABLE "catalog_items" DROP COLUMN "parent_code";--> statement-breakpoint
ALTER TABLE "mix_profiles" DROP COLUMN "unit";--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_side_listed" CHECK ("catalog_items"."side" in ('Sell', 'Cost', 'Both'));--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_pricing_listed" CHECK ("catalog_items"."pricing" in ('Labor', 'Rental', 'Unit'));--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_not_own_parent" CHECK ("catalog_items"."parent_id" is null or "catalog_items"."parent_id" <> "catalog_items"."id");--> statement-breakpoint
ALTER TABLE "client_rates" ADD CONSTRAINT "client_rates_lifecycle_listed" CHECK ("client_rates"."lifecycle" in ('Active', 'Proposed', 'Superseded'));--> statement-breakpoint
ALTER TABLE "supplier_rates" ADD CONSTRAINT "supplier_rates_status_listed" CHECK ("supplier_rates"."status" in ('Quoted', 'Signed', 'Expired'));
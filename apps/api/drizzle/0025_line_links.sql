ALTER TABLE "quantity_rows" DROP CONSTRAINT "quantity_rows_labor_shift";--> statement-breakpoint
ALTER TABLE "quantity_rows" DROP CONSTRAINT "quantity_rows_labor_window";--> statement-breakpoint
DROP INDEX "forecast_lines_code_live";--> statement-breakpoint
ALTER TABLE "expense_rows" ADD COLUMN "unit_id" uuid;--> statement-breakpoint
ALTER TABLE "expense_rows" ADD COLUMN "unit_cost_assumption_id" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "workstream_id" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "revenue_category_id" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "expense_category_id" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "revenue_assumption_id" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "margin_assumption_id" uuid;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "item_id" uuid;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "mix_id" uuid;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "legacy_code" text;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "phase_id" uuid;--> statement-breakpoint
ALTER TABLE "expense_rows" ADD CONSTRAINT "expense_rows_unit_id_reference_items_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_rows" ADD CONSTRAINT "expense_rows_unit_cost_assumption_id_assumption_defs_id_fk" FOREIGN KEY ("unit_cost_assumption_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_workstream_id_reference_items_id_fk" FOREIGN KEY ("workstream_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_revenue_category_id_reference_items_id_fk" FOREIGN KEY ("revenue_category_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_expense_category_id_reference_items_id_fk" FOREIGN KEY ("expense_category_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_revenue_assumption_id_assumption_defs_id_fk" FOREIGN KEY ("revenue_assumption_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_margin_assumption_id_assumption_defs_id_fk" FOREIGN KEY ("margin_assumption_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_item_id_catalog_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_mix_id_mix_profiles_id_fk" FOREIGN KEY ("mix_id") REFERENCES "public"."mix_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_phase_id_reference_items_id_fk" FOREIGN KEY ("phase_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Carry what each program has into the new links. Nothing is removed.

-- A commercial model outside the fixed list becomes Rate card, so the check below holds.
UPDATE "forecast_lines" SET "model" = 'Rate card' WHERE "model" NOT IN ('Rate card', 'Fixed', 'Expense');--> statement-breakpoint
-- Line codes that differ only by capitals or end spaces: the first keeps its own, a later one gets a number after it.
UPDATE "forecast_lines" l SET "code" = btrim(l."code") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("code")) ORDER BY "created_at", "id") AS "rn"
    FROM "forecast_lines" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = l."id" AND x."rn" > 1;--> statement-breakpoint
-- Every name a line, a labor row or a cost row holds that its program's list lacks joins the end of that list.
-- An Expense line's category is an Expense category; any other line's is a Revenue category. A line with none gets "Unassigned".
CREATE TEMPORARY TABLE "_names" AS
  SELECT "program_id", 'workstream' AS "list", coalesce(nullif(btrim("workstream"), ''), 'Unassigned') AS "value" FROM "forecast_lines"
  UNION ALL
  SELECT "program_id", CASE WHEN "model" = 'Expense' THEN 'expense_category' ELSE 'revenue_category' END, coalesce(nullif(btrim("category"), ''), 'Unassigned') FROM "forecast_lines"
  UNION ALL
  SELECT "program_id", 'unit', btrim("unit") FROM "expense_rows" WHERE btrim("unit") <> ''
  UNION ALL
  SELECT "program_id", 'phase', btrim("phase") FROM "quantity_rows" WHERE "discipline" = 'labor' AND "window_id" IS NULL AND btrim("phase") <> '';--> statement-breakpoint
INSERT INTO "reference_items" ("program_id", "list", "value", "sort_order")
  SELECT n."program_id", n."list", n."value",
    coalesce((SELECT max(r."sort_order") FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = n."list"), -1) + row_number() OVER (PARTITION BY n."program_id", n."list" ORDER BY n."value")
  FROM (
    SELECT "program_id", "list", min("value") AS "value" FROM "_names" GROUP BY "program_id", "list", lower("value")
  ) n
  WHERE NOT EXISTS (
    SELECT 1 FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = n."list" AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(n."value")
  );--> statement-breakpoint
DROP TABLE "_names";--> statement-breakpoint
-- Each line links to its workstream and its category.
UPDATE "forecast_lines" l SET "workstream_id" = (
    SELECT r."id" FROM "reference_items" r
    WHERE r."program_id" = l."program_id" AND r."list" = 'workstream' AND r."deleted_at" IS NULL
      AND lower(btrim(r."value")) = lower(coalesce(nullif(btrim(l."workstream"), ''), 'Unassigned'))
    ORDER BY r."sort_order", r."id" LIMIT 1
  );--> statement-breakpoint
UPDATE "forecast_lines" l SET "revenue_category_id" = (
    SELECT r."id" FROM "reference_items" r
    WHERE r."program_id" = l."program_id" AND r."list" = 'revenue_category' AND r."deleted_at" IS NULL
      AND lower(btrim(r."value")) = lower(coalesce(nullif(btrim(l."category"), ''), 'Unassigned'))
    ORDER BY r."sort_order", r."id" LIMIT 1
  ) WHERE l."model" <> 'Expense';--> statement-breakpoint
UPDATE "forecast_lines" l SET "expense_category_id" = (
    SELECT r."id" FROM "reference_items" r
    WHERE r."program_id" = l."program_id" AND r."list" = 'expense_category' AND r."deleted_at" IS NULL
      AND lower(btrim(r."value")) = lower(coalesce(nullif(btrim(l."category"), ''), 'Unassigned'))
    ORDER BY r."sort_order", r."id" LIMIT 1
  ) WHERE l."model" = 'Expense';--> statement-breakpoint
-- An owner typed as the name of someone on the program's team becomes a link to that person; any other owner is left empty.
UPDATE "forecast_lines" l SET "owner_id" = (
    SELECT u."id" FROM "program_members" m JOIN "users" u ON u."id" = m."user_id"
    WHERE m."program_id" = l."program_id" AND lower(btrim(u."display_name")) = lower(btrim(l."owner"))
    ORDER BY u."id" LIMIT 1
  ) WHERE btrim(l."owner") <> '';--> statement-breakpoint
-- A key that names one of the program's assumptions becomes a link to it; a key that names none is cleared.
UPDATE "forecast_lines" l SET "revenue_assumption_id" = d."id"
  FROM "assumption_defs" d WHERE d."program_id" = l."program_id" AND d."key" = l."revenue_assumption_key" AND l."revenue_assumption_key" <> '';--> statement-breakpoint
UPDATE "forecast_lines" l SET "margin_assumption_id" = d."id"
  FROM "assumption_defs" d WHERE d."program_id" = l."program_id" AND d."key" = l."margin_assumption_key" AND l."margin_assumption_key" <> '';--> statement-breakpoint
UPDATE "expense_rows" e SET "unit_cost_assumption_id" = d."id"
  FROM "assumption_defs" d WHERE d."program_id" = e."program_id" AND d."key" = e."unit_cost_assumption_key" AND e."unit_cost_assumption_key" <> '';--> statement-breakpoint
-- A cost row whose key named no assumption was costed at nothing. It keeps that: its typed unit cost, unused until now, is set to zero.
UPDATE "expense_rows" SET "unit_cost" = 0 WHERE "unit_cost_assumption_key" <> '' AND "unit_cost_assumption_id" IS NULL;--> statement-breakpoint
UPDATE "expense_rows" e SET "unit_id" = (
    SELECT r."id" FROM "reference_items" r
    WHERE r."program_id" = e."program_id" AND r."list" = 'unit' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(btrim(e."unit"))
    ORDER BY r."sort_order", r."id" LIMIT 1
  ) WHERE btrim(e."unit") <> '';--> statement-breakpoint
-- Each quantity row links to the catalog item with exactly its code, the way rows were priced until now.
-- A print row whose code is a mix links to the mix. A row whose code matches neither keeps the code as text and stays unpriced.
UPDATE "quantity_rows" q SET "item_id" = i."id"
  FROM "catalog_items" i WHERE i."program_id" = q."program_id" AND i."deleted_at" IS NULL AND i."code" = q."code";--> statement-breakpoint
UPDATE "quantity_rows" q SET "mix_id" = m."id"
  FROM "mix_profiles" m WHERE q."item_id" IS NULL AND q."discipline" = 'print' AND m."program_id" = q."program_id" AND m."deleted_at" IS NULL AND m."code" = q."code";--> statement-breakpoint
UPDATE "quantity_rows" SET "legacy_code" = "code" WHERE "item_id" IS NULL AND "mix_id" IS NULL;--> statement-breakpoint
-- From here a row takes its shape from its item's pricing model. An item priced per unit that labor rows use becomes a Labor item, so those rows stay labor rows.
UPDATE "catalog_items" i SET "pricing" = 'Labor'
  WHERE i."pricing" = 'Unit' AND EXISTS (SELECT 1 FROM "quantity_rows" q WHERE q."item_id" = i."id" AND q."discipline" = 'labor' AND q."deleted_at" IS NULL);--> statement-breakpoint
-- Only a labor row has a shift.
UPDATE "quantity_rows" SET "shift_id" = NULL WHERE "discipline" <> 'labor';--> statement-breakpoint
-- A row whose old type does not fit its item takes the item's shape, keeping the quantity it was charged on where the two shapes allow it.
-- Equipment priced per unit, and equipment with no item: a plain quantity of its units.
UPDATE "quantity_rows" q SET "quantity" = q."count", "count" = NULL, "days" = NULL, "daily" = NULL
  WHERE q."discipline" = 'equipment'
    AND (q."item_id" IS NULL OR EXISTS (SELECT 1 FROM "catalog_items" i WHERE i."id" = q."item_id" AND i."pricing" = 'Unit'));--> statement-breakpoint
-- A labor row on an item priced per unit (one that was not made a Labor item above, or a mix): a plain quantity of its crew-days.
UPDATE "quantity_rows" q SET "quantity" = coalesce(q."count", 0) * coalesce(q."days", 0), "count" = NULL, "days" = NULL, "daily" = NULL, "shift_id" = NULL, "window_id" = NULL
  WHERE q."discipline" = 'labor' AND EXISTS (SELECT 1 FROM "catalog_items" i WHERE i."id" = q."item_id" AND i."pricing" = 'Unit');--> statement-breakpoint
-- A labor row on a Rental item: its crew becomes the units, for its days.
UPDATE "quantity_rows" q SET "shift_id" = NULL, "window_id" = NULL, "daily" = NULL
  WHERE q."discipline" = 'labor' AND EXISTS (SELECT 1 FROM "catalog_items" i WHERE i."id" = q."item_id" AND i."pricing" = 'Rental');--> statement-breakpoint
-- A print row on a Rental item: its quantity becomes the units, for one day.
UPDATE "quantity_rows" q SET "count" = q."quantity", "days" = 1, "quantity" = NULL
  WHERE q."discipline" = 'print' AND EXISTS (SELECT 1 FROM "catalog_items" i WHERE i."id" = q."item_id" AND i."pricing" = 'Rental');--> statement-breakpoint
-- A print or equipment row on a Labor item: its quantity or units become the crew, for one day on the standard shift.
UPDATE "quantity_rows" q SET "count" = CASE WHEN q."discipline" = 'print' THEN q."quantity" ELSE q."count" END, "days" = 1, "quantity" = NULL, "daily" = NULL,
    "shift_id" = (SELECT s."id" FROM "shifts" s WHERE s."program_id" = q."program_id" AND s."standard" AND s."deleted_at" IS NULL ORDER BY s."id" LIMIT 1)
  WHERE q."discipline" IN ('print', 'equipment') AND EXISTS (SELECT 1 FROM "catalog_items" i WHERE i."id" = q."item_id" AND i."pricing" = 'Labor');--> statement-breakpoint
-- A labor row with no window links to its phase. A row on a window has no phase of its own: it shows its window's.
UPDATE "quantity_rows" q SET "phase_id" = (
    SELECT r."id" FROM "reference_items" r
    WHERE r."program_id" = q."program_id" AND r."list" = 'phase' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(btrim(q."phase"))
    ORDER BY r."sort_order", r."id" LIMIT 1
  ) WHERE q."discipline" = 'labor' AND q."shift_id" IS NOT NULL AND q."window_id" IS NULL AND btrim(q."phase") <> '';--> statement-breakpoint
ALTER TABLE "forecast_lines" ALTER COLUMN "workstream_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "forecast_lines_workstream" ON "forecast_lines" USING btree ("workstream_id");--> statement-breakpoint
CREATE INDEX "quantity_rows_item" ON "quantity_rows" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "quantity_rows_mix" ON "quantity_rows" USING btree ("mix_id");--> statement-breakpoint
CREATE UNIQUE INDEX "forecast_lines_code_live" ON "forecast_lines" USING btree ("program_id",lower(btrim("code"))) WHERE "forecast_lines"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "expense_rows" DROP COLUMN "unit";--> statement-breakpoint
ALTER TABLE "expense_rows" DROP COLUMN "unit_cost_assumption_key";--> statement-breakpoint
ALTER TABLE "forecast_lines" DROP COLUMN "workstream";--> statement-breakpoint
ALTER TABLE "forecast_lines" DROP COLUMN "category";--> statement-breakpoint
ALTER TABLE "forecast_lines" DROP COLUMN "subcategory";--> statement-breakpoint
ALTER TABLE "forecast_lines" DROP COLUMN "owner";--> statement-breakpoint
ALTER TABLE "forecast_lines" DROP COLUMN "revenue_assumption_key";--> statement-breakpoint
ALTER TABLE "forecast_lines" DROP COLUMN "margin_assumption_key";--> statement-breakpoint
ALTER TABLE "quantity_rows" DROP COLUMN "discipline";--> statement-breakpoint
ALTER TABLE "quantity_rows" DROP COLUMN "code";--> statement-breakpoint
ALTER TABLE "quantity_rows" DROP COLUMN "phase";--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_model_listed" CHECK ("forecast_lines"."model" in ('Rate card', 'Fixed', 'Expense'));--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_category_fits" CHECK (("forecast_lines"."model" = 'Expense' and "forecast_lines"."revenue_category_id" is null and "forecast_lines"."expense_category_id" is not null) or ("forecast_lines"."model" <> 'Expense' and "forecast_lines"."revenue_category_id" is not null));--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_one_target" CHECK (("quantity_rows"."item_id" is not null)::int + ("quantity_rows"."mix_id" is not null)::int + ("quantity_rows"."legacy_code" is not null)::int = 1);--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_window_phase" CHECK ("quantity_rows"."window_id" is null or "quantity_rows"."phase_id" is null);--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_labor_window" CHECK ("quantity_rows"."shift_id" is not null or ("quantity_rows"."window_id" is null and "quantity_rows"."phase_id" is null));
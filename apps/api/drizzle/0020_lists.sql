-- Pass 2 of the data integrity plan: program lists.
-- Categories become Revenue categories (Expense categories start empty),
-- Labor phases become Phases, Subcategories are removed, and names are
-- unique ignoring capitals. No row is removed: what goes is marked deleted.
DROP INDEX "reference_live";--> statement-breakpoint
ALTER TABLE "reference_items" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
UPDATE "reference_items" SET "value" = btrim("value") WHERE "value" <> btrim("value");--> statement-breakpoint
UPDATE "reference_items" SET "list" = 'revenue_category' WHERE "list" = 'category';--> statement-breakpoint
UPDATE "reference_items" SET "list" = 'phase' WHERE "list" = 'labor_phase';--> statement-breakpoint
UPDATE "reference_items" SET "deleted_at" = now(), "delete_reason" = 'The Subcategories list was removed', "version" = "version" + 1 WHERE "list" = 'subcategory' AND "deleted_at" IS NULL;--> statement-breakpoint
-- A list that is not one of the seven can only have come from outside the app: keep the row, deleted.
UPDATE "reference_items" SET "deleted_at" = now(), "delete_reason" = 'Not a list the app has: ' || "list", "list" = 'subcategory', "version" = "version" + 1
  WHERE "list" NOT IN ('workstream', 'revenue_category', 'expense_category', 'unit', 'phase', 'discipline', 'cluster', 'subcategory');--> statement-breakpoint
-- Names that differ only by capitals: the first in the list's order stays, the rest are marked deleted.
UPDATE "reference_items" r SET "deleted_at" = now(), "delete_reason" = 'Same name as another value in the list', "version" = r."version" + 1
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", "list", lower("value") ORDER BY "sort_order", "created_at", "id") AS n
    FROM "reference_items" WHERE "deleted_at" IS NULL
  ) d
  WHERE d."id" = r."id" AND d.n > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "reference_live" ON "reference_items" USING btree ("program_id","list",lower(btrim("value"))) WHERE "reference_items"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "reference_items" ADD CONSTRAINT "reference_items_list_known" CHECK ("reference_items"."list" in ('workstream', 'revenue_category', 'expense_category', 'unit', 'phase', 'discipline', 'cluster') or ("reference_items"."list" = 'subcategory' and "reference_items"."deleted_at" is not null));

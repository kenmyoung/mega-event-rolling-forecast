ALTER TABLE "catalog_items" ADD COLUMN "pricing" text DEFAULT 'Unit' NOT NULL;--> statement-breakpoint
ALTER TABLE "client_rates" ADD COLUMN "rental" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_rates" ADD COLUMN "rental" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Give existing items the pricing model that keeps today's numbers: the
-- legacy 'machine-day' unit was billed by the day, so it becomes Rental; items
-- that price labor (on labor rows or team positions, or with day prices) become
-- Labor; everything else stays Unit.
UPDATE "catalog_items" SET "pricing" = 'Rental' WHERE "unit" = 'machine-day';--> statement-breakpoint
UPDATE "catalog_items" ci SET "pricing" = 'Labor'
WHERE ci."pricing" = 'Unit' AND (
  EXISTS (SELECT 1 FROM "quantity_rows" q WHERE q."program_id" = ci."program_id" AND q."code" = ci."code" AND q."discipline" = 'labor')
  OR EXISTS (SELECT 1 FROM "team_positions" t WHERE t."program_id" = ci."program_id" AND t."role_code" = ci."code")
  OR EXISTS (SELECT 1 FROM "client_rates" c WHERE c."item_id" = ci."id" AND c."day_prices" <> '{}'::jsonb)
  OR EXISTS (SELECT 1 FROM "supplier_rates" s WHERE s."item_id" = ci."id" AND s."day_prices" <> '{}'::jsonb)
);

ALTER TABLE "client_commitments" ALTER COLUMN "type" SET DEFAULT 'Invoice';--> statement-breakpoint
ALTER TABLE "quantity_rows" ALTER COLUMN "tier" SET DEFAULT 'Allowance';--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "tier" text DEFAULT 'Allowance' NOT NULL;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "revision" text;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "tier_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "tier_by" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "amount" numeric;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD COLUMN "approved_amount" numeric;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "held" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "held_from" uuid;--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_tier_by_users_id_fk" FOREIGN KEY ("tier_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_held_from_quantity_rows_id_fk" FOREIGN KEY ("held_from") REFERENCES "public"."quantity_rows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Carry what each program has into the line maturity model. Nothing is removed.

-- A Fixed line's fixed contract, with its approved change orders, becomes the line's amount, and the line is Approved.
UPDATE "forecast_lines" l SET "amount" = c."total", "tier" = 'Approved'
  FROM (
    SELECT "line_id", sum("amount") AS "total" FROM "client_commitments"
    WHERE "deleted_at" IS NULL AND "type" IN ('Fixed Contract', 'CO Approved') GROUP BY "line_id"
  ) c
  WHERE c."line_id" = l."id" AND l."model" = 'Fixed' AND l."deleted_at" IS NULL AND c."total" > 0;--> statement-breakpoint
-- A rate-card line that has quantity rows was counting them already, so its estimate is ready.
-- At a venue with a plan the line is where the plan is: Approved when signed off, Submitted when with the client, else Estimate.
UPDATE "forecast_lines" l SET "tier" = CASE v."plan_status" WHEN 'signed_off' THEN 'Approved' WHEN 'submitted' THEN 'Submitted' ELSE 'Estimate' END
  FROM "venues" v
  WHERE v."id" = l."venue_id" AND NOT v."is_shared" AND l."model" = 'Rate card' AND l."deleted_at" IS NULL
    AND EXISTS (SELECT 1 FROM "quantity_rows" q WHERE q."line_id" = l."id" AND q."deleted_at" IS NULL);--> statement-breakpoint
-- At the program-wide venue, which has no plan, the line takes the least firm tier among its rows: never below Estimate, and Actual counts as Approved.
UPDATE "forecast_lines" l SET "tier" = CASE x."least" WHEN 3 THEN 'Approved' WHEN 2 THEN 'Submitted' ELSE 'Estimate' END
  FROM (
    SELECT q."line_id", min(CASE q."tier" WHEN 'Actual' THEN 3 WHEN 'Approved' THEN 3 WHEN 'Submitted' THEN 2 ELSE 1 END) AS "least"
    FROM "quantity_rows" q WHERE q."deleted_at" IS NULL GROUP BY q."line_id"
  ) x, "venues" v
  WHERE x."line_id" = l."id" AND v."id" = l."venue_id" AND v."is_shared" AND l."model" = 'Rate card' AND l."deleted_at" IS NULL;--> statement-breakpoint
-- Client budgets, contracts and change orders are no longer recorded. They are kept as removed rows, with the reason, and can be read in the database.
UPDATE "client_commitments" SET "deleted_at" = now(), "delete_reason" = 'Retired with line maturity: the only client record is an invoice.'
  WHERE "deleted_at" IS NULL AND "type" <> 'Invoice';--> statement-breakpoint
ALTER TABLE "client_commitments" ADD CONSTRAINT "client_commitments_invoice_only" CHECK ("client_commitments"."type" = 'Invoice' or "client_commitments"."deleted_at" is not null);--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_tier_listed" CHECK ("forecast_lines"."tier" in ('Allowance', 'Estimate', 'Submitted', 'Approved'));--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_revision_listed" CHECK ("forecast_lines"."revision" is null or ("forecast_lines"."revision" in ('draft', 'submitted') and "forecast_lines"."tier" = 'Approved'));--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_expense_no_tier" CHECK ("forecast_lines"."model" <> 'Expense' or "forecast_lines"."tier" = 'Allowance');--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_amount_fixed" CHECK ("forecast_lines"."amount" is null or "forecast_lines"."model" = 'Fixed');--> statement-breakpoint
ALTER TABLE "forecast_lines" ADD CONSTRAINT "forecast_lines_approved_amount_revision" CHECK ("forecast_lines"."approved_amount" is null or "forecast_lines"."revision" is not null);
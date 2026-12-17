-- Pass 10: imports, snapshots and the final guards. A backup is taken before this runs.
-- The retired revenue commitment tiers: their stored percentages were read by nothing.
DELETE FROM "tier_bands" WHERE "list" = 'revenueCommitment';
--> statement-breakpoint
ALTER TABLE "tier_bands" DROP CONSTRAINT "tier_bands_tier_listed";
--> statement-breakpoint
ALTER TABLE "tier_bands" ADD CONSTRAINT "tier_bands_tier_listed" CHECK (("tier_bands"."list" = 'quantity' and "tier_bands"."tier" in ('Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual')) or ("tier_bands"."list" = 'clientRate' and "tier_bands"."tier" in ('Draft', 'Submitted', 'Agreed')) or ("tier_bands"."list" = 'supplierRate' and "tier_bands"."tier" in ('Estimated', 'Quoted', 'Signed')) or ("tier_bands"."list" = 'costCommitment' and "tier_bands"."tier" in ('Margin assumption', 'PO issued', 'Invoiced')));
--> statement-breakpoint
-- Columns read by nothing since passes 7 to 9, and the checks that went with them.
ALTER TABLE "quantity_rows" DROP CONSTRAINT "quantity_rows_tier_listed";
--> statement-breakpoint
ALTER TABLE "team_positions" DROP CONSTRAINT "team_positions_tier_listed";
--> statement-breakpoint
ALTER TABLE "purchase_orders" DROP COLUMN "supplier";
--> statement-breakpoint
ALTER TABLE "quantity_rows" DROP COLUMN "tier";
--> statement-breakpoint
ALTER TABLE "risks" DROP COLUMN "owner";
--> statement-breakpoint
ALTER TABLE "supplier_rates" DROP COLUMN "share";
--> statement-breakpoint
ALTER TABLE "team_one_time_rules" DROP COLUMN "assumption_key";
--> statement-breakpoint
ALTER TABLE "team_one_time_rules" DROP COLUMN "position_ids";
--> statement-breakpoint
ALTER TABLE "team_positions" DROP COLUMN "area";
--> statement-breakpoint
ALTER TABLE "team_positions" DROP COLUMN "role_code";
--> statement-breakpoint
ALTER TABLE "team_positions" DROP COLUMN "tier";
--> statement-breakpoint
ALTER TABLE "team_positions" DROP COLUMN "benefits_assumption_key";
--> statement-breakpoint
ALTER TABLE "team_positions" DROP COLUMN "bonus_assumption_key";
--> statement-breakpoint
-- New snapshots keep each line's workstream and venue as links.
ALTER TABLE "snapshots" ADD COLUMN "links" jsonb;
--> statement-breakpoint
-- Import kind and status and snapshot kind are system lists. Snapshots cannot be changed, so a row from before
-- that breaks a check is kept: the check holds every new row, and is validated once no row breaks it (pnpm db:check lists any).
ALTER TABLE "imports" ADD CONSTRAINT "imports_kind_listed" CHECK ("imports"."kind" in ('rate_card', 'purchase_orders', 'supplier_invoices', 'client_commitments', 'expense_rows', 'one_time_costs')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_status_listed" CHECK ("imports"."status" in ('uploaded', 'previewed', 'committed', 'discarded')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_kind_listed" CHECK ("snapshots"."kind" in ('manual', 'month_end')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_period_month" CHECK ("snapshots"."kind" <> 'month_end' or ("snapshots"."period" is not null and "snapshots"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')) NOT VALID;
--> statement-breakpoint
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conrelid::regclass::text AS tbl, conname FROM pg_constraint
    WHERE conname IN ('imports_kind_listed', 'imports_status_listed', 'snapshots_kind_listed', 'snapshots_period_month') AND NOT convalidated
  LOOP
    BEGIN
      EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', c.tbl, c.conname);
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE 'Kept % unvalidated: rows from before break it', c.conname;
    END;
  END LOOP;
END $$;

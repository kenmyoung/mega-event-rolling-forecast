ALTER TABLE "client_rates" ADD COLUMN "day_prices" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "day_rates" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "shift" text DEFAULT 'Day' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_rates" ADD COLUMN "day_prices" jsonb DEFAULT '{}'::jsonb NOT NULL;
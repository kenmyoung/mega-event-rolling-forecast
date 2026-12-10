ALTER TABLE "programs" ADD COLUMN "venue_plan_tiers" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "plan_status" text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "plan_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "plan_status_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "plan_status_by" uuid;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_plan_status_by_users_id_fk" FOREIGN KEY ("plan_status_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
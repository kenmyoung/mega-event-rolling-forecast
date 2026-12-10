CREATE TABLE "team_actuals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"month" text NOT NULL,
	"days" numeric(12, 3) DEFAULT '0' NOT NULL,
	"cost" numeric(18, 2) NOT NULL,
	"source" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text
);
--> statement-breakpoint
CREATE TABLE "team_positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"code" text NOT NULL,
	"area" text NOT NULL,
	"title" text NOT NULL,
	"employment" text DEFAULT 'Employee' NOT NULL,
	"role_code" text DEFAULT '' NOT NULL,
	"tier" text NOT NULL,
	"annual_salary" numeric(18, 2) DEFAULT '0' NOT NULL,
	"day_cost" numeric(18, 2) DEFAULT '0' NOT NULL,
	"benefits_assumption_key" text DEFAULT '' NOT NULL,
	"bonus_assumption_key" text DEFAULT '' NOT NULL,
	"bonus_month" text,
	"charged_share" numeric(9, 6) DEFAULT '1' NOT NULL,
	"uncharged_windows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"weeks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text
);
--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "team_days_per_week" numeric(6, 3) DEFAULT '5' NOT NULL;--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "team_working_days_per_year" numeric(6, 2) DEFAULT '260' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_actuals" ADD CONSTRAINT "team_actuals_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_actuals" ADD CONSTRAINT "team_actuals_position_id_team_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."team_positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_actuals" ADD CONSTRAINT "team_actuals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_actuals" ADD CONSTRAINT "team_actuals_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_actuals" ADD CONSTRAINT "team_actuals_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_positions" ADD CONSTRAINT "team_positions_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_actuals_month_live" ON "team_actuals" USING btree ("position_id","month") WHERE "team_actuals"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "team_actuals_program" ON "team_actuals" USING btree ("program_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_positions_code_live" ON "team_positions" USING btree ("program_id","code") WHERE "team_positions"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "team_positions_program" ON "team_positions" USING btree ("program_id");
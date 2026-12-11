CREATE TABLE "team_people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'Confirmed' NOT NULL,
	"start_date" text NOT NULL,
	"end_date" text,
	"annual_salary" numeric(18, 2) DEFAULT '0' NOT NULL,
	"day_cost" numeric(18, 2) DEFAULT '0' NOT NULL,
	"benefits" numeric(9, 6),
	"end_reason" text DEFAULT '' NOT NULL,
	"keep_bonus" boolean,
	"replaces_id" uuid,
	"note" text DEFAULT '' NOT NULL,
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
DROP INDEX "team_actuals_month_live";--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "team_time_to_fill_weeks" numeric(6, 2) DEFAULT '4' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_actuals" ADD COLUMN "person_id" uuid;--> statement-breakpoint
ALTER TABLE "team_positions" ADD COLUMN "open_seats_from" text;--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_position_id_team_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."team_positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_people" ADD CONSTRAINT "team_people_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_people_program" ON "team_people" USING btree ("program_id");--> statement-breakpoint
CREATE INDEX "team_people_position" ON "team_people" USING btree ("position_id");--> statement-breakpoint
ALTER TABLE "team_actuals" ADD CONSTRAINT "team_actuals_person_id_team_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."team_people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_actuals_person_month_live" ON "team_actuals" USING btree ("person_id","month") WHERE "team_actuals"."deleted_at" is null and "team_actuals"."person_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "team_actuals_month_live" ON "team_actuals" USING btree ("position_id","month") WHERE "team_actuals"."deleted_at" is null and "team_actuals"."person_id" is null;
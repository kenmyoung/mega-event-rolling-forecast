CREATE TABLE "team_one_time_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"amount" numeric(18, 2),
	"actual" numeric(18, 2),
	"actual_month" text,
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
CREATE TABLE "team_one_time_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"name" text NOT NULL,
	"basis" text NOT NULL,
	"assumption_key" text NOT NULL,
	"offset_months" integer DEFAULT 0 NOT NULL,
	"spread_months" integer DEFAULT 1 NOT NULL,
	"applies_to" text DEFAULT 'All' NOT NULL,
	"position_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"every_new_person" boolean DEFAULT true NOT NULL,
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
ALTER TABLE "team_people" ADD COLUMN "fte" numeric(5, 4) DEFAULT '1' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_people" ADD COLUMN "moved_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_one_time_entries" ADD CONSTRAINT "team_one_time_entries_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_entries" ADD CONSTRAINT "team_one_time_entries_person_id_team_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."team_people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_entries" ADD CONSTRAINT "team_one_time_entries_rule_id_team_one_time_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."team_one_time_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_entries" ADD CONSTRAINT "team_one_time_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_entries" ADD CONSTRAINT "team_one_time_entries_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_entries" ADD CONSTRAINT "team_one_time_entries_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD CONSTRAINT "team_one_time_rules_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD CONSTRAINT "team_one_time_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD CONSTRAINT "team_one_time_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_one_time_rules" ADD CONSTRAINT "team_one_time_rules_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_one_time_entries_live" ON "team_one_time_entries" USING btree ("person_id","rule_id") WHERE "team_one_time_entries"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "team_one_time_entries_program" ON "team_one_time_entries" USING btree ("program_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_one_time_rules_name_live" ON "team_one_time_rules" USING btree ("program_id","name") WHERE "team_one_time_rules"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "team_one_time_rules_program" ON "team_one_time_rules" USING btree ("program_id");
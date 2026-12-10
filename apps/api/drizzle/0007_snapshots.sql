CREATE TABLE "snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"period" text,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"taken_by" uuid,
	"revenue_eac" numeric(18, 2) NOT NULL,
	"cost_eac" numeric(18, 2) NOT NULL,
	"gross_profit" numeric(18, 2) NOT NULL,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_taken_by_users_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "snapshots_program" ON "snapshots" USING btree ("program_id","taken_at");--> statement-breakpoint
CREATE UNIQUE INDEX "snapshots_month_end" ON "snapshots" USING btree ("program_id","period") WHERE "snapshots"."kind" = 'month_end';--> statement-breakpoint
-- Snapshots are immutable (SNP-01): block updates and deletes at the database level.
CREATE OR REPLACE FUNCTION snapshots_block_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'snapshots are immutable';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER snapshots_no_change BEFORE UPDATE OR DELETE ON snapshots
  FOR EACH ROW EXECUTE FUNCTION snapshots_block_change();

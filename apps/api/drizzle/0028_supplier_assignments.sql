CREATE TABLE "supplier_assignment_shares" (
	"assignment_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"share" numeric NOT NULL,
	CONSTRAINT "supplier_assignment_shares_assignment_id_supplier_id_pk" PRIMARY KEY("assignment_id","supplier_id"),
	CONSTRAINT "supplier_assignment_shares_positive" CHECK ("supplier_assignment_shares"."share" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"venue_id" uuid,
	"line_id" uuid,
	"item_id" uuid,
	"discipline_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text,
	CONSTRAINT "supplier_assignments_one_place" CHECK ("supplier_assignments"."venue_id" is null or "supplier_assignments"."line_id" is null),
	CONSTRAINT "supplier_assignments_one_cover" CHECK ("supplier_assignments"."item_id" is null or "supplier_assignments"."discipline_id" is null)
);
--> statement-breakpoint
ALTER TABLE "supplier_rates" ALTER COLUMN "share" SET DEFAULT '1';--> statement-breakpoint
ALTER TABLE "supplier_assignment_shares" ADD CONSTRAINT "supplier_assignment_shares_assignment_id_supplier_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."supplier_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignment_shares" ADD CONSTRAINT "supplier_assignment_shares_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_line_id_forecast_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."forecast_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_item_id_catalog_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."catalog_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_discipline_id_reference_items_id_fk" FOREIGN KEY ("discipline_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_assignments" ADD CONSTRAINT "supplier_assignments_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_assignment_shares_supplier" ON "supplier_assignment_shares" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_assignments_program" ON "supplier_assignments" USING btree ("program_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_assignments_one_live" ON "supplier_assignments" USING btree ("program_id",coalesce("venue_id", '00000000-0000-0000-0000-000000000000'),coalesce("line_id", '00000000-0000-0000-0000-000000000000'),coalesce("item_id", '00000000-0000-0000-0000-000000000000'),coalesce("discipline_id", '00000000-0000-0000-0000-000000000000')) WHERE "supplier_assignments"."deleted_at" is null;--> statement-breakpoint
-- Carry the shares on supplier quotes into supplier assignments. Nothing is removed, and the share column stays, read by nothing.

-- An item's cost was its live quotes blended by their shares. Each item with more than one live quote gets one assignment for the
-- whole program that splits it between the suppliers whose quote carried a share, with the shares as they were stored, so the
-- blend is the same arithmetic on the same numbers and no cost moves. An item with one live quote needs no assignment.
INSERT INTO "supplier_assignments" ("program_id", "item_id")
  SELECT r."program_id", r."item_id"
  FROM "supplier_rates" r
    JOIN "suppliers" s ON s."id" = r."supplier_id" AND s."deleted_at" IS NULL
    JOIN "catalog_items" i ON i."id" = r."item_id" AND i."deleted_at" IS NULL
  WHERE r."deleted_at" IS NULL AND r."status" <> 'Expired'
  GROUP BY r."program_id", r."item_id"
  HAVING count(*) > 1 AND count(*) FILTER (WHERE r."share" > 0) > 0;--> statement-breakpoint
INSERT INTO "supplier_assignment_shares" ("assignment_id", "supplier_id", "share")
  SELECT a."id", r."supplier_id", sum(r."share")
  FROM "supplier_assignments" a
    JOIN "supplier_rates" r ON r."program_id" = a."program_id" AND r."item_id" = a."item_id" AND r."deleted_at" IS NULL AND r."status" <> 'Expired' AND r."share" > 0
    JOIN "suppliers" s ON s."id" = r."supplier_id" AND s."deleted_at" IS NULL
  GROUP BY a."id", r."supplier_id";

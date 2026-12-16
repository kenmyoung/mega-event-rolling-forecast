CREATE TABLE "assumption_defs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"key" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"purpose" text NOT NULL,
	"value_type" text NOT NULL,
	"per_unit_id" uuid,
	"owner_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text,
	CONSTRAINT "assumption_defs_id_key" UNIQUE("id","key"),
	CONSTRAINT "assumption_defs_purpose_listed" CHECK ("assumption_defs"."purpose" in ('Revenue estimate', 'Margin', 'Labor uplift', 'Team cost rate', 'Unit cost', 'Other')),
	CONSTRAINT "assumption_defs_value_type_listed" CHECK ("assumption_defs"."value_type" in ('Percentage', 'Money', 'Number')),
	CONSTRAINT "assumption_defs_value_type_fits" CHECK (("assumption_defs"."purpose" = 'Revenue estimate' and "assumption_defs"."value_type" = 'Money') or ("assumption_defs"."purpose" = 'Margin' and "assumption_defs"."value_type" = 'Percentage') or ("assumption_defs"."purpose" = 'Labor uplift' and "assumption_defs"."value_type" = 'Percentage') or ("assumption_defs"."purpose" = 'Team cost rate' and "assumption_defs"."value_type" = 'Percentage') or ("assumption_defs"."purpose" = 'Unit cost' and "assumption_defs"."value_type" = 'Money') or "assumption_defs"."purpose" = 'Other'),
	CONSTRAINT "assumption_defs_per_fits" CHECK ("assumption_defs"."per_unit_id" is null or "assumption_defs"."value_type" <> 'Percentage')
);
--> statement-breakpoint
ALTER TABLE "assumption_defs" ADD CONSTRAINT "assumption_defs_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "assumption_defs" ADD CONSTRAINT "assumption_defs_per_unit_id_reference_items_id_fk" FOREIGN KEY ("per_unit_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "assumption_defs" ADD CONSTRAINT "assumption_defs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "assumption_defs" ADD CONSTRAINT "assumption_defs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "assumption_defs" ADD CONSTRAINT "assumption_defs_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "assumption_defs" ADD CONSTRAINT "assumption_defs_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "assumption_defs_key" ON "assumption_defs" USING btree ("program_id","key");
--> statement-breakpoint
ALTER TABLE "assumptions" ADD COLUMN "def_id" uuid;
--> statement-breakpoint
ALTER TABLE "assumptions" ADD COLUMN "note" text DEFAULT '' NOT NULL;
--> statement-breakpoint
-- One record per assumption, from the versions that carried everything until now. Its details come
-- from its newest version. Its purpose comes from where it is used; one that nothing uses takes the
-- purpose its old driver type names, or Other.
INSERT INTO "assumption_defs" ("program_id", "key", "description", "purpose", "value_type", "per_unit_id", "owner_id", "created_at", "created_by", "updated_at", "updated_by", "deleted_at", "delete_reason")
SELECT x."program_id", x."key", x."description", x."purpose", x."value_type",
  CASE WHEN x."value_type" <> 'Percentage' THEN (
    SELECT r."id" FROM "reference_items" r
    WHERE r."program_id" = x."program_id" AND r."list" = 'unit' AND r."deleted_at" IS NULL AND btrim(x."unit") <> '' AND lower(btrim(r."value")) = lower(btrim(x."unit"))
    LIMIT 1) END,
  (SELECT u."id" FROM "users" u
    WHERE btrim(x."owner") <> '' AND lower(btrim(u."display_name")) = lower(btrim(x."owner"))
      AND EXISTS (SELECT 1 FROM "program_members" pm WHERE pm."program_id" = x."program_id" AND pm."user_id" = u."id")
    ORDER BY u."id" LIMIT 1),
  x."created_at", x."created_by", x."updated_at", x."updated_by",
  CASE WHEN x."live" = 0 THEN now() END,
  CASE WHEN x."live" = 0 THEN 'Every version was discarded' END
FROM (
  SELECT k."program_id", k."key", k."live", l."description", l."unit", l."owner", l."created_by", l."updated_by", k."created_at", l."updated_at", p."purpose",
    CASE p."purpose"
      WHEN 'Revenue estimate' THEN 'Money'
      WHEN 'Margin' THEN 'Percentage'
      WHEN 'Labor uplift' THEN 'Percentage'
      WHEN 'Team cost rate' THEN 'Percentage'
      WHEN 'Unit cost' THEN 'Money'
      ELSE CASE WHEN btrim(l."unit") = '%' THEN 'Percentage' WHEN btrim(l."unit") ~ '^[A-Z]{3}$' THEN 'Money' ELSE 'Number' END
    END AS "value_type"
  FROM (SELECT "program_id", "key", min("created_at") AS "created_at", count(*) FILTER (WHERE "deleted_at" IS NULL) AS "live" FROM "assumptions" GROUP BY "program_id", "key") k
  JOIN LATERAL (
    SELECT a.* FROM "assumptions" a WHERE a."program_id" = k."program_id" AND a."key" = k."key"
    ORDER BY (a."deleted_at" IS NULL) DESC, a."version_no" DESC LIMIT 1) l ON true
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM "forecast_lines" f WHERE f."program_id" = k."program_id" AND f."deleted_at" IS NULL AND f."margin_assumption_key" = k."key") THEN 'Margin'
      WHEN EXISTS (SELECT 1 FROM "catalog_items" c WHERE c."program_id" = k."program_id" AND c."deleted_at" IS NULL AND c."fallback_margin_key" = k."key") THEN 'Margin'
      WHEN EXISTS (SELECT 1 FROM "forecast_lines" f WHERE f."program_id" = k."program_id" AND f."deleted_at" IS NULL AND f."revenue_assumption_key" = k."key") THEN 'Revenue estimate'
      WHEN EXISTS (SELECT 1 FROM "team_positions" t WHERE t."program_id" = k."program_id" AND t."deleted_at" IS NULL AND (t."benefits_assumption_key" = k."key" OR t."bonus_assumption_key" = k."key")) THEN 'Team cost rate'
      WHEN EXISTS (SELECT 1 FROM "team_one_time_rules" o WHERE o."program_id" = k."program_id" AND o."deleted_at" IS NULL AND o."assumption_key" = k."key" AND o."basis" = 'Salary %') THEN 'Team cost rate'
      WHEN EXISTS (SELECT 1 FROM "expense_rows" e WHERE e."program_id" = k."program_id" AND e."deleted_at" IS NULL AND e."unit_cost_assumption_key" = k."key") THEN 'Unit cost'
      WHEN EXISTS (SELECT 1 FROM "team_one_time_rules" o WHERE o."program_id" = k."program_id" AND o."deleted_at" IS NULL AND o."assumption_key" = k."key") THEN 'Unit cost'
      WHEN EXISTS (
        SELECT 1 FROM "programs" pr
        WHERE pr."id" = k."program_id" AND (
          pr."day_rates" #>> '{overnight,clientUpliftId}' = k."key" OR pr."day_rates" #>> '{overnight,supplierUpliftId}' = k."key"
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(pr."day_rates" -> 'dayTypes') = 'array' THEN pr."day_rates" -> 'dayTypes' ELSE '[]'::jsonb END) d
            WHERE d ->> 'clientUpliftId' = k."key" OR d ->> 'supplierUpliftId' = k."key"))) THEN 'Labor uplift'
      WHEN l."driver_type" ILIKE '%margin%' THEN 'Margin'
      WHEN l."driver_type" ILIKE '%revenue%' THEN 'Revenue estimate'
      WHEN l."driver_type" ILIKE '%uplift%' THEN 'Labor uplift'
      WHEN l."driver_type" ILIKE '%benefit%' OR l."driver_type" ILIKE '%bonus%' THEN 'Team cost rate'
      WHEN l."driver_type" ILIKE '%cost%' THEN 'Unit cost'
      ELSE 'Other' END AS "purpose") p
) x;
--> statement-breakpoint
UPDATE "assumptions" a SET "def_id" = d."id" FROM "assumption_defs" d WHERE d."program_id" = a."program_id" AND d."key" = a."key";
--> statement-breakpoint
ALTER TABLE "assumptions" ALTER COLUMN "def_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "assumptions" ADD CONSTRAINT "assumptions_def" FOREIGN KEY ("def_id","key") REFERENCES "public"."assumption_defs"("id","key") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- A status the app never wrote would fail the check below; such a version is history.
UPDATE "assumptions" SET "status" = 'Superseded' WHERE "status" NOT IN ('Active', 'Proposed', 'Superseded', 'Retired');
--> statement-breakpoint
ALTER TABLE "assumptions" DROP COLUMN "driver_type";
--> statement-breakpoint
ALTER TABLE "assumptions" DROP COLUMN "description";
--> statement-breakpoint
ALTER TABLE "assumptions" DROP COLUMN "unit";
--> statement-breakpoint
ALTER TABLE "assumptions" DROP COLUMN "confidence";
--> statement-breakpoint
ALTER TABLE "assumptions" DROP COLUMN "owner";
--> statement-breakpoint
ALTER TABLE "assumptions" ADD CONSTRAINT "assumptions_status_listed" CHECK ("assumptions"."status" in ('Active', 'Proposed', 'Superseded', 'Retired'));
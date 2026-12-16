CREATE TABLE "venue_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"venue_id" uuid NOT NULL,
	"label" text NOT NULL,
	"phase_id" uuid,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text,
	CONSTRAINT "venue_windows_dates" CHECK ("venue_windows"."ends_on" >= "venue_windows"."starts_on")
);--> statement-breakpoint
DROP INDEX "venues_code_live";--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "window_id" uuid;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "cluster_id" uuid;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "venue_windows" ADD CONSTRAINT "venue_windows_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venue_windows" ADD CONSTRAINT "venue_windows_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venue_windows" ADD CONSTRAINT "venue_windows_phase_id_reference_items_id_fk" FOREIGN KEY ("phase_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venue_windows" ADD CONSTRAINT "venue_windows_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venue_windows" ADD CONSTRAINT "venue_windows_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venue_windows" ADD CONSTRAINT "venue_windows_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "venue_windows_venue" ON "venue_windows" USING btree ("venue_id");--> statement-breakpoint
CREATE INDEX "venue_windows_program" ON "venue_windows" USING btree ("program_id");--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_window_id_venue_windows_id_fk" FOREIGN KEY ("window_id") REFERENCES "public"."venue_windows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_cluster_id_reference_items_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "public"."reference_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quantity_rows_window" ON "quantity_rows" USING btree ("window_id");--> statement-breakpoint
-- Carry what each program has into the new records and links. Nothing is removed.

-- A plan status outside the fixed list becomes a draft, so the check below holds.
UPDATE "venues" SET "plan_status" = 'draft' WHERE "plan_status" NOT IN ('draft', 'submitted', 'signed_off');--> statement-breakpoint
-- A program has one program-wide venue: the earliest keeps the kind, any other becomes an ordinary venue.
UPDATE "venues" v SET "is_shared" = false
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id" ORDER BY "created_at", "id") AS "rn"
    FROM "venues" WHERE "is_shared" AND "deleted_at" IS NULL
  ) x WHERE x."id" = v."id" AND x."rn" > 1;--> statement-breakpoint
-- Venue codes, then names, that differ only by capitals or end spaces: the first keeps its own, a later one gets a number after it.
UPDATE "venues" v SET "code" = btrim(v."code") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("code")) ORDER BY "created_at", "id") AS "rn"
    FROM "venues" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = v."id" AND x."rn" > 1;--> statement-breakpoint
UPDATE "venues" v SET "name" = btrim(v."name") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("name")) ORDER BY "created_at", "id") AS "rn"
    FROM "venues" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = v."id" AND x."rn" > 1;--> statement-breakpoint
-- A cluster a venue names that its program's list lacks joins the end of the list; then each venue links to its cluster.
INSERT INTO "reference_items" ("program_id", "list", "value", "sort_order")
  SELECT n."program_id", 'cluster', n."value",
    coalesce((SELECT max(r."sort_order") FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'cluster'), -1) + row_number() OVER (PARTITION BY n."program_id" ORDER BY n."value")
  FROM (
    SELECT "program_id", min(btrim("cluster")) AS "value"
    FROM "venues" WHERE btrim("cluster") <> ''
    GROUP BY "program_id", lower(btrim("cluster"))
  ) n
  WHERE NOT EXISTS (
    SELECT 1 FROM "reference_items" r WHERE r."program_id" = n."program_id" AND r."list" = 'cluster' AND r."deleted_at" IS NULL AND lower(btrim(r."value")) = lower(n."value")
  );--> statement-breakpoint
UPDATE "venues" v SET "cluster_id" = r."id"
  FROM "reference_items" r
  WHERE r."program_id" = v."program_id" AND r."list" = 'cluster' AND r."deleted_at" IS NULL
    AND btrim(v."cluster") <> '' AND lower(btrim(r."value")) = lower(btrim(v."cluster"));--> statement-breakpoint
-- Each venue's windows become records, in the order the team set, keeping their names and dates.
-- A window whose start is not a date cannot be carried; one whose end is missing or before its start ends on its start day.
CREATE FUNCTION "_venue_window_date"(t text) RETURNS date AS $$
BEGIN
  RETURN t::date;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TEMPORARY TABLE "_windows" AS
  SELECT gen_random_uuid() AS "id", e."w"->>'id' AS "old_id", v."id" AS "venue_id", v."program_id",
    coalesce(nullif(btrim(e."w"->>'label'), ''), 'Window ' || e."ord") AS "label",
    "_venue_window_date"(e."w"->>'start') AS "s", "_venue_window_date"(e."w"->>'end') AS "e",
    e."ord"::int - 1 AS "ord", false AS "valid",
    coalesce(v."windows_updated_at", v."updated_at") AS "at", v."updated_by" AS "by", v."deleted_at", v."deleted_by"
  FROM "venues" v
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v."windows") = 'array' THEN v."windows" ELSE '[]'::jsonb END) WITH ORDINALITY AS e("w", "ord");--> statement-breakpoint
UPDATE "_windows" SET "valid" = true WHERE "s" IS NOT NULL AND "e" IS NOT NULL AND "e" >= "s";--> statement-breakpoint
-- A window keeps the id it had where that is a proper id of its own.
UPDATE "_windows" w SET "id" = w."old_id"::uuid
  FROM (SELECT "old_id", count(*) AS "n" FROM "_windows" GROUP BY "old_id") c
  WHERE c."old_id" = w."old_id" AND c."n" = 1
    AND w."old_id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';--> statement-breakpoint
-- Names are unique within a venue: a later window with the same name gets a number after it.
UPDATE "_windows" w SET "label" = w."label" || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "venue_id", lower(btrim("label")) ORDER BY "ord") AS "rn"
    FROM "_windows" WHERE "s" IS NOT NULL
  ) x WHERE x."id" = w."id" AND x."rn" > 1;--> statement-breakpoint
INSERT INTO "venue_windows" ("id", "program_id", "venue_id", "label", "starts_on", "ends_on", "sort_order", "created_at", "created_by", "updated_at", "updated_by", "deleted_at", "deleted_by", "delete_reason")
  SELECT "id", "program_id", "venue_id", "label", "s", CASE WHEN "valid" THEN "e" ELSE "s" END, "ord", "at", "by", "at", "by",
    "deleted_at", "deleted_by", CASE WHEN "deleted_at" IS NOT NULL THEN 'Venue deleted' END
  FROM "_windows" WHERE "s" IS NOT NULL;--> statement-breakpoint
-- A window whose name matches a phase the way labor rows found windows until now is tied to that phase:
-- the same name first, then a name that starts with the phase, then a phase that starts with the name.
-- Any other window has no phase and is information only.
UPDATE "venue_windows" w SET "phase_id" = (
    SELECT r."id" FROM "reference_items" r
    CROSS JOIN LATERAL (SELECT lower(regexp_replace(btrim(r."value"), '\s+', ' ', 'g')) AS "p", lower(w."label") AS "l") k
    WHERE r."program_id" = w."program_id" AND r."list" = 'phase' AND r."deleted_at" IS NULL AND k."p" <> ''
      AND (k."l" = k."p" OR left(k."l", length(k."p") + 1) = k."p" || ' ' OR left(k."p", length(k."l")) = k."l")
    ORDER BY (k."l" = k."p") DESC, (left(k."l", length(k."p") + 1) = k."p" || ' ') DESC, length(k."p") DESC, r."sort_order", r."id"
    LIMIT 1
  );--> statement-breakpoint
-- Each labor row is placed on the window it found by its phase until now, so its days and its price stay as they are.
UPDATE "quantity_rows" q SET "window_id" = (
    SELECT w."id" FROM "_windows" w
    CROSS JOIN LATERAL (SELECT lower(regexp_replace(btrim(q."phase"), '\s+', ' ', 'g')) AS "p", lower(w."label") AS "l") k
    WHERE w."venue_id" = l."venue_id" AND w."valid"
      AND (k."l" = k."p" OR left(k."l", length(k."p") + 1) = k."p" || ' ' OR left(k."p", length(k."l")) = k."l")
    ORDER BY w."ord" LIMIT 1
  )
  FROM "forecast_lines" l
  WHERE l."id" = q."line_id" AND q."discipline" = 'labor' AND btrim(q."phase") <> '';--> statement-breakpoint
DROP TABLE "_windows";--> statement-breakpoint
DROP FUNCTION "_venue_window_date"(text);--> statement-breakpoint
CREATE UNIQUE INDEX "venue_windows_label_live" ON "venue_windows" USING btree ("venue_id",lower(btrim("label"))) WHERE "venue_windows"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "venues_name_live" ON "venues" USING btree ("program_id",lower(btrim("name"))) WHERE "venues"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "venues_one_program_wide" ON "venues" USING btree ("program_id") WHERE "venues"."is_shared" and "venues"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "venues_code_live" ON "venues" USING btree ("program_id",lower(btrim("code"))) WHERE "venues"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "venues" DROP COLUMN "cluster";--> statement-breakpoint
ALTER TABLE "venues" DROP COLUMN "windows";--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_labor_window" CHECK ("quantity_rows"."discipline" = 'labor' or "quantity_rows"."window_id" is null);--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_plan_status_listed" CHECK ("venues"."plan_status" in ('draft', 'submitted', 'signed_off'));

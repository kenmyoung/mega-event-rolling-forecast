ALTER TABLE "venues" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "install_manager_id" uuid;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "address_line1" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "address_line2" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "city" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "region" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "postal_code" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "country" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "contact_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "contact_phone" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "contact_email" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "windows" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "windows_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_install_manager_id_users_id_fk" FOREIGN KEY ("install_manager_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;;--> statement-breakpoint
-- The Cluster manager becomes the Venue Owner; the Installation manager becomes the Install Manager.
UPDATE "venues" SET "owner_id" = "cluster_manager_id", "install_manager_id" = "installation_manager_id";--> statement-breakpoint
-- Each venue's fixed phase dates become windows with the same names and dates.
-- A phase runs to the day before the next one starts; the last one to the derig end.
WITH "starts" AS (
	SELECT v."id" AS "venue_id", k."label", k."ord", (v."phase_dates"->>k."key")::date AS "s", nullif(v."phase_dates"->>'derigEnd', '')::date AS "last_end"
	FROM "venues" v
	CROSS JOIN (VALUES ('exclusiveUseStart', 'Exclusive use', 1), ('installStart', 'Install', 2), ('competitionStart', 'Competition', 3), ('transitionStart', 'Transition', 4), ('derigStart', 'Derig', 5)) AS k("key", "label", "ord")
	WHERE coalesce(v."phase_dates"->>k."key", '') <> ''
), "spans" AS (
	SELECT "venue_id", "label", "ord", "s", coalesce(lead("s") OVER (PARTITION BY "venue_id" ORDER BY "s", "ord") - 1, "last_end") AS "e"
	FROM "starts"
), "lists" AS (
	SELECT "venue_id", jsonb_agg(jsonb_build_object('id', gen_random_uuid()::text, 'label', "label", 'start', to_char("s", 'YYYY-MM-DD'), 'end', to_char("e", 'YYYY-MM-DD')) ORDER BY "s", "ord") AS "list"
	FROM "spans"
	WHERE "e" IS NOT NULL AND "e" >= "s"
	GROUP BY "venue_id"
)
UPDATE "venues" v SET "windows" = l."list" FROM "lists" l WHERE v."id" = l."venue_id";--> statement-breakpoint
ALTER TABLE "venues" DROP CONSTRAINT "venues_cluster_manager_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "venues" DROP CONSTRAINT "venues_installation_manager_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "venues" DROP COLUMN "cluster_manager_id";--> statement-breakpoint
ALTER TABLE "venues" DROP COLUMN "installation_manager_id";--> statement-breakpoint
ALTER TABLE "venues" DROP COLUMN "phase_dates";
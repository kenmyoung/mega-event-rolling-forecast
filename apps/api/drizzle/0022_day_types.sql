CREATE TABLE "day_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"name" text NOT NULL,
	"weekdays" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"holidays" boolean DEFAULT false NOT NULL,
	"client_uplift_id" uuid,
	"supplier_uplift_id" uuid,
	"retired_at" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"legacy_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text,
	CONSTRAINT "day_types_cover" CHECK ("day_types"."retired_at" is not null or "day_types"."holidays" or jsonb_array_length("day_types"."weekdays") > 0)
);
--> statement-breakpoint
CREATE TABLE "holidays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"date" date NOT NULL,
	"name" text DEFAULT '' NOT NULL,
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
CREATE TABLE "rate_day_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"client_rate_id" uuid,
	"supplier_rate_id" uuid,
	"day_type_id" uuid,
	"shift_id" uuid,
	"price" numeric NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rate_day_prices_one_rate" CHECK (("rate_day_prices"."client_rate_id" is null) <> ("rate_day_prices"."supplier_rate_id" is null)),
	CONSTRAINT "rate_day_prices_one_key" CHECK (("rate_day_prices"."day_type_id" is null) <> ("rate_day_prices"."shift_id" is null))
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"program_id" uuid NOT NULL,
	"name" text NOT NULL,
	"standard" boolean DEFAULT false NOT NULL,
	"client_uplift_id" uuid,
	"supplier_uplift_id" uuid,
	"retired_at" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"legacy_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text,
	CONSTRAINT "shifts_standard_plain" CHECK (not "shifts"."standard" or ("shifts"."client_uplift_id" is null and "shifts"."supplier_uplift_id" is null and "shifts"."retired_at" is null and "shifts"."deleted_at" is null))
);
--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD COLUMN "shift_id" uuid;--> statement-breakpoint
ALTER TABLE "day_types" ADD CONSTRAINT "day_types_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_types" ADD CONSTRAINT "day_types_client_uplift_id_assumption_defs_id_fk" FOREIGN KEY ("client_uplift_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_types" ADD CONSTRAINT "day_types_supplier_uplift_id_assumption_defs_id_fk" FOREIGN KEY ("supplier_uplift_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_types" ADD CONSTRAINT "day_types_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_types" ADD CONSTRAINT "day_types_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_types" ADD CONSTRAINT "day_types_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_day_prices" ADD CONSTRAINT "rate_day_prices_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_day_prices" ADD CONSTRAINT "rate_day_prices_client_rate_id_client_rates_id_fk" FOREIGN KEY ("client_rate_id") REFERENCES "public"."client_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_day_prices" ADD CONSTRAINT "rate_day_prices_supplier_rate_id_supplier_rates_id_fk" FOREIGN KEY ("supplier_rate_id") REFERENCES "public"."supplier_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_day_prices" ADD CONSTRAINT "rate_day_prices_day_type_id_day_types_id_fk" FOREIGN KEY ("day_type_id") REFERENCES "public"."day_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_day_prices" ADD CONSTRAINT "rate_day_prices_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_client_uplift_id_assumption_defs_id_fk" FOREIGN KEY ("client_uplift_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_supplier_uplift_id_assumption_defs_id_fk" FOREIGN KEY ("supplier_uplift_id") REFERENCES "public"."assumption_defs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "day_types_name_live" ON "day_types" USING btree ("program_id",lower(btrim("name"))) WHERE "day_types"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "holidays_date_live" ON "holidays" USING btree ("program_id","date") WHERE "holidays"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "rate_day_prices_once" ON "rate_day_prices" USING btree (coalesce("client_rate_id", "supplier_rate_id"),coalesce("day_type_id", "shift_id"));--> statement-breakpoint
CREATE INDEX "rate_day_prices_program" ON "rate_day_prices" USING btree ("program_id");--> statement-breakpoint
CREATE INDEX "rate_day_prices_day_type" ON "rate_day_prices" USING btree ("day_type_id");--> statement-breakpoint
CREATE INDEX "rate_day_prices_shift" ON "rate_day_prices" USING btree ("shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_name_live" ON "shifts" USING btree ("program_id",lower(btrim("name"))) WHERE "shifts"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_one_standard" ON "shifts" USING btree ("program_id") WHERE "shifts"."standard" and "shifts"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Day types, holidays and shifts move out of each program's settings into rows of
-- their own, and the prices rates hold for them become rows linked to them.
-- Nothing is dropped until it has been carried over.
--
-- A day of the week now belongs to one day type and one day type covers holidays,
-- so each keeps only the days it was the first to cover. One left with none is
-- kept, retired. Two with the same name keep their code in the name.
WITH t AS (
  SELECT p.id AS program_id, e.ord, e.v
  FROM programs p
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.day_rates->'dayTypes') = 'array' THEN p.day_rates->'dayTypes' ELSE '[]'::jsonb END) WITH ORDINALITY AS e(v, ord)
),
w AS (
  SELECT t.program_id, t.ord, d.value::int AS wd
  FROM t
  CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.v->'weekdays') = 'array' THEN t.v->'weekdays' ELSE '[]'::jsonb END) AS d(value)
),
first_wd AS (SELECT program_id, wd, min(ord) AS ord FROM w GROUP BY program_id, wd),
first_hol AS (SELECT program_id, min(ord) AS ord FROM t WHERE coalesce((v->>'holidays')::boolean, false) GROUP BY program_id),
shaped AS (
  SELECT t.program_id, t.ord, t.v,
    coalesce(nullif(btrim(t.v->>'name'), ''), t.v->>'code') AS name,
    coalesce((SELECT jsonb_agg(f.wd ORDER BY f.wd) FROM first_wd f WHERE f.program_id = t.program_id AND f.ord = t.ord), '[]'::jsonb) AS weekdays,
    coalesce((SELECT h.ord = t.ord FROM first_hol h WHERE h.program_id = t.program_id), false) AS holidays
  FROM t
),
named AS (SELECT s.*, row_number() OVER (PARTITION BY s.program_id, lower(s.name) ORDER BY s.ord) AS dup FROM shaped s)
INSERT INTO day_types (program_id, name, weekdays, holidays, client_uplift_id, supplier_uplift_id, retired_at, sort_order, legacy_code)
SELECT n.program_id,
  CASE WHEN n.dup = 1 THEN n.name ELSE n.name || ' (' || (n.v->>'code') || ')' END,
  n.weekdays,
  n.holidays,
  (SELECT d.id FROM assumption_defs d WHERE d.program_id = n.program_id AND d.key = n.v->>'clientUpliftId'),
  (SELECT d.id FROM assumption_defs d WHERE d.program_id = n.program_id AND d.key = n.v->>'supplierUpliftId'),
  CASE WHEN n.holidays OR jsonb_array_length(n.weekdays) > 0 THEN NULL ELSE now() END,
  n.ord,
  n.v->>'code'
FROM named n;--> statement-breakpoint
-- A price left on a rate by a day type that was removed earlier is kept, on a retired day type.
INSERT INTO day_types (program_id, name, retired_at, sort_order, legacy_code)
SELECT k.program_id, k.code || ' (removed earlier)', now(), 1000, k.code
FROM (
  SELECT r.program_id, e.key AS code FROM client_rates r CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r.day_prices) = 'object' THEN r.day_prices ELSE '{}'::jsonb END) AS e
  UNION
  SELECT r.program_id, e.key AS code FROM supplier_rates r CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r.day_prices) = 'object' THEN r.day_prices ELSE '{}'::jsonb END) AS e
) k
WHERE k.code <> 'overnight' AND NOT EXISTS (SELECT 1 FROM day_types d WHERE d.program_id = k.program_id AND d.legacy_code = k.code);--> statement-breakpoint
INSERT INTO holidays (program_id, date, name)
SELECT DISTINCT ON (p.id, (h.v->>'date')::date) p.id, (h.v->>'date')::date, coalesce(h.v->>'name', '')
FROM programs p
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.day_rates->'holidays') = 'array' THEN p.day_rates->'holidays' ELSE '[]'::jsonb END) AS h(v)
WHERE h.v->>'date' ~ '^\d{4}-\d{2}-\d{2}$';--> statement-breakpoint
-- Every program gets the two shifts it had built in: the standard one and Overnight, with its uplifts.
INSERT INTO shifts (program_id, name, standard, sort_order) SELECT p.id, 'Day', true, 0 FROM programs p;--> statement-breakpoint
INSERT INTO shifts (program_id, name, standard, client_uplift_id, supplier_uplift_id, sort_order, legacy_code)
SELECT p.id, 'Overnight', false,
  (SELECT d.id FROM assumption_defs d WHERE d.program_id = p.id AND d.key = p.day_rates->'overnight'->>'clientUpliftId'),
  (SELECT d.id FROM assumption_defs d WHERE d.program_id = p.id AND d.key = p.day_rates->'overnight'->>'supplierUpliftId'),
  1, 'overnight'
FROM programs p;--> statement-breakpoint
INSERT INTO rate_day_prices (program_id, client_rate_id, day_type_id, shift_id, price)
SELECT r.program_id, r.id,
  CASE WHEN e.key <> 'overnight' THEN (SELECT d.id FROM day_types d WHERE d.program_id = r.program_id AND d.legacy_code = e.key) END,
  CASE WHEN e.key = 'overnight' THEN (SELECT s.id FROM shifts s WHERE s.program_id = r.program_id AND s.legacy_code = 'overnight') END,
  (e.value #>> '{}')::numeric
FROM client_rates r
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r.day_prices) = 'object' THEN r.day_prices ELSE '{}'::jsonb END) AS e
WHERE jsonb_typeof(e.value) = 'number';--> statement-breakpoint
INSERT INTO rate_day_prices (program_id, supplier_rate_id, day_type_id, shift_id, price)
SELECT r.program_id, r.id,
  CASE WHEN e.key <> 'overnight' THEN (SELECT d.id FROM day_types d WHERE d.program_id = r.program_id AND d.legacy_code = e.key) END,
  CASE WHEN e.key = 'overnight' THEN (SELECT s.id FROM shifts s WHERE s.program_id = r.program_id AND s.legacy_code = 'overnight') END,
  (e.value #>> '{}')::numeric
FROM supplier_rates r
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(r.day_prices) = 'object' THEN r.day_prices ELSE '{}'::jsonb END) AS e
WHERE jsonb_typeof(e.value) = 'number';--> statement-breakpoint
UPDATE quantity_rows q SET shift_id = s.id
FROM shifts s
WHERE q.discipline = 'labor' AND s.program_id = q.program_id
  AND ((q.shift = 'Overnight' AND s.legacy_code = 'overnight') OR (q.shift <> 'Overnight' AND s.standard));--> statement-breakpoint
ALTER TABLE "client_rates" DROP COLUMN "day_prices";--> statement-breakpoint
ALTER TABLE "programs" DROP COLUMN "day_rates";--> statement-breakpoint
ALTER TABLE "quantity_rows" DROP COLUMN "shift";--> statement-breakpoint
ALTER TABLE "supplier_rates" DROP COLUMN "day_prices";--> statement-breakpoint
ALTER TABLE "quantity_rows" ADD CONSTRAINT "quantity_rows_labor_shift" CHECK ("quantity_rows"."discipline" <> 'labor' or "quantity_rows"."shift_id" is not null);
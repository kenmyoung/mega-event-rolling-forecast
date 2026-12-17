DROP INDEX "client_commitments_ref_live";--> statement-breakpoint
DROP INDEX "purchase_orders_number_live";--> statement-breakpoint
DROP INDEX "supplier_invoices_number_live";--> statement-breakpoint
ALTER TABLE "contingency_drawdowns" ADD COLUMN "number" text;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "supplier_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "risks" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risks" ADD CONSTRAINT "risks_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Carry what each program has into the new links and rules. Nothing is removed.

-- A status outside its fixed list becomes the listed status the forecast already treated it as, so the checks below hold and no figure moves:
-- an order counted as Open, a risk outside Open was not in the exposure, and a drawdown outside Approved was not drawn.
UPDATE "purchase_orders" SET "status" = 'Open' WHERE "status" NOT IN ('Open', 'Closed', 'Cancelled');--> statement-breakpoint
UPDATE "risks" SET "status" = 'Closed' WHERE "status" NOT IN ('Open', 'Occurred', 'Closed');--> statement-breakpoint
UPDATE "contingency_drawdowns" SET "status" = 'Rejected' WHERE "status" NOT IN ('Pending', 'Approved', 'Rejected');--> statement-breakpoint
-- Numbers that differ only by capitals or end spaces: the first keeps its own, a later one gets a number after it.
UPDATE "purchase_orders" p SET "po_number" = btrim(p."po_number") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("po_number")) ORDER BY "created_at", "id") AS "rn"
    FROM "purchase_orders" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = p."id" AND x."rn" > 1;--> statement-breakpoint
UPDATE "client_commitments" c SET "reference" = btrim(c."reference") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id", lower(btrim("reference")) ORDER BY "created_at", "id") AS "rn"
    FROM "client_commitments" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = c."id" AND x."rn" > 1;--> statement-breakpoint
UPDATE "supplier_invoices" i SET "invoice_number" = btrim(i."invoice_number") || ' (' || x."rn" || ')'
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "purchase_order_id", lower(btrim("invoice_number")) ORDER BY "created_at", "id") AS "rn"
    FROM "supplier_invoices" WHERE "deleted_at" IS NULL
  ) x WHERE x."id" = i."id" AND x."rn" > 1;--> statement-breakpoint
-- Every supplier name typed on a purchase order that the program's Suppliers lack is added to them, compared ignoring capitals and end spaces.
INSERT INTO "suppliers" ("program_id", "name")
  SELECT n."program_id", n."name"
  FROM (
    SELECT "program_id", min(btrim("supplier")) AS "name" FROM "purchase_orders" WHERE btrim("supplier") <> '' GROUP BY "program_id", lower(btrim("supplier"))
  ) n
  WHERE NOT EXISTS (
    SELECT 1 FROM "suppliers" s WHERE s."program_id" = n."program_id" AND s."deleted_at" IS NULL AND lower(btrim(s."name")) = lower(n."name")
  );--> statement-breakpoint
-- Each order links to the supplier it named, retired ones included. An order that named none is left to be filled in.
UPDATE "purchase_orders" p SET "supplier_id" = (
    SELECT s."id" FROM "suppliers" s
    WHERE s."program_id" = p."program_id" AND s."deleted_at" IS NULL AND lower(btrim(s."name")) = lower(btrim(p."supplier"))
    ORDER BY s."created_at", s."id" LIMIT 1
  ) WHERE btrim(p."supplier") <> '';--> statement-breakpoint
-- A risk owner typed as the name of someone on the program's team becomes a link to that person; any other owner is left empty.
UPDATE "risks" r SET "owner_id" = (
    SELECT u."id" FROM "program_members" m JOIN "users" u ON u."id" = m."user_id"
    WHERE m."program_id" = r."program_id" AND lower(btrim(u."display_name")) = lower(btrim(r."owner"))
    ORDER BY u."id" LIMIT 1
  ) WHERE btrim(r."owner") <> '';--> statement-breakpoint
-- Every drawdown gets its number in the order it was logged: D-001 and up in each program. Removed ones count, so a number is never used twice.
UPDATE "contingency_drawdowns" d SET "number" = 'D-' || CASE WHEN x."rn" < 1000 THEN lpad(x."rn"::text, 3, '0') ELSE x."rn"::text END
  FROM (
    SELECT "id", row_number() OVER (PARTITION BY "program_id" ORDER BY "created_at", "id") AS "rn" FROM "contingency_drawdowns"
  ) x WHERE x."id" = d."id";--> statement-breakpoint
ALTER TABLE "contingency_drawdowns" ALTER COLUMN "number" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "drawdowns_number" ON "contingency_drawdowns" USING btree ("program_id","number");--> statement-breakpoint
CREATE INDEX "purchase_orders_supplier" ON "purchase_orders" USING btree ("supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "client_commitments_ref_live" ON "client_commitments" USING btree ("program_id",lower(btrim("reference"))) WHERE "client_commitments"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_orders_number_live" ON "purchase_orders" USING btree ("program_id",lower(btrim("po_number"))) WHERE "purchase_orders"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_invoices_number_live" ON "supplier_invoices" USING btree ("purchase_order_id",lower(btrim("invoice_number"))) WHERE "supplier_invoices"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "contingency_drawdowns" ADD CONSTRAINT "drawdowns_status_listed" CHECK ("contingency_drawdowns"."status" in ('Pending', 'Approved', 'Rejected'));--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_status_listed" CHECK ("purchase_orders"."status" in ('Open', 'Closed', 'Cancelled'));--> statement-breakpoint
ALTER TABLE "risks" ADD CONSTRAINT "risks_status_listed" CHECK ("risks"."status" in ('Open', 'Occurred', 'Closed'));

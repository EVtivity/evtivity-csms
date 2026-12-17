-- v0.1.54 release migration. Idempotent: every statement can run again.

-- v0.1.54 finance, block A (GitHub discussion 80): the Finance Manager role. A
-- user of it starts with the finance permissions (invoices, credit notes,
-- payments, reports) and has access to every site. Inserted once by id and
-- name, never rewritten.
INSERT INTO "roles" ("id", "name", "description")
SELECT 'rol_000000000005', 'finance_manager', 'Finance access'
WHERE NOT EXISTS (SELECT 1 FROM "roles" WHERE "name" = 'finance_manager')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
-- The invoice and credit note permissions: invoice routes move off payments:*
-- in this release, so every holder keeps what it could do. payments:read
-- becomes invoices:read; payments:write becomes invoices:write, creditNotes:read
-- and creditNotes:write. Users and the scope of each API key (refresh_tokens of
-- type api_key with a permission array; a key without one inherits its user's
-- permissions). Granted once: only while no user holds any invoices:* or
-- creditNotes:* permission, so a rerun never grants back a permission an admin
-- removed from a user or a key. The admin grant below and
-- sync-admin-permissions.ts give them to admins.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "user_permissions"
    WHERE "permission" IN ('invoices:read', 'invoices:write', 'creditNotes:read', 'creditNotes:write')
  ) THEN
    INSERT INTO "user_permissions" ("user_id", "permission")
    SELECT up."user_id", p."to"
    FROM "user_permissions" up
    JOIN (VALUES
      ('payments:read', 'invoices:read'),
      ('payments:write', 'invoices:write'),
      ('payments:write', 'creditNotes:read'),
      ('payments:write', 'creditNotes:write')
    ) AS p("from", "to") ON p."from" = up."permission"
    ON CONFLICT ("user_id", "permission") DO NOTHING;
    UPDATE "refresh_tokens" SET "permissions" = "permissions" || '["invoices:read"]'::jsonb
    WHERE "type" = 'api_key' AND jsonb_typeof("permissions") = 'array'
      AND "permissions" ? 'payments:read' AND NOT "permissions" ? 'invoices:read';
    UPDATE "refresh_tokens" SET "permissions" = "permissions" || '["invoices:write"]'::jsonb
    WHERE "type" = 'api_key' AND jsonb_typeof("permissions") = 'array'
      AND "permissions" ? 'payments:write' AND NOT "permissions" ? 'invoices:write';
    UPDATE "refresh_tokens" SET "permissions" = "permissions" || '["creditNotes:read"]'::jsonb
    WHERE "type" = 'api_key' AND jsonb_typeof("permissions") = 'array'
      AND "permissions" ? 'payments:write' AND NOT "permissions" ? 'creditNotes:read';
    UPDATE "refresh_tokens" SET "permissions" = "permissions" || '["creditNotes:write"]'::jsonb
    WHERE "type" = 'api_key' AND jsonb_typeof("permissions") = 'array'
      AND "permissions" ? 'payments:write' AND NOT "permissions" ? 'creditNotes:write';
  END IF;
END $$;
--> statement-breakpoint
-- The RFID card (Tokens) permissions (D12): the Tokens page and its routes move
-- off drivers:* in this release. drivers:read becomes tokens:read, drivers:write
-- becomes tokens:write, for users and API key scopes as above. Never to a user
-- of the Finance Manager role or its keys: the role may not hold them. Granted
-- once: only while no user holds any tokens:* permission.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "user_permissions" WHERE "permission" IN ('tokens:read', 'tokens:write')
  ) THEN
    INSERT INTO "user_permissions" ("user_id", "permission")
    SELECT up."user_id", p."to"
    FROM "user_permissions" up
    JOIN "users" u ON u."id" = up."user_id"
    JOIN "roles" r ON r."id" = u."role_id" AND r."name" <> 'finance_manager'
    JOIN (VALUES
      ('drivers:read', 'tokens:read'),
      ('drivers:write', 'tokens:write')
    ) AS p("from", "to") ON p."from" = up."permission"
    ON CONFLICT ("user_id", "permission") DO NOTHING;
    UPDATE "refresh_tokens" t SET "permissions" = t."permissions" || '["tokens:read"]'::jsonb
    FROM "users" u JOIN "roles" r ON r."id" = u."role_id" AND r."name" <> 'finance_manager'
    WHERE u."id" = t."user_id" AND t."type" = 'api_key' AND jsonb_typeof(t."permissions") = 'array'
      AND t."permissions" ? 'drivers:read' AND NOT t."permissions" ? 'tokens:read';
    UPDATE "refresh_tokens" t SET "permissions" = t."permissions" || '["tokens:write"]'::jsonb
    FROM "users" u JOIN "roles" r ON r."id" = u."role_id" AND r."name" <> 'finance_manager'
    WHERE u."id" = t."user_id" AND t."type" = 'api_key' AND jsonb_typeof(t."permissions") = 'array'
      AND t."permissions" ? 'drivers:write' AND NOT t."permissions" ? 'tokens:write';
  END IF;
END $$;
--> statement-breakpoint
-- Revoke the site and station read a cycle build of this file granted the
-- Finance Manager role (owner correction 2026-12-12: the role searches sites and
-- stations through the names-only lookups and never reads them). Only from users
-- of the role and the scope of their API keys: the role is new in this release
-- and its allow-list refuses both permissions on every write, so only that grant
-- gave them. Users of every other role keep theirs.
DELETE FROM "user_permissions" up
USING "users" u, "roles" r
WHERE up."user_id" = u."id" AND r."id" = u."role_id" AND r."name" = 'finance_manager'
  AND up."permission" IN ('sites:read', 'stations:read');
--> statement-breakpoint
UPDATE "refresh_tokens" t SET "permissions" = t."permissions" - 'sites:read' - 'stations:read'
FROM "users" u JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'finance_manager'
WHERE u."id" = t."user_id" AND t."type" = 'api_key' AND jsonb_typeof(t."permissions") = 'array'
  AND t."permissions" ?| ARRAY['sites:read', 'stations:read'];
--> statement-breakpoint
-- Site and station search for the Finance Manager role (D28, owner decision
-- 2026-12-13): its site and station filters search the basic-info lookups. Every
-- user of the role and the scope of each of its API keys gain sites:search and
-- stations:search, nobody else. Granted once: only while no user of the role and
-- no key of one holds either, so a rerun never grants back a removed permission.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "user_permissions" up
    JOIN "users" u ON u."id" = up."user_id"
    JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'finance_manager'
    WHERE up."permission" IN ('sites:search', 'stations:search')
  ) AND NOT EXISTS (
    SELECT 1 FROM "refresh_tokens" t
    JOIN "users" u ON u."id" = t."user_id"
    JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'finance_manager'
    WHERE t."type" = 'api_key' AND jsonb_typeof(t."permissions") = 'array'
      AND t."permissions" ?| ARRAY['sites:search', 'stations:search']
  ) THEN
    INSERT INTO "user_permissions" ("user_id", "permission")
    SELECT u."id", p."permission"
    FROM "users" u
    JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'finance_manager'
    CROSS JOIN (VALUES ('sites:search'), ('stations:search')) AS p("permission")
    ON CONFLICT ("user_id", "permission") DO NOTHING;
    UPDATE "refresh_tokens" t
    SET "permissions" = t."permissions" || '["sites:search", "stations:search"]'::jsonb
    FROM "users" u JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'finance_manager'
    WHERE u."id" = t."user_id" AND t."type" = 'api_key' AND jsonb_typeof(t."permissions") = 'array';
  END IF;
END $$;
--> statement-breakpoint
-- Admins hold every catalog permission (sync-admin-permissions.ts grants them
-- on migrate as well). Runs after the guarded blocks, so the guards see the
-- database as the upgrade found it.
INSERT INTO "user_permissions" ("user_id", "permission")
SELECT u."id", p."permission"
FROM "users" u
JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'admin'
CROSS JOIN (VALUES
  ('invoices:read'), ('invoices:write'), ('creditNotes:read'), ('creditNotes:write'),
  ('tokens:read'), ('tokens:write')
) AS p("permission")
ON CONFLICT ("user_id", "permission") DO NOTHING;
-- end of finance block A

--> statement-breakpoint
-- v0.1.54 finance, block C (GitHub discussion 80): indexes of the invoice list
-- filters. Before block B: its backfill leaves deferred trigger events on invoices,
-- and PostgreSQL refuses CREATE INDEX on a table with pending trigger events.
CREATE INDEX IF NOT EXISTS "idx_invoices_issued_at" ON "invoices" ("issued_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_invoices_due_at_issued" ON "invoices" ("due_at") WHERE status = 'issued';
-- end of finance block C

--> statement-breakpoint
-- v0.1.54 finance, block B (GitHub discussion 80): the payment ledger. A received
-- payment is money that arrived; its allocations assign parts of it to invoices.
-- invoices.amount_paid_cents holds the active allocated sum. One service writes all
-- three. The two invoice audit values below are not used anywhere in this file.
ALTER TYPE "invoice_audit_action" ADD VALUE IF NOT EXISTS 'payment_allocated';
--> statement-breakpoint
ALTER TYPE "invoice_audit_action" ADD VALUE IF NOT EXISTS 'allocation_released';
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "received_payment_audit_action" AS ENUM ('payment_recorded', 'payment_allocated', 'allocation_released', 'payment_reversed', 'refund_recorded');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "received_payment_audit_log" (
  "id" serial PRIMARY KEY NOT NULL,
  "payment_id" text,
  "payment_id_snapshot" text NOT NULL,
  "action" "received_payment_audit_action" NOT NULL,
  "actor" "audit_actor" NOT NULL,
  "actor_user_id" text,
  "actor_driver_id" text,
  "actor_api_key_id" text,
  "actor_label" varchar(100),
  "before" jsonb,
  "after" jsonb,
  "notes" text,
  "via_ai" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payment_audit_payment_id" ON "received_payment_audit_log" ("payment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payment_audit_created_at" ON "received_payment_audit_log" ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "received_payments" (
  "id" text PRIMARY KEY NOT NULL,
  "currency" varchar(3) NOT NULL,
  "amount_cents" integer NOT NULL,
  "received_at" timestamp with time zone NOT NULL,
  "method" varchar(32) NOT NULL,
  "reference" varchar(200),
  "note" varchar(500),
  "payer_driver_id" text REFERENCES "drivers"("id") ON DELETE SET NULL,
  "payer_fleet_id" text REFERENCES "fleets"("id") ON DELETE RESTRICT,
  "refunded_cents" integer DEFAULT 0 NOT NULL,
  "refunded_at" timestamp with time zone,
  "refund_reference" varchar(200),
  "reversed_at" timestamp with time zone,
  "reversed_reason" varchar(500),
  "request_id" uuid,
  "recorded_by_user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "received_payments_amount_check" CHECK ("amount_cents" > 0),
  CONSTRAINT "received_payments_refund_check" CHECK ("refunded_cents" >= 0 AND "refunded_cents" <= "amount_cents" AND ("refunded_cents" = 0 OR "refunded_at" IS NOT NULL)),
  CONSTRAINT "received_payments_method_check" CHECK ("method" IN ('bank_transfer', 'cash', 'direct_debit', 'card_external', 'provider', 'other')),
  CONSTRAINT "received_payments_reversal_check" CHECK (("reversed_at" IS NULL) = ("reversed_reason" IS NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payments_received_at" ON "received_payments" ("received_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payments_payer_driver_id" ON "received_payments" ("payer_driver_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payments_payer_fleet_id" ON "received_payments" ("payer_fleet_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_received_payments_request_id" ON "received_payments" ("request_id") WHERE request_id IS NOT NULL;
--> statement-breakpoint
-- Money a payment provider captured is never refunded or reversed on the ledger (its
-- refunds go through the provider); people cannot move it either (the ledger service).
ALTER TABLE "received_payments" DROP CONSTRAINT IF EXISTS "received_payments_provider_check";
--> statement-breakpoint
ALTER TABLE "received_payments" ADD CONSTRAINT "received_payments_provider_check" CHECK ("method" <> 'provider' OR ("refunded_cents" = 0 AND "reversed_at" IS NULL));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "received_payment_allocations" (
  "id" serial PRIMARY KEY NOT NULL,
  "payment_id" text NOT NULL REFERENCES "received_payments"("id") ON DELETE RESTRICT,
  "invoice_id" text NOT NULL REFERENCES "invoices"("id") ON DELETE RESTRICT,
  "amount_cents" integer NOT NULL,
  "released_at" timestamp with time zone,
  "released_reason" varchar(500),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "received_payment_allocations_amount_check" CHECK ("amount_cents" > 0),
  CONSTRAINT "received_payment_allocations_release_check" CHECK (("released_at" IS NULL) = ("released_reason" IS NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payment_allocations_payment_id" ON "received_payment_allocations" ("payment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payment_allocations_invoice_id" ON "received_payment_allocations" ("invoice_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_received_payment_allocations_active" ON "received_payment_allocations" ("payment_id", "invoice_id") WHERE released_at IS NULL;
--> statement-breakpoint
-- The client request id of each hand write on a payment (allocate, release, reverse,
-- refund), inserted in the write's transaction: a repeat returns the payment as it is.
CREATE TABLE IF NOT EXISTS "received_payment_requests" (
  "request_id" uuid PRIMARY KEY NOT NULL,
  "payment_id" text NOT NULL REFERENCES "received_payments"("id") ON DELETE RESTRICT,
  "action" varchar(16) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "received_payment_requests_action_check" CHECK ("action" IN ('allocate', 'release', 'reverse', 'refund'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payment_requests_payment_id" ON "received_payment_requests" ("payment_id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_received_payment_request_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND public.evtivity_test_cleanup_allowed() THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'payment request ids are never changed or deleted' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payment_requests_frozen ON received_payment_requests;
--> statement-breakpoint
CREATE TRIGGER received_payment_requests_frozen BEFORE UPDATE OR DELETE ON received_payment_requests
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_received_payment_request_frozen();
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "amount_paid_cents" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT IF EXISTS "invoices_amount_paid_check";
--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amount_paid_check" CHECK ("amount_paid_cents" BETWEEN 0 AND GREATEST("total_cents", 0));
--> statement-breakpoint
-- Ledger rows are never deleted (a mistake is reversed), an allocation changes only
-- once, when it is released, and a payment keeps its amount, currency, method and
-- request id, its reversal and every refund recorded on it.
CREATE OR REPLACE FUNCTION public.evtivity_received_payment_allocation_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evtivity_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'payment allocations are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.payment_id, NEW.invoice_id, NEW.amount_cents, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.payment_id, OLD.invoice_id, OLD.amount_cents, OLD.created_at)
     OR OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'a payment allocation changes only when it is released' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payment_allocations_frozen ON received_payment_allocations;
--> statement-breakpoint
CREATE TRIGGER received_payment_allocations_frozen BEFORE UPDATE OR DELETE ON received_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_received_payment_allocation_frozen();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_received_payment_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evtivity_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'received payments are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.amount_cents, NEW.currency, NEW.method, NEW.request_id, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.amount_cents, OLD.currency, OLD.method, OLD.request_id, OLD.created_at)
     OR (OLD.reversed_at IS NOT NULL
         AND (NEW.reversed_at, NEW.reversed_reason) IS DISTINCT FROM (OLD.reversed_at, OLD.reversed_reason))
     OR NEW.refunded_cents < OLD.refunded_cents THEN
    RAISE EXCEPTION 'the amount, reversal and refunds of a received payment are frozen' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payments_frozen ON received_payments;
--> statement-breakpoint
CREATE TRIGGER received_payments_frozen BEFORE UPDATE OR DELETE ON received_payments
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_received_payment_frozen();
--> statement-breakpoint
-- The database layer of the ledger invariants, checked at commit: an invoice's
-- active allocations sum to at most its total, only an issued or paid invoice (never
-- a credit note) holds any, they share its currency, and amount_paid_cents equals
-- their sum. A payment's active allocations plus its refunds stay within its amount,
-- and a reversed payment holds none.
CREATE OR REPLACE FUNCTION public.evtivity_ledger_check_invoice(p_invoice_id text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  inv record;
  active_sum bigint;
  other_currency integer;
BEGIN
  SELECT i.kind, i.status, i.total_cents, i.amount_paid_cents, i.currency INTO inv
  FROM public.invoices i WHERE i.id = p_invoice_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT coalesce(sum(a.amount_cents), 0), count(*) FILTER (WHERE p.currency <> inv.currency)
  INTO active_sum, other_currency
  FROM public.received_payment_allocations a
  JOIN public.received_payments p ON p.id = a.payment_id
  WHERE a.invoice_id = p_invoice_id AND a.released_at IS NULL;
  IF active_sum > 0 AND (inv.kind <> 'invoice' OR inv.status NOT IN ('issued', 'paid')) THEN
    RAISE EXCEPTION 'invoice % cannot hold a payment allocation in status %', p_invoice_id, inv.status
      USING ERRCODE = '23514';
  END IF;
  IF active_sum > GREATEST(inv.total_cents, 0) THEN
    RAISE EXCEPTION 'payment allocations of invoice % exceed its total', p_invoice_id
      USING ERRCODE = '23514';
  END IF;
  IF other_currency > 0 THEN
    RAISE EXCEPTION 'a payment allocated to invoice % is in another currency', p_invoice_id
      USING ERRCODE = '23514';
  END IF;
  IF inv.amount_paid_cents <> active_sum THEN
    RAISE EXCEPTION 'amount_paid_cents of invoice % differs from its payment allocations', p_invoice_id
      USING ERRCODE = '23514';
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_ledger_check_payment(p_payment_id text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  pay record;
  active_sum bigint;
BEGIN
  SELECT p.amount_cents, p.refunded_cents, p.reversed_at INTO pay
  FROM public.received_payments p WHERE p.id = p_payment_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT coalesce(sum(a.amount_cents), 0) INTO active_sum
  FROM public.received_payment_allocations a
  WHERE a.payment_id = p_payment_id AND a.released_at IS NULL;
  IF active_sum + pay.refunded_cents > pay.amount_cents THEN
    RAISE EXCEPTION 'allocations and refunds of payment % exceed its amount', p_payment_id
      USING ERRCODE = '23514';
  END IF;
  IF pay.reversed_at IS NOT NULL AND active_sum > 0 THEN
    RAISE EXCEPTION 'reversed payment % still holds an allocation', p_payment_id
      USING ERRCODE = '23514';
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_ledger_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'received_payment_allocations' THEN
    PERFORM public.evtivity_ledger_check_invoice(NEW.invoice_id);
    PERFORM public.evtivity_ledger_check_payment(NEW.payment_id);
  ELSIF TG_TABLE_NAME = 'received_payments' THEN
    PERFORM public.evtivity_ledger_check_payment(NEW.id);
  ELSE
    PERFORM public.evtivity_ledger_check_invoice(NEW.id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payment_allocations_ledger_check ON received_payment_allocations;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER received_payment_allocations_ledger_check
  AFTER INSERT OR UPDATE ON received_payment_allocations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_ledger_check();
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payments_ledger_check ON received_payments;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER received_payments_ledger_check
  AFTER INSERT OR UPDATE ON received_payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_ledger_check();
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoices_ledger_check ON invoices;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoices_ledger_check
  AFTER UPDATE OF status, amount_paid_cents ON invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_ledger_check();
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoices_ledger_check_insert ON invoices;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoices_ledger_check_insert
  AFTER INSERT ON invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.amount_paid_cents <> 0)
  EXECUTE FUNCTION public.evtivity_ledger_check();
--> statement-breakpoint
-- Every paid invoice gets its ledger rows, so the ledger covers every paid invoice:
-- one payment of its total (method provider when it was created paid with no
-- reference, else bank_transfer with the reference) and one allocation. Only a paid
-- invoice with a total above zero and no active allocation. The payment id derives
-- from the invoice, its paid time and how many allocations it ever had, so a rerun
-- inserts nothing and an invoice whose backfilled payment was reversed gets a new one;
-- no allocation is ever added to a reversed payment. Credit notes never get
-- allocations. Returns how many invoices it covered. This migration runs it once;
-- the daily worker cron invoice-ledger-backfill runs it again, so an invoice a pod of
-- the previous release marks paid during the rolling upgrade is covered too.
CREATE OR REPLACE FUNCTION public.evtivity_backfill_invoice_ledger() RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  covered integer;
BEGIN
  WITH candidates AS (
    SELECT i."id", i."currency", i."total_cents", i."driver_id", i."fleet_id", i."member_billed",
      i."payment_reference", coalesce(i."paid_at", i."issued_at", i."updated_at") AS received_at,
      CASE WHEN i."payment_reference" IS NULL AND i."paid_at" IS NOT DISTINCT FROM i."issued_at"
        THEN 'provider' ELSE 'bank_transfer' END AS method,
      'rpy_' || substr(md5('ledger-backfill:' || i."id" || ':' || coalesce(i."paid_at"::text, '')
        || CASE WHEN n.allocations > 0 THEN ':' || n.allocations::text ELSE '' END), 1, 12) AS payment_id
    FROM public.invoices i
    CROSS JOIN LATERAL (
      SELECT count(*) AS allocations FROM public.received_payment_allocations a WHERE a."invoice_id" = i."id"
    ) n
    WHERE i."status" = 'paid' AND i."kind" = 'invoice' AND i."total_cents" > 0
      AND NOT EXISTS (
        SELECT 1 FROM public.received_payment_allocations a
        WHERE a."invoice_id" = i."id" AND a."released_at" IS NULL
      )
  ),
  todo AS (
    SELECT c.* FROM candidates c
    WHERE NOT EXISTS (
      SELECT 1 FROM public.received_payments p WHERE p."id" = c.payment_id AND p."reversed_at" IS NOT NULL
    )
  ),
  payments AS (
    INSERT INTO public.received_payments ("id", "currency", "amount_cents", "received_at", "method",
      "reference", "payer_driver_id", "payer_fleet_id")
    SELECT t.payment_id, t."currency", t."total_cents", t.received_at, t.method, t."payment_reference",
      CASE WHEN t."fleet_id" IS NULL OR t."member_billed" THEN t."driver_id" END,
      CASE WHEN t."fleet_id" IS NOT NULL AND NOT t."member_billed" THEN t."fleet_id" END
    FROM todo t
    ON CONFLICT ("id") DO NOTHING
  ),
  allocations AS (
    INSERT INTO public.received_payment_allocations ("payment_id", "invoice_id", "amount_cents")
    SELECT t.payment_id, t."id", t."total_cents" FROM todo t
  )
  UPDATE public.invoices i SET "amount_paid_cents" = t."total_cents"
  FROM todo t WHERE i."id" = t."id";
  GET DIAGNOSTICS covered = ROW_COUNT;
  RETURN covered;
END $$;
--> statement-breakpoint
SELECT public.evtivity_backfill_invoice_ledger();
--> statement-breakpoint
INSERT INTO "cronjobs" ("name", "schedule", "status", "next_run_at")
SELECT 'invoice-ledger-backfill', '23 4 * * *', 'pending', now()
WHERE NOT EXISTS (SELECT 1 FROM "cronjobs" WHERE "name" = 'invoice-ledger-backfill');
-- end of finance block B
--> statement-breakpoint
-- v0.1.54 station display templates without the station ID (owner decision 2026-12-14): the
-- Available and Occupied defaults drop the {{stationOcppId}} line in every language. Only a row
-- whose body still equals the previous default exactly is rewritten; an edited template is kept,
-- and a rerun matches nothing. The variable stays available to operators.
UPDATE "station_message_templates" t
SET "body" = d.new_body, "updated_at" = now()
FROM (VALUES
  ('available', 'en',
    E'{{brandLine}}\n{{stationOcppId}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}incl.{{else}}excl.{{/if}} {{taxRatePercent}}% tax\n{{/if}}Plug in to start',
    E'{{brandLine}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}incl.{{else}}excl.{{/if}} {{taxRatePercent}}% tax\n{{/if}}Plug in to start'),
  ('occupied', 'en',
    E'{{brandLine}}\n{{stationOcppId}}\nTap card or open app\nto start charging',
    E'{{brandLine}}\nTap card or open app\nto start charging'),
  ('available', 'de',
    E'{{brandLine}}\n{{stationOcppId}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}inkl.{{else}}zzgl.{{/if}} {{taxRatePercent}} % MwSt.\n{{/if}}Zum Starten einstecken',
    E'{{brandLine}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}inkl.{{else}}zzgl.{{/if}} {{taxRatePercent}} % MwSt.\n{{/if}}Zum Starten einstecken'),
  ('occupied', 'de',
    E'{{brandLine}}\n{{stationOcppId}}\nKarte vorhalten oder\nApp öffnen zum Laden',
    E'{{brandLine}}\nKarte vorhalten oder\nApp öffnen zum Laden'),
  ('available', 'es',
    E'{{brandLine}}\n{{stationOcppId}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}Impuestos incluidos{{else}}Impuestos no incluidos{{/if}} ({{taxRatePercent}} %)\n{{/if}}Conecte para iniciar',
    E'{{brandLine}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}Impuestos incluidos{{else}}Impuestos no incluidos{{/if}} ({{taxRatePercent}} %)\n{{/if}}Conecte para iniciar'),
  ('occupied', 'es',
    E'{{brandLine}}\n{{stationOcppId}}\nAcerque su tarjeta o\nabra la app para cargar',
    E'{{brandLine}}\nAcerque su tarjeta o\nabra la app para cargar'),
  ('available', 'zh',
    E'{{brandLine}}\n{{stationOcppId}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}含税{{else}}不含税{{/if}}（税率 {{taxRatePercent}}%）\n{{/if}}插枪即可开始充电',
    E'{{brandLine}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}含税{{else}}不含税{{/if}}（税率 {{taxRatePercent}}%）\n{{/if}}插枪即可开始充电'),
  ('occupied', 'zh',
    E'{{brandLine}}\n{{stationOcppId}}\n请刷卡或打开应用\n开始充电',
    E'{{brandLine}}\n请刷卡或打开应用\n开始充电'),
  ('available', 'zh-TW',
    E'{{brandLine}}\n{{stationOcppId}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}含稅{{else}}未稅{{/if}}（稅率 {{taxRatePercent}}%）\n{{/if}}插槍即可開始充電',
    E'{{brandLine}}\n{{pricingDisplay}}\n{{#if taxRatePercent}}{{#if pricesIncludeTax}}含稅{{else}}未稅{{/if}}（稅率 {{taxRatePercent}}%）\n{{/if}}插槍即可開始充電'),
  ('occupied', 'zh-TW',
    E'{{brandLine}}\n{{stationOcppId}}\n請感應卡片或開啟 App\n開始充電',
    E'{{brandLine}}\n請感應卡片或開啟 App\n開始充電')
) AS d("state", "language", old_body, new_body)
WHERE t."state" = d."state" AND t."language" = d."language" AND t."body" = d.old_body;
-- end of station display templates without the station ID block
--> statement-breakpoint
-- v0.1.54 station display templates on fewer lines (owner decision 2026-12-15): related
-- text of the default bodies stays on one line ("Contact support {{supportPhone}}"), in every
-- language. Runs after the station ID block above, so a v0.1.53 Occupied default reaches the
-- new body through both. Only a row whose body still equals the previous default exactly is
-- rewritten; an edited template is kept, and a rerun matches nothing.
UPDATE "station_message_templates" t
SET "body" = d.new_body, "updated_at" = now()
FROM (VALUES
  ('occupied', 'en',
    E'{{brandLine}}\nTap card or open app\nto start charging',
    E'{{brandLine}}\nTap card or open app to start charging'),
  ('reserved', 'en',
    E'{{brandLine}}\nReserved\n{{#if driverFirstName}}for {{driverFirstName}}{{/if}}\nuntil {{reservationExpiresAt}}',
    E'{{brandLine}}\nReserved{{#if driverFirstName}} for {{driverFirstName}}{{/if}} until {{reservationExpiresAt}}'),
  ('faulted', 'en',
    E'{{brandLine}}\nStation fault\nContact support\n{{supportPhone}}',
    E'{{brandLine}}\nStation fault\nContact support {{supportPhone}}'),
  ('payment_required', 'en',
    E'Add a payment method\nin the app to start charging.\n{{companyName}}',
    E'Add a payment method in the app to start charging.\n{{companyName}}'),
  ('guest_unauthorized', 'en',
    E'Guest payment not authorized.\nScan the QR code\nto restart checkout.',
    E'Guest payment not authorized.\nScan the QR code to restart checkout.'),
  ('unauthorized', 'en',
    E'Tap your RFID card\nor scan the QR code\nto authorize charging.',
    E'Tap your RFID card or scan the QR code to authorize charging.'),
  ('card_charge_scope', 'en',
    E'Card not allowed\nat this station.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}',
    E'Card not allowed at this station.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}'),
  ('terminal_card', 'en',
    E'Pay by card\nPresent your card\non the payment reader\nHold: {{terminalAmount}}',
    E'Pay by card\nPresent your card on the payment reader\nHold: {{terminalAmount}}'),
  ('occupied', 'de',
    E'{{brandLine}}\nKarte vorhalten oder\nApp öffnen zum Laden',
    E'{{brandLine}}\nKarte vorhalten oder App öffnen zum Laden'),
  ('reserved', 'de',
    E'{{brandLine}}\nReserviert\n{{#if driverFirstName}}für {{driverFirstName}}{{/if}}\nbis {{reservationExpiresAt}}',
    E'{{brandLine}}\nReserviert{{#if driverFirstName}} für {{driverFirstName}}{{/if}} bis {{reservationExpiresAt}}'),
  ('faulted', 'de',
    E'{{brandLine}}\nStörung\nSupport kontaktieren\n{{supportPhone}}',
    E'{{brandLine}}\nStörung\nSupport kontaktieren {{supportPhone}}'),
  ('payment_required', 'de',
    E'Zahlungsmittel in der App\nhinzufügen, um zu laden.\n{{companyName}}',
    E'Zahlungsmittel in der App hinzufügen, um zu laden.\n{{companyName}}'),
  ('guest_unauthorized', 'de',
    E'Gastzahlung nicht autorisiert.\nQR-Code scannen,\num neu zu starten.',
    E'Gastzahlung nicht autorisiert.\nQR-Code scannen, um neu zu starten.'),
  ('unauthorized', 'de',
    E'RFID-Karte vorhalten\noder QR-Code scannen,\num das Laden freizugeben.',
    E'RFID-Karte vorhalten oder QR-Code scannen, um das Laden freizugeben.'),
  ('card_charge_scope', 'de',
    E'Karte an dieser Station\nnicht zugelassen.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}',
    E'Karte an dieser Station nicht zugelassen.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}'),
  ('occupied', 'es',
    E'{{brandLine}}\nAcerque su tarjeta o\nabra la app para cargar',
    E'{{brandLine}}\nAcerque su tarjeta o abra la app para cargar'),
  ('reserved', 'es',
    E'{{brandLine}}\nReservado\n{{#if driverFirstName}}para {{driverFirstName}}{{/if}}\nhasta {{reservationExpiresAt}}',
    E'{{brandLine}}\nReservado{{#if driverFirstName}} para {{driverFirstName}}{{/if}} hasta {{reservationExpiresAt}}'),
  ('faulted', 'es',
    E'{{brandLine}}\nFallo en la estación\nContacte con soporte\n{{supportPhone}}',
    E'{{brandLine}}\nFallo en la estación\nContacte con soporte {{supportPhone}}'),
  ('payment_required', 'es',
    E'Añada un método de pago\nen la app para cargar.\n{{companyName}}',
    E'Añada un método de pago en la app para cargar.\n{{companyName}}'),
  ('guest_unauthorized', 'es',
    E'Pago de invitado no autorizado.\nEscanee el código QR\npara reiniciar el pago.',
    E'Pago de invitado no autorizado.\nEscanee el código QR para reiniciar el pago.'),
  ('unauthorized', 'es',
    E'Acerque su tarjeta RFID\no escanee el código QR\npara autorizar la carga.',
    E'Acerque su tarjeta RFID o escanee el código QR para autorizar la carga.'),
  ('card_charge_scope', 'es',
    E'Tarjeta no permitida\nen esta estación.\n{{#if supportPhone}}Soporte: {{supportPhone}}{{/if}}',
    E'Tarjeta no permitida en esta estación.\n{{#if supportPhone}}Soporte: {{supportPhone}}{{/if}}'),
  ('occupied', 'zh',
    E'{{brandLine}}\n请刷卡或打开应用\n开始充电',
    E'{{brandLine}}\n请刷卡或打开应用开始充电'),
  ('reserved', 'zh',
    E'{{brandLine}}\n已预约\n{{#if driverFirstName}}预约人：{{driverFirstName}}{{/if}}\n保留至 {{reservationExpiresAt}}',
    E'{{brandLine}}\n已预约{{#if driverFirstName}}（预约人：{{driverFirstName}}）{{/if}}，保留至 {{reservationExpiresAt}}'),
  ('faulted', 'zh',
    E'{{brandLine}}\n充电桩故障\n请联系客服\n{{supportPhone}}',
    E'{{brandLine}}\n充电桩故障\n请联系客服 {{supportPhone}}'),
  ('payment_required', 'zh',
    E'请在应用中添加\n支付方式后充电。\n{{companyName}}',
    E'请在应用中添加支付方式后充电。\n{{companyName}}'),
  ('guest_unauthorized', 'zh',
    E'访客支付未获授权。\n请扫描二维码\n重新结账。',
    E'访客支付未获授权。\n请扫描二维码重新结账。'),
  ('unauthorized', 'zh',
    E'请刷 RFID 卡\n或扫描二维码\n授权充电。',
    E'请刷 RFID 卡或扫描二维码授权充电。'),
  ('occupied', 'zh-TW',
    E'{{brandLine}}\n請感應卡片或開啟 App\n開始充電',
    E'{{brandLine}}\n請感應卡片或開啟 App 開始充電'),
  ('reserved', 'zh-TW',
    E'{{brandLine}}\n已預約\n{{#if driverFirstName}}預約人：{{driverFirstName}}{{/if}}\n保留至 {{reservationExpiresAt}}',
    E'{{brandLine}}\n已預約{{#if driverFirstName}}（預約人：{{driverFirstName}}）{{/if}}，保留至 {{reservationExpiresAt}}'),
  ('faulted', 'zh-TW',
    E'{{brandLine}}\n充電樁故障\n請聯絡客服\n{{supportPhone}}',
    E'{{brandLine}}\n充電樁故障\n請聯絡客服 {{supportPhone}}'),
  ('payment_required', 'zh-TW',
    E'請在 App 中新增\n付款方式後充電。\n{{companyName}}',
    E'請在 App 中新增付款方式後充電。\n{{companyName}}'),
  ('guest_unauthorized', 'zh-TW',
    E'訪客付款未獲授權。\n請掃描 QR 碼\n重新結帳。',
    E'訪客付款未獲授權。\n請掃描 QR 碼重新結帳。'),
  ('unauthorized', 'zh-TW',
    E'請感應 RFID 卡\n或掃描 QR 碼\n授權充電。',
    E'請感應 RFID 卡或掃描 QR 碼授權充電。')
) AS d("state", "language", old_body, new_body)
WHERE t."state" = d."state" AND t."language" = d."language" AND t."body" = d.old_body;
-- end of station display templates on fewer lines block
--> statement-breakpoint
-- Station display delivery block (features/station-message.md, "Delivery rule"):
-- before this release a station_message_pushes row was written when the
-- command was published, not when the station accepted it, so a stored row
-- does not prove the station holds that screen and its matching content hash
-- skipped the slot on every later render. Every row is cleared; the next
-- render of each station (a status change, a boot, a configuration change, the
-- charging cron tick) sends its slots again and records only what the station
-- accepts. A rerun of this file clears rows the new code wrote, which costs
-- one resend per station at its next render and nothing else.
DELETE FROM "station_message_pushes";
-- end of station display delivery block
--> statement-breakpoint
-- Client action log block: the server now redacts the metadata a CSMS or
-- portal client reports and marks the entry with "bodyRedacted". The body of
-- older client entries, which lack the mark, is removed, so every client entry
-- follows the same rule. A rerun finds no unmarked body and changes nothing.
UPDATE "access_logs"
SET "metadata" = "metadata" - 'body'
WHERE "category" IN ('action', 'portal')
  AND jsonb_typeof("metadata") = 'object'
  AND "metadata" ? 'body'
  AND NOT ("metadata" ? 'bodyRedacted');
--> statement-breakpoint
-- API log rows follow the current name and content rules for "hmacKey" and a
-- PEM "clientKey"; a rerun finds only redacted values.
UPDATE "access_logs"
SET "metadata" = jsonb_set("metadata", '{hmacKey}', '"[REDACTED]"')
WHERE "category" = 'api'
  AND jsonb_typeof("metadata") = 'object'
  AND "metadata" ? 'hmacKey'
  AND "metadata" ->> 'hmacKey' IS DISTINCT FROM '[REDACTED]';
--> statement-breakpoint
UPDATE "access_logs"
SET "metadata" = jsonb_set("metadata", '{clientKey}', '"[REDACTED]"')
WHERE "category" = 'api'
  AND jsonb_typeof("metadata") = 'object'
  AND "metadata" ->> 'clientKey' ~ '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----';
-- end of client action log block
--> statement-breakpoint
-- The device model report (GetBaseReport FullInventory) the CSMS asks an OCPP
-- 2.x station for after it learns a connector by auto-discovery: the request
-- id, the completed report and a NotSupported answer with the firmware then.
CREATE TABLE IF NOT EXISTS "station_inventory_reports" (
  "station_id" text PRIMARY KEY NOT NULL REFERENCES "charging_stations"("id") ON DELETE CASCADE,
  "request_id" integer,
  "requested_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "not_supported_at" timestamp with time zone,
  "not_supported_firmware" varchar(255),
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- List page size (owner 2026-12-15): the rows per page of every paged list in
-- the CSMS and the driver portal, one setting per device class (desktop from
-- 1280 px, tablet from 768 px, mobile below). 10 keeps the size most lists
-- used before this setting.
INSERT INTO settings ("key", "value") VALUES
  ('system.listPageSize.desktop', '10'::jsonb),
  ('system.listPageSize.tablet', '10'::jsonb),
  ('system.listPageSize.mobile', '10'::jsonb)
ON CONFLICT ("key") DO NOTHING;
-- end of list page size block
--> statement-breakpoint
-- Local Controllers (plan 2026-12-12-evtivity-local-controller, D3, D4): a
-- charging_stations row of kind 'local_controller' plus its local_controllers
-- row; members carry local_controller_id; one panel subtree per controller.
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "kind" varchar(24) DEFAULT 'station' NOT NULL;
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "local_controller_id" text;
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "local_controller_reported_at" timestamp with time zone;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charging_stations" ADD CONSTRAINT "charging_stations_local_controller_id_charging_stations_id_fk"
    FOREIGN KEY ("local_controller_id") REFERENCES "charging_stations"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charging_stations" ADD CONSTRAINT "charging_stations_kind_check"
    CHECK ("kind" IN ('station', 'local_controller'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charging_stations" ADD CONSTRAINT "charging_stations_local_controller_member_check"
    CHECK ("local_controller_id" IS NULL OR "kind" = 'station');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charging_stations" ADD CONSTRAINT "charging_stations_local_controller_site_check"
    CHECK ("kind" <> 'local_controller' OR "site_id" IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_charging_stations_local_controller"
  ON "charging_stations" ("local_controller_id") WHERE local_controller_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "local_controllers" (
  "station_id" text PRIMARY KEY NOT NULL REFERENCES "charging_stations"("id") ON DELETE CASCADE,
  "dns_name" varchar(253) NOT NULL,
  "lc_url" varchar(512),
  "lc_port" integer,
  "lc_tls_port" integer,
  "functions" varchar(128),
  "other_certificate_enabled" boolean DEFAULT false NOT NULL,
  "reported_at" timestamp with time zone,
  "member_list_hash" varchar(64),
  "member_list_accepted_at" timestamp with time zone,
  "zone_config_hash" varchar(64),
  "zone_status" jsonb,
  "zone_status_at" timestamp with time zone,
  "certificate_alert_days" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "local_controllers_dns_name_unique" UNIQUE ("dns_name")
);
--> statement-breakpoint
ALTER TABLE "panels" ADD COLUMN IF NOT EXISTS "local_controller_id" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "panels" ADD CONSTRAINT "panels_local_controller_id_charging_stations_id_fk"
    FOREIGN KEY ("local_controller_id") REFERENCES "charging_stations"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_panels_local_controller"
  ON "panels" ("local_controller_id") WHERE local_controller_id IS NOT NULL;
-- end of local controller block
--> statement-breakpoint
-- The Local Controllers switch (owner decision 2026-12-15): off by default,
-- inserted once, never rewritten.
INSERT INTO "settings" ("key", "value") VALUES ('localController.enabled', 'false'::jsonb)
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
-- Local Controller CA (owner decision 2026-12-15): a DNS name change holds the
-- automatic signing until one manual Sign Certificate.
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "auto_sign_held" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Local Controller phase 4 follow-ups: the functions the CSMS sets, the
-- recovery alert claim, the held TransactionEvents, and the list a station
-- accepted (the base of a Differential local list update).
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "configured_functions" varchar(128) DEFAULT 'AuthorizationCache,LocalAuthorizationList' NOT NULL;
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "offline_alert_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "held_messages" jsonb;
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "held_messages_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "station_local_auth_versions" ADD COLUMN IF NOT EXISTS "synced_version" integer;
--> statement-breakpoint
ALTER TABLE "station_local_auth_versions" ADD COLUMN IF NOT EXISTS "synced_list" jsonb;
--> statement-breakpoint
ALTER TABLE "station_local_auth_versions" ADD COLUMN IF NOT EXISTS "push_lease_id" text;
--> statement-breakpoint
ALTER TABLE "station_local_auth_versions" ADD COLUMN IF NOT EXISTS "push_lease_until" timestamp with time zone;
--> statement-breakpoint
-- Local Controller phase 6: a firmware campaign can serve its controller
-- members from their controller (PublishFirmware), one publication per
-- campaign and controller.
ALTER TABLE "firmware_campaigns" ADD COLUMN IF NOT EXISTS "serve_from_local_controller" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "firmware_campaigns" ADD COLUMN IF NOT EXISTS "firmware_checksum" varchar(32);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "firmware_campaign_publications" (
  "id" serial PRIMARY KEY NOT NULL,
  "campaign_id" text NOT NULL,
  "controller_station_id" text NOT NULL,
  "request_id" integer NOT NULL,
  "status" varchar(32) DEFAULT 'Pending' NOT NULL,
  "location" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "firmware_campaign_publications" ADD CONSTRAINT "firmware_campaign_publications_campaign_id_fk"
    FOREIGN KEY ("campaign_id") REFERENCES "firmware_campaigns"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "firmware_campaign_publications" ADD CONSTRAINT "firmware_campaign_publications_controller_fk"
    FOREIGN KEY ("controller_station_id") REFERENCES "charging_stations"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_firmware_campaign_publications_campaign_controller"
  ON "firmware_campaign_publications" ("campaign_id", "controller_station_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_firmware_campaign_publications_controller_request"
  ON "firmware_campaign_publications" ("controller_station_id", "request_id");
--> statement-breakpoint
ALTER TABLE "firmware_campaign_stations" ADD COLUMN IF NOT EXISTS "publication_id" integer;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "firmware_campaign_stations" ADD CONSTRAINT "firmware_campaign_stations_publication_id_fk"
    FOREIGN KEY ("publication_id") REFERENCES "firmware_campaign_publications"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_firmware_campaign_stations_publication"
  ON "firmware_campaign_stations" ("publication_id") WHERE publication_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "local_controller_flag_cleared_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_sim_sessions_ended" ON "sim_sessions" ("ended_at");
--> statement-breakpoint
-- Dynamic QR code settings (owner decisions 2026-12-17, Settings > Payment):
-- the EVSE hold after a valid scan (NotifyWebPaymentStarted, on by default for
-- new and existing installs, 180 s) and the defaults of a new setup. Inserted
-- once, never rewritten.
INSERT INTO settings ("key", "value") VALUES
  ('webPayments.holdEvse.enabled', 'true'::jsonb),
  ('webPayments.holdEvse.seconds', '180'::jsonb),
  ('webPayments.qr.validitySeconds', '60'::jsonb),
  ('webPayments.qr.length', '8'::jsonb),
  ('webPayments.qr.codeQuality', '""'::jsonb)
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
ALTER TABLE "station_web_payment_configs" ADD COLUMN IF NOT EXISTS "qr_code_quality" varchar(10);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "station_web_payment_holds" (
  "station_id" text NOT NULL,
  "evse_id" integer NOT NULL,
  "held_until" timestamp with time zone NOT NULL,
  "code_started_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "station_web_payment_holds_station_id_evse_id_pk" PRIMARY KEY ("station_id", "evse_id")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "station_web_payment_holds" ADD CONSTRAINT "station_web_payment_holds_station_id_charging_stations_id_fk"
    FOREIGN KEY ("station_id") REFERENCES "charging_stations"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- One code interval holds at most one EVSE of a station (release review OO-L3).
CREATE TABLE IF NOT EXISTS "station_web_payment_hold_codes" (
  "station_id" text NOT NULL,
  "code_started_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "station_web_payment_hold_codes_station_id_code_started_at_pk" PRIMARY KEY ("station_id", "code_started_at")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "station_web_payment_hold_codes" ADD CONSTRAINT "station_web_payment_hold_codes_station_id_charging_stations_id_fk"
    FOREIGN KEY ("station_id") REFERENCES "charging_stations"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- end of dynamic QR code settings block
--> statement-breakpoint
-- SIM attachment hand-off on a station site move (release review AZ-M2): the
-- detach reason site_moved. Dropped and added again, so a rerun keeps one
-- constraint with every reason.
ALTER TABLE "sim_attachments" DROP CONSTRAINT IF EXISTS "sim_attachments_detach_reason_check";
--> statement-breakpoint
ALTER TABLE "sim_attachments" ADD CONSTRAINT "sim_attachments_detach_reason_check"
  CHECK ("detach_reason" IS NULL OR "detach_reason" IN ('detached', 'iccid_changed', 'replaced', 'displaced', 'deactivated', 'site_moved'));
-- end of SIM site move block

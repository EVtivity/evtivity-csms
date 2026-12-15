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

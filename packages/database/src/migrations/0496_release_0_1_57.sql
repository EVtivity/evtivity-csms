-- v0.1.57 release migration. Idempotent: every statement can run again.

-- v0.1.57 site dynamic QR codes block: the newest dynamic QR code change of
-- each station (one row per station), its claim and its result. Starts empty.
CREATE TABLE IF NOT EXISTS "station_web_payment_changes" (
  "station_id" text PRIMARY KEY NOT NULL,
  "action" varchar(10) NOT NULL,
  "status" varchar(10) NOT NULL,
  "reason" varchar(32),
  "batch_id" text,
  "batch_site_id" text,
  "unconfirmed" boolean DEFAULT false NOT NULL,
  "not_supported_at" timestamp with time zone,
  "claim_token" text NOT NULL,
  "lease_until" timestamp with time zone,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "station_web_payment_changes_action_check" CHECK ("action" IN ('enable', 'disable')),
  CONSTRAINT "station_web_payment_changes_status_check" CHECK ("status" IN ('queued', 'running', 'done', 'failed', 'skipped'))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "station_web_payment_changes" ADD CONSTRAINT "station_web_payment_changes_station_id_charging_stations_id_fk"
    FOREIGN KEY ("station_id") REFERENCES "charging_stations"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- end of site dynamic QR codes block
--> statement-breakpoint
-- v0.1.57 unused OCPP settings block: nothing reads these two keys.
DELETE FROM "settings" WHERE "key" IN ('ocpp.connectionTimeout', 'ocpp.resetRetries');
--> statement-breakpoint
-- v0.1.57 site layout designer block: the saved design of each site (one row,
-- the latest only) and the floor plan pictures it names.
CREATE TABLE IF NOT EXISTS "site_layout_designs" (
  "site_id" text PRIMARY KEY NOT NULL,
  "document" jsonb NOT NULL,
  "schema_version" integer NOT NULL,
  "revision" integer NOT NULL,
  "updated_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_layout_designs" ADD CONSTRAINT "site_layout_designs_site_id_sites_id_fk"
    FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_layout_designs" ADD CONSTRAINT "site_layout_designs_document_check"
    CHECK (jsonb_typeof("document") = 'object');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_layout_designs" ADD CONSTRAINT "site_layout_designs_schema_version_check"
    CHECK ("schema_version" >= 1);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_layout_designs" ADD CONSTRAINT "site_layout_designs_revision_check"
    CHECK ("revision" >= 1);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "site_layout_floor_plans" (
  "id" text PRIMARY KEY NOT NULL,
  "site_id" text NOT NULL,
  "s3_key" text NOT NULL,
  "s3_bucket" text NOT NULL,
  "file_name" varchar(255) NOT NULL,
  "file_size" integer NOT NULL,
  "content_type" varchar(100) NOT NULL,
  "uploaded_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "site_layout_floor_plans_s3_key_unique" UNIQUE("s3_key")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_layout_floor_plans" ADD CONSTRAINT "site_layout_floor_plans_site_id_sites_id_fk"
    FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_site_layout_floor_plans_site" ON "site_layout_floor_plans" ("site_id");
-- end of site layout designer block
--> statement-breakpoint
-- v0.1.57 site layout floor plan ids: an internal database that ran the
-- pre-release build may still hold a uuid column; it turns into text once (the
-- rows keep their ids).
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'site_layout_floor_plans'
      AND column_name = 'id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE "site_layout_floor_plans" ALTER COLUMN "id" DROP DEFAULT;
    ALTER TABLE "site_layout_floor_plans" ALTER COLUMN "id" TYPE text USING "id"::text;
  END IF;
END $$;
-- end of site layout floor plan id block
--> statement-breakpoint
-- v0.1.57 site type block: the site type and the charger placement get columns
-- of their own, filled from the layout settings of earlier releases; the
-- places a saved design was made from (base) and the lot row picked for a
-- solar carport too. sites.layout_settings, station_layout_positions and
-- station_unit_board_positions stay for one release, unread, so going back to
-- v0.1.56 keeps the layouts. The designs themselves are written right after
-- the migrations (packages/database/src/convert-site-layouts.ts), which sets
-- layout_converted_at.
ALTER TABLE "sites" ADD COLUMN IF NOT EXISTS "site_type" varchar(20) DEFAULT 'parking_lot' NOT NULL;
--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN IF NOT EXISTS "charger_placement" varchar(20) DEFAULT 'islands' NOT NULL;
--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN IF NOT EXISTS "layout_converted_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "sites" SET
  "site_type" = CASE WHEN "layout_settings"->>'siteType' IN ('office_retail', 'curbside', 'depot', 'custom')
    THEN "layout_settings"->>'siteType' ELSE 'parking_lot' END,
  "charger_placement" = CASE WHEN "layout_settings"->>'chargerPlacement' = 'lot_edge'
    AND COALESCE("layout_settings"->>'siteType', 'parking_lot') = 'parking_lot'
    THEN 'lot_edge' ELSE 'islands' END
WHERE "layout_settings" IS NOT NULL AND "layout_converted_at" IS NULL;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sites" ADD CONSTRAINT "sites_site_type_check"
    CHECK ("site_type" IN ('parking_lot', 'office_retail', 'curbside', 'depot', 'custom'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "sites" ADD CONSTRAINT "sites_charger_placement_check"
    CHECK ("charger_placement" = 'islands' OR ("charger_placement" = 'lot_edge' AND "site_type" = 'parking_lot'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "site_layout_floor_plans" ADD COLUMN IF NOT EXISTS "unnamed_since" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "site_layout_designs" ADD COLUMN IF NOT EXISTS "base" jsonb;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_layout_designs" ADD CONSTRAINT "site_layout_designs_base_check"
    CHECK ("base" IS NULL OR jsonb_typeof("base") = 'object');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "site_energy_assets" ADD COLUMN IF NOT EXISTS "carport_row" integer;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_energy_assets" ADD CONSTRAINT "site_energy_assets_carport_row_check"
    CHECK ("carport_row" IS NULL OR ("type" = 'solar' AND "carport_row" BETWEEN 0 AND 100));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- When a station moved to its site (the day replay shows nothing from before; null: it
-- was created there). Until now the creation time of its layout position.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'charging_stations'
      AND column_name = 'site_since'
  ) THEN
    ALTER TABLE "charging_stations" ADD COLUMN "site_since" timestamp with time zone;
    UPDATE "charging_stations" s SET "site_since" = p."created_at"
      FROM "station_layout_positions" p
      WHERE p."station_id" = s."id" AND p."site_id" = s."site_id"
        AND p."created_at" > s."created_at";
  END IF;
END $$;
-- end of site type block
--> statement-breakpoint
-- v0.1.57 Local Controller installers block: how a controller is installed (null: not reported
-- yet, which counts as the container image) and its one open setup code, kept as a hash.
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "install_kind" varchar(8);
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "platform" varchar(32);
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "release_base_url" varchar(512);
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "package_version" varchar(64);
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "setup_code_hash" varchar(64);
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "setup_code_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "setup_code_password_ref" varchar(64);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "local_controllers" ADD CONSTRAINT "local_controllers_install_kind_check"
    CHECK ("install_kind" IS NULL OR "install_kind" IN ('image', 'native'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES ('localController.csmsRootCa', '""'::jsonb)
ON CONFLICT ("key") DO NOTHING;
-- end of Local Controller installers block
--> statement-breakpoint
-- v0.1.57 firmware campaign block: a blocked station can never report, so its open campaign
-- rows kept the campaign open. They end as failed, and a campaign without an open
-- station is completed.
UPDATE "firmware_campaign_stations" fcs
SET "status" = 'failed', "error_info" = 'StationBlocked', "updated_at" = now()
FROM "charging_stations" cs, "firmware_campaigns" fc
WHERE cs."id" = fcs."station_id" AND cs."onboarding_status" = 'blocked'
  AND fc."id" = fcs."campaign_id" AND fc."status" = 'active'
  AND fcs."status" NOT IN ('installed', 'failed');
--> statement-breakpoint
UPDATE "firmware_campaigns" fc
SET "status" = 'completed', "updated_at" = now()
WHERE fc."status" = 'active'
  AND EXISTS (
    SELECT 1 FROM "firmware_campaign_stations" fcs
    WHERE fcs."campaign_id" = fc."id" AND fcs."error_info" = 'StationBlocked'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "firmware_campaign_stations" fcs
    WHERE fcs."campaign_id" = fc."id" AND fcs."status" NOT IN ('installed', 'failed')
  );
-- end of firmware campaign block
--> statement-breakpoint
-- v0.1.57 driver portal block: one row per start key of a guest page, so a guest whose
-- connection dropped finds the started session instead of starting a second one.
CREATE TABLE IF NOT EXISTS "guest_start_requests" (
  "key_hash" varchar(64) PRIMARY KEY NOT NULL,
  "station_ocpp_id" varchar(255) NOT NULL,
  "evse_id" integer NOT NULL,
  "session_token" varchar(64),
  "received_at" timestamp with time zone DEFAULT now() NOT NULL,
  "settled_at" timestamp with time zone,
  "refusal_code" varchar(64),
  "hold_released" boolean,
  CONSTRAINT "guest_start_requests_session_token_unique" UNIQUE ("session_token")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_guest_start_requests_received"
  ON "guest_start_requests" ("received_at");
--> statement-breakpoint
ALTER TABLE "guest_sessions"
  ADD COLUMN IF NOT EXISTS "email_changes" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "link_token_hash" varchar(64);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_guest_sessions_link_token"
  ON "guest_sessions" ("link_token_hash");
--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "pending_email" varchar(255);
--> statement-breakpoint
ALTER TABLE "user_tokens" ADD COLUMN IF NOT EXISTS "email_hash" varchar(64);
-- end of driver portal block
--> statement-breakpoint
-- v0.1.57 session renewal block: the sign-in a refresh token comes from and the token that
-- replaced it, so a client whose answer was lost may renew again and a sign-out reaches every
-- token of the sign-in, and two audit actions (no statement here uses them). Stored tokens stay
-- null: a token from before has no known successor, and gets its sign-in at its next renewal.
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "family_id" uuid;
--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "replaced_by_id" integer;
--> statement-breakpoint
ALTER TYPE "driver_audit_action" ADD VALUE IF NOT EXISTS 'session_renewal_repeated';
--> statement-breakpoint
ALTER TYPE "driver_audit_action" ADD VALUE IF NOT EXISTS 'session_token_reused';
--> statement-breakpoint
ALTER TYPE "user_audit_action" ADD VALUE IF NOT EXISTS 'session_renewal_repeated';
--> statement-breakpoint
ALTER TYPE "user_audit_action" ADD VALUE IF NOT EXISTS 'session_token_reused';
-- end of session renewal block
--> statement-breakpoint
-- v0.1.57 invoice dates block: the company timezone an invoice was issued in, which its dates
-- print in. Invoices issued before stay null and keep printing in UTC, as they were issued.
ALTER TABLE "invoice_snapshots" ADD COLUMN IF NOT EXISTS "time_zone" varchar(64);
-- end of invoice dates block
--> statement-breakpoint
-- v0.1.57 OCPP core fixes block.
-- Periodic event streams arrive now (OCPP 2.1 SEND): the time their values count from, and
-- the index of the retention prune.
ALTER TABLE "periodic_event_streams" ADD COLUMN IF NOT EXISTS "base_time" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_periodic_event_streams_created_at" ON "periodic_event_streams" ("created_at");
--> statement-breakpoint
-- When the CSMS last asked the station to stop the session; asked again while it charges on.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "stop_requested_at" timestamp with time zone;
--> statement-breakpoint
-- Plausible meter values: the judge state of a session, the mark for the operator, the
-- rating a connector was marked for, and the message queue of a station. All null: a
-- session that is open while this runs is judged with its stored start and registers.
ALTER TABLE "charging_sessions"
  ADD COLUMN IF NOT EXISTS "meter_prev_wh" numeric,
  ADD COLUMN IF NOT EXISTS "meter_prev_offset_wh" numeric,
  ADD COLUMN IF NOT EXISTS "clock_offset_ms" bigint,
  ADD COLUMN IF NOT EXISTS "start_floor_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "start_received_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "judged_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "implausible" varchar(16),
  ADD COLUMN IF NOT EXISTS "implausible_details" jsonb,
  ADD COLUMN IF NOT EXISTS "implausible_checked_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "implausible_checked_by" text;
--> statement-breakpoint
ALTER TYPE "session_audit_action" ADD VALUE IF NOT EXISTS 'billing_checked';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_charging_sessions_implausible" ON "charging_sessions" ("started_at")
  WHERE "implausible" IS NOT NULL AND "implausible_checked_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN IF NOT EXISTS "rating_exceeded_kw" numeric;
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "queue_empty_at" timestamp with time zone;
-- end of OCPP core fixes block
--> statement-breakpoint
-- v0.1.57 support reply block: the key a dashboard gives one reply, so a repeated Send finds
-- the message it already sent. Older messages and other clients have none.
ALTER TABLE "support_case_messages" ADD COLUMN IF NOT EXISTS "send_id" uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_support_case_messages_send_id" ON "support_case_messages" USING btree ("case_id","send_id");
-- end of support reply block
--> statement-breakpoint
-- v0.1.57 driver MFA reset block: an operator turns off the MFA of a driver who lost it.
ALTER TYPE "driver_audit_action" ADD VALUE IF NOT EXISTS 'mfa_reset';
-- end of driver MFA reset block
--> statement-breakpoint
-- v0.1.57 user unlock block: an administrator lifts the sign-in lock of a user.
ALTER TYPE "user_audit_action" ADD VALUE IF NOT EXISTS 'account_unlocked';
-- end of user unlock block
--> statement-breakpoint
-- v0.1.57 deleted vehicle block: year, make and model of a vehicle on its past sessions,
-- written when the vehicle is deleted, with its owner, whose erasure clears both. Sessions
-- of a vehicle deleted before stay null: its name is gone.
ALTER TABLE "charging_sessions"
  ADD COLUMN IF NOT EXISTS "deleted_vehicle_name" varchar(255),
  ADD COLUMN IF NOT EXISTS "deleted_vehicle_driver_id" text;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'charging_sessions_deleted_vehicle_driver_id_drivers_id_fk') THEN
    ALTER TABLE "charging_sessions" ADD CONSTRAINT "charging_sessions_deleted_vehicle_driver_id_drivers_id_fk"
      FOREIGN KEY ("deleted_vehicle_driver_id") REFERENCES "drivers"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_sessions_deleted_vehicle_driver_id" ON "charging_sessions" ("deleted_vehicle_driver_id")
  WHERE deleted_vehicle_driver_id IS NOT NULL;
-- end of deleted vehicle block
--> statement-breakpoint
-- v0.1.57 in service block: the first status or session of each EVSE, for the NEVI uptime.
-- The status log is pruned after 30 days, so the date is kept on the EVSE. Two triggers write
-- it, whichever process or seed logs the status, and only ever move it earlier.
ALTER TABLE "evses" ADD COLUMN IF NOT EXISTS "in_service_since" timestamp with time zone;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION evse_in_service_from_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE evses SET in_service_since = NEW.timestamp
  WHERE station_id = NEW.station_id AND evse_id = NEW.evse_id
    AND (in_service_since IS NULL OR in_service_since > NEW.timestamp);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION evse_in_service_from_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE evses SET in_service_since = NEW.started_at
  WHERE id = NEW.evse_id
    AND (in_service_since IS NULL OR in_service_since > NEW.started_at);
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS port_status_log_evse_in_service ON port_status_log;
--> statement-breakpoint
CREATE TRIGGER port_status_log_evse_in_service AFTER INSERT ON port_status_log
  FOR EACH ROW EXECUTE FUNCTION evse_in_service_from_status();
--> statement-breakpoint
DROP TRIGGER IF EXISTS charging_sessions_evse_in_service ON charging_sessions;
--> statement-breakpoint
CREATE TRIGGER charging_sessions_evse_in_service AFTER INSERT ON charging_sessions
  FOR EACH ROW WHEN (NEW.evse_id IS NOT NULL AND NEW.started_at IS NOT NULL)
  EXECUTE FUNCTION evse_in_service_from_session();
--> statement-breakpoint
-- The EVSEs of before: the earliest that is still known. An EVSE that never reported a status
-- nor charged stays null. A second run finds the rest filled.
-- A session that claims to have started more than 30 days before it was stored came from a
-- station with a wrong clock: the day it was stored counts.
UPDATE evses e SET in_service_since = LEAST(l.first_at, s.first_at, e.created_at)
FROM evses e2
LEFT JOIN (SELECT station_id, evse_id, min(timestamp) AS first_at FROM port_status_log GROUP BY 1, 2) l
  ON l.station_id = e2.station_id AND l.evse_id = e2.evse_id
LEFT JOIN (SELECT evse_id, min(CASE WHEN started_at > created_at - interval '30 days' THEN started_at ELSE created_at END) AS first_at
  FROM charging_sessions WHERE evse_id IS NOT NULL GROUP BY 1) s
  ON s.evse_id = e2.id
WHERE e2.id = e.id AND e.in_service_since IS NULL
  AND (l.first_at IS NOT NULL OR s.first_at IS NOT NULL
    OR EXISTS (SELECT 1 FROM connectors c WHERE c.evse_id = e.id AND c.status_reported_at IS NOT NULL));
-- end of in service block
--> statement-breakpoint
-- v0.1.57 departure outcome block: a state of charge target of a vehicle that never reported
-- its state of charge is unknown, not missed. Stored outcomes stay.
ALTER TABLE "vehicle_departures" DROP CONSTRAINT IF EXISTS "vdp_outcome_check";
--> statement-breakpoint
ALTER TABLE "vehicle_departures" ADD CONSTRAINT "vdp_outcome_check"
  CHECK ("outcome" IS NULL OR "outcome" IN ('met', 'short', 'no_vehicle', 'unknown_soc'));
-- end of departure outcome block
--> statement-breakpoint
-- v0.1.57 device and partner fixes block.
-- A signed station certificate is stored before it is sent: confirmed_at is when the station
-- accepted it or signed in with it. Certificates stored before were all accepted. Runs once,
-- with the column, so a later run confirms no certificate the station did not.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'station_certificates'
      AND column_name = 'confirmed_at'
  ) THEN
    ALTER TABLE "station_certificates" ADD COLUMN "confirmed_at" timestamp with time zone;
    UPDATE "station_certificates" SET "confirmed_at" = "created_at";
  END IF;
END $$;
--> statement-breakpoint
-- Tells a certificate the station refused (it may come back) from one somebody revoked.
ALTER TABLE "station_certificates"
  ADD COLUMN IF NOT EXISTS "refused_by_station" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "sent_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- What the station said to the signed certificate of a request: sent, installed or refused.
ALTER TABLE "pki_csr_requests"
  ADD COLUMN IF NOT EXISTS "station_status" varchar(16),
  ADD COLUMN IF NOT EXISTS "station_status_reason" text;
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'certificate_refused';
--> statement-breakpoint
ALTER TYPE "ocpi_cdr_push_status" ADD VALUE IF NOT EXISTS 'not_needed';
--> statement-breakpoint
ALTER TYPE "ocpi_cdr_push_status" ADD VALUE IF NOT EXISTS 'settled_outside';
--> statement-breakpoint
ALTER TYPE "session_audit_action" ADD VALUE IF NOT EXISTS 'cdr_settled_outside';
--> statement-breakpoint
ALTER TABLE "ocpi_cdrs"
  ADD COLUMN IF NOT EXISTS "push_attempts" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "push_started_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "push_error" varchar(500),
  ADD COLUMN IF NOT EXISTS "held_at" timestamp with time zone;
--> statement-breakpoint
-- Runs once, with the column. Earlier versions did not record whether a push may have arrived,
-- so every CDR of ours they left open counts as "may have". Credits they never sent to a partner
-- that takes CDRs are held: an operator may have settled them by hand, so none goes out by itself.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'ocpi_cdrs'
      AND column_name = 'maybe_delivered'
  ) THEN
    ALTER TABLE "ocpi_cdrs" ADD COLUMN "maybe_delivered" boolean DEFAULT false NOT NULL;
    UPDATE "ocpi_cdrs" SET "maybe_delivered" = true
    WHERE "charging_session_id" IS NOT NULL AND "push_status" IN ('pending', 'failed');
    UPDATE "ocpi_cdrs" c SET "held_at" = now()
    WHERE c."charging_session_id" IS NOT NULL AND c."is_credit"
      AND c."push_status" IN ('pending', 'failed')
      AND EXISTS (
        SELECT 1 FROM "ocpi_partner_endpoints" e
        WHERE e."partner_id" = c."partner_id" AND e."module" = 'cdrs'
          AND e."interface_role" = 'RECEIVER'
      );
  END IF;
END $$;
-- end of device and partner fixes block
--> statement-breakpoint
-- v0.1.57 recorded refunds block: one row per refund of a recorded payment (amount, day,
-- reference, who recorded it). Until now the payment row held the sum and the day and the
-- reference of the last refund only, so what a payment holds becomes one row.
CREATE TABLE IF NOT EXISTS "received_payment_refunds" (
  "id" serial PRIMARY KEY NOT NULL,
  "payment_id" text NOT NULL REFERENCES "received_payments"("id") ON DELETE RESTRICT,
  "amount_cents" integer NOT NULL,
  "refunded_at" timestamp with time zone NOT NULL,
  "reference" varchar(200),
  "recorded_by_user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "received_payment_refunds_amount_check" CHECK ("amount_cents" > 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payment_refunds_payment_id" ON "received_payment_refunds" ("payment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_received_payment_refunds_refunded_at" ON "received_payment_refunds" ("refunded_at");
--> statement-breakpoint
-- No refund may be recorded between the copy and the check that follows it.
LOCK TABLE "received_payments" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
INSERT INTO "received_payment_refunds" ("payment_id", "amount_cents", "refunded_at", "reference", "created_at")
SELECT p."id", p."refunded_cents", p."refunded_at", p."refund_reference", p."updated_at"
FROM "received_payments" p
WHERE p."refunded_cents" > 0
  AND NOT EXISTS (SELECT 1 FROM "received_payment_refunds" r WHERE r."payment_id" = p."id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_received_payment_refund_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND public.evtivity_test_cleanup_allowed() THEN
    RETURN OLD;
  END IF;
  -- Deleting a user empties recorded_by_user_id; nothing else ever changes.
  IF TG_OP = 'UPDATE' AND NEW.recorded_by_user_id IS NULL
     AND (NEW.id, NEW.payment_id, NEW.amount_cents, NEW.refunded_at, NEW.reference, NEW.created_at)
       IS NOT DISTINCT FROM (OLD.id, OLD.payment_id, OLD.amount_cents, OLD.refunded_at, OLD.reference, OLD.created_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'recorded refunds are never changed or deleted' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payment_refunds_frozen ON received_payment_refunds;
--> statement-breakpoint
CREATE TRIGGER received_payment_refunds_frozen BEFORE UPDATE OR DELETE ON received_payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_received_payment_refund_frozen();
--> statement-breakpoint
-- Checked at commit: the refund rows of a payment sum to its refunded_cents. A pod of
-- v0.1.56 that records a refund during the rolling upgrade is refused, nothing is stored.
CREATE OR REPLACE FUNCTION public.evtivity_ledger_refund_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  p_id text;
  refunded integer;
  row_sum bigint;
BEGIN
  IF TG_TABLE_NAME = 'received_payment_refunds' THEN
    p_id := NEW.payment_id;
  ELSE
    p_id := NEW.id;
  END IF;
  SELECT p.refunded_cents INTO refunded FROM public.received_payments p WHERE p.id = p_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(r.amount_cents), 0) INTO row_sum
  FROM public.received_payment_refunds r WHERE r.payment_id = p_id;
  IF row_sum <> refunded THEN
    RAISE EXCEPTION 'the refund rows of payment % do not match its refunded amount', p_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payment_refunds_ledger_check ON received_payment_refunds;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER received_payment_refunds_ledger_check
  AFTER INSERT ON received_payment_refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_ledger_refund_check();
--> statement-breakpoint
DROP TRIGGER IF EXISTS received_payments_refund_rows_check ON received_payments;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER received_payments_refund_rows_check
  AFTER INSERT OR UPDATE OF refunded_cents ON received_payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_ledger_refund_check();
-- end of recorded refunds block
--> statement-breakpoint
-- v0.1.57 limits saved while charging block: when a limit of the fleet or RFID card of a
-- running session was last lowered or set. A reading measured before never stops the session.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "limits_saved_at" timestamp with time zone;
--> statement-breakpoint
-- The money limits of fleets and RFID cards a save replaced: a reading that comes late is
-- billed up to the limit that applied when it was measured, or the current one if higher.
CREATE TABLE IF NOT EXISTS "money_limit_changes" (
  "id" bigserial PRIMARY KEY,
  "fleet_id" text REFERENCES "fleets"("id") ON DELETE CASCADE,
  "token_id" text REFERENCES "driver_tokens"("id") ON DELETE CASCADE,
  "kind" varchar(16) NOT NULL,
  "limit_cents" integer,
  "replaced_at" timestamp with time zone NOT NULL,
  CONSTRAINT "money_limit_changes_subject_check" CHECK (num_nonnulls("fleet_id", "token_id") = 1)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_money_limit_changes_fleet"
  ON "money_limit_changes" ("fleet_id", "replaced_at") WHERE "fleet_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_money_limit_changes_token"
  ON "money_limit_changes" ("token_id", "replaced_at") WHERE "token_id" IS NOT NULL;
-- end of limits saved while charging block
--> statement-breakpoint
-- v0.1.57 limit pauses block: the times a station paused a session at a cost limit of the
-- CSMS. They are not billed as charging time.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "limit_pauses" jsonb DEFAULT '[]'::jsonb NOT NULL;
-- end of limit pauses block
--> statement-breakpoint
-- v0.1.57 too little left block: the claim of the notice that a money limit left too little for
-- another car (level too_low).
ALTER TABLE "fleet_usage_limit_notices" DROP CONSTRAINT IF EXISTS "fleet_usage_limit_notices_level_check";
--> statement-breakpoint
ALTER TABLE "fleet_usage_limit_notices" ADD CONSTRAINT "fleet_usage_limit_notices_level_check"
  CHECK ("level" IN ('warning', 'reached', 'too_low'));
-- end of too little left block
--> statement-breakpoint
-- v0.1.57 objects at roaming partners block: the locations and tariffs a partner may hold,
-- so one that is no longer published to it is removed there and one that could not be sent
-- goes again, also after days without a connection. What earlier versions sent to the partners
-- is written down once, with the table. That sends nothing: only a change does.
DO $$
BEGIN
  IF to_regclass('ocpi_partner_objects') IS NULL THEN
    CREATE TABLE "ocpi_partner_objects" (
      "partner_id" text NOT NULL REFERENCES "ocpi_partners"("id") ON DELETE CASCADE,
      "module" varchar(20) NOT NULL,
      "object_id" varchar(36) NOT NULL,
      "site_id" text,
      "deleted_site" jsonb,
      "removal_since" timestamp with time zone,
      "unsent_since" timestamp with time zone,
      "attempts" integer DEFAULT 0 NOT NULL,
      "tried_at" timestamp with time zone,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL,
      CONSTRAINT "ocpi_partner_objects_partner_id_module_object_id_pk" PRIMARY KEY ("partner_id", "module", "object_id"),
      CONSTRAINT "ocpi_partner_objects_module_check" CHECK ("module" IN ('locations', 'tariffs'))
    );
    INSERT INTO "ocpi_partner_objects" ("partner_id", "module", "object_id", "site_id")
    SELECT p."id", 'locations', COALESCE(l."ocpi_location_id", l."site_id"), l."site_id"
    FROM "ocpi_partners" p
    JOIN "ocpi_partner_endpoints" e
      ON e."partner_id" = p."id" AND e."module" = 'locations' AND e."interface_role" = 'RECEIVER'
    JOIN "ocpi_location_publish" l ON l."is_published" AND (l."publish_to_all" OR EXISTS (
      SELECT 1 FROM "ocpi_location_publish_partners" lp
      WHERE lp."location_publish_id" = l."id" AND lp."partner_id" = p."id"))
    WHERE p."status" IN ('connected', 'suspended')
    ON CONFLICT DO NOTHING;
    -- A pricing group with an active AC or DC tariff is published as <id>-AC and <id>-DC.
    -- Only what is published now: a row for anything else would send a DELETE.
    INSERT INTO "ocpi_partner_objects" ("partner_id", "module", "object_id")
    SELECT p."id", 'tariffs', m."ocpi_tariff_id" || k."suffix"
    FROM "ocpi_partners" p
    JOIN "ocpi_partner_endpoints" e
      ON e."partner_id" = p."id" AND e."module" = 'tariffs' AND e."interface_role" = 'RECEIVER'
    JOIN "ocpi_tariff_mappings" m ON m."partner_id" IS NULL OR m."partner_id" = p."id"
    CROSS JOIN LATERAL (
      SELECT EXISTS (SELECT 1 FROM "tariffs" t WHERE t."pricing_group_id" = m."pricing_group_id"
        AND t."is_active" AND t."charging_type" <> 'both') AS "by_kind"
    ) g
    JOIN (VALUES ('', false), ('-AC', true), ('-DC', true)) AS k("suffix", "by_kind")
      ON k."by_kind" = g."by_kind"
    WHERE p."status" IN ('connected', 'suspended')
      AND length(m."ocpi_tariff_id" || k."suffix") <= 36
      AND EXISTS (SELECT 1 FROM "tariffs" t WHERE t."site_scope" <> 'selected' AND (
        (t."id" = m."tariff_id" AND t."is_active") OR (
          t."pricing_group_id" = m."pricing_group_id"
          AND (k."suffix" = '' OR t."charging_type" = 'both' OR '-' || upper(t."charging_type") = k."suffix"))))
    ON CONFLICT DO NOTHING;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ocpi_partner_objects_site" ON "ocpi_partner_objects" ("site_id");
--> statement-breakpoint
-- registration_epoch counts the operator actions on a partner: a credentials handshake that began
-- before one is refused at its end. objects_unsent_at: everything published goes to the partner
-- again (resumed, a role approved). tokens_unsent_since: RFID cards changed since then did not
-- reach it; tokens_tried_at: the last try to send them.
ALTER TABLE "ocpi_partners" ADD COLUMN IF NOT EXISTS "registration_epoch" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "ocpi_partners" ADD COLUMN IF NOT EXISTS "objects_unsent_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "ocpi_partners" ADD COLUMN IF NOT EXISTS "tokens_unsent_since" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "ocpi_partners" ADD COLUMN IF NOT EXISTS "tokens_tried_at" timestamp with time zone;
-- end of objects at roaming partners block
--> statement-breakpoint
-- v0.1.57 session run time block: when the start of a session arrived as it happened. With the
-- arrival of a later message it tells how long the session ran, whatever the station's clock
-- says. Null: the start may have waited in a queue, or the session is older than this column.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "start_live_at" timestamp with time zone;
-- end of session run time block
--> statement-breakpoint
-- v0.1.57 time zone names block: old names of time zones, which a browser still reports and
-- Postgres does not know, become the current ones: a query with an old name fails. The same table
-- as OLD_TIMEZONE_NAMES (@evtivity/lib/timezone-names).
DO $$
BEGIN
  CREATE TEMP TABLE "old_time_zone_names" ("old" text PRIMARY KEY, "current" text NOT NULL)
    ON COMMIT DROP;
  INSERT INTO "old_time_zone_names" ("old", "current")
    SELECT lower(v."old"), v."current" FROM (VALUES
      ('Africa/Asmera', 'Africa/Asmara'),
      ('America/Argentina/ComodRivadavia', 'America/Argentina/Catamarca'),
      ('America/Buenos_Aires', 'America/Argentina/Buenos_Aires'),
      ('America/Catamarca', 'America/Argentina/Catamarca'),
      ('America/Cordoba', 'America/Argentina/Cordoba'),
      ('America/Fort_Wayne', 'America/Indiana/Indianapolis'),
      ('America/Godthab', 'America/Nuuk'),
      ('America/Indianapolis', 'America/Indiana/Indianapolis'),
      ('America/Jujuy', 'America/Argentina/Jujuy'),
      ('America/Knox_IN', 'America/Indiana/Knox'),
      ('America/Louisville', 'America/Kentucky/Louisville'),
      ('America/Mendoza', 'America/Argentina/Mendoza'),
      ('America/Rosario', 'America/Argentina/Cordoba'),
      ('Antarctica/South_Pole', 'Antarctica/McMurdo'),
      ('Asia/Ashkhabad', 'Asia/Ashgabat'),
      ('Asia/Calcutta', 'Asia/Kolkata'),
      ('Asia/Choibalsan', 'Asia/Ulaanbaatar'),
      ('Asia/Chungking', 'Asia/Shanghai'),
      ('Asia/Dacca', 'Asia/Dhaka'),
      ('Asia/Katmandu', 'Asia/Kathmandu'),
      ('Asia/Macao', 'Asia/Macau'),
      ('Asia/Rangoon', 'Asia/Yangon'),
      ('Asia/Saigon', 'Asia/Ho_Chi_Minh'),
      ('Asia/Thimbu', 'Asia/Thimphu'),
      ('Asia/Ujung_Pandang', 'Asia/Makassar'),
      ('Asia/Ulan_Bator', 'Asia/Ulaanbaatar'),
      ('Atlantic/Faeroe', 'Atlantic/Faroe'),
      ('Australia/ACT', 'Australia/Sydney'),
      ('Australia/LHI', 'Australia/Lord_Howe'),
      ('Australia/NSW', 'Australia/Sydney'),
      ('Australia/North', 'Australia/Darwin'),
      ('Australia/Queensland', 'Australia/Brisbane'),
      ('Australia/South', 'Australia/Adelaide'),
      ('Australia/Tasmania', 'Australia/Hobart'),
      ('Australia/Victoria', 'Australia/Melbourne'),
      ('Australia/West', 'Australia/Perth'),
      ('Brazil/Acre', 'America/Rio_Branco'),
      ('Brazil/DeNoronha', 'America/Noronha'),
      ('Brazil/East', 'America/Sao_Paulo'),
      ('Brazil/West', 'America/Manaus'),
      ('CET', 'Europe/Brussels'),
      ('CST6CDT', 'America/Chicago'),
      ('Canada/Atlantic', 'America/Halifax'),
      ('Canada/Central', 'America/Winnipeg'),
      ('Canada/Eastern', 'America/Toronto'),
      ('Canada/Mountain', 'America/Edmonton'),
      ('Canada/Newfoundland', 'America/St_Johns'),
      ('Canada/Pacific', 'America/Vancouver'),
      ('Canada/Saskatchewan', 'America/Regina'),
      ('Canada/Yukon', 'America/Whitehorse'),
      ('Chile/Continental', 'America/Santiago'),
      ('Chile/EasterIsland', 'Pacific/Easter'),
      ('Cuba', 'America/Havana'),
      ('EET', 'Europe/Athens'),
      ('EST', 'America/Panama'),
      ('EST5EDT', 'America/New_York'),
      ('Egypt', 'Africa/Cairo'),
      ('Eire', 'Europe/Dublin'),
      ('Europe/Kiev', 'Europe/Kyiv'),
      ('Europe/Uzhgorod', 'Europe/Kyiv'),
      ('Europe/Zaporozhye', 'Europe/Kyiv'),
      ('GB', 'Europe/London'),
      ('GB-Eire', 'Europe/London'),
      ('GMT+0', 'Etc/GMT'),
      ('GMT-0', 'Etc/GMT'),
      ('GMT0', 'Etc/GMT'),
      ('Greenwich', 'Etc/GMT'),
      ('HST', 'Pacific/Honolulu'),
      ('Hongkong', 'Asia/Hong_Kong'),
      ('Iceland', 'Atlantic/Reykjavik'),
      ('Iran', 'Asia/Tehran'),
      ('Israel', 'Asia/Jerusalem'),
      ('Jamaica', 'America/Jamaica'),
      ('Japan', 'Asia/Tokyo'),
      ('Kwajalein', 'Pacific/Kwajalein'),
      ('Libya', 'Africa/Tripoli'),
      ('MET', 'Europe/Brussels'),
      ('MST', 'America/Phoenix'),
      ('MST7MDT', 'America/Denver'),
      ('Mexico/BajaNorte', 'America/Tijuana'),
      ('Mexico/BajaSur', 'America/Mazatlan'),
      ('Mexico/General', 'America/Mexico_City'),
      ('NZ', 'Pacific/Auckland'),
      ('NZ-CHAT', 'Pacific/Chatham'),
      ('Navajo', 'America/Denver'),
      ('PRC', 'Asia/Shanghai'),
      ('PST8PDT', 'America/Los_Angeles'),
      ('Pacific/Enderbury', 'Pacific/Kanton'),
      ('Pacific/Ponape', 'Pacific/Pohnpei'),
      ('Pacific/Truk', 'Pacific/Chuuk'),
      ('Poland', 'Europe/Warsaw'),
      ('Portugal', 'Europe/Lisbon'),
      ('ROC', 'Asia/Taipei'),
      ('ROK', 'Asia/Seoul'),
      ('Singapore', 'Asia/Singapore'),
      ('Turkey', 'Europe/Istanbul'),
      ('UCT', 'Etc/UTC'),
      ('US/Alaska', 'America/Anchorage'),
      ('US/Aleutian', 'America/Adak'),
      ('US/Arizona', 'America/Phoenix'),
      ('US/Central', 'America/Chicago'),
      ('US/East-Indiana', 'America/Indiana/Indianapolis'),
      ('US/Eastern', 'America/New_York'),
      ('US/Hawaii', 'Pacific/Honolulu'),
      ('US/Indiana-Starke', 'America/Indiana/Knox'),
      ('US/Michigan', 'America/Detroit'),
      ('US/Mountain', 'America/Denver'),
      ('US/Pacific', 'America/Los_Angeles'),
      ('US/Samoa', 'Pacific/Pago_Pago'),
      ('Universal', 'Etc/UTC'),
      ('W-SU', 'Europe/Moscow'),
      ('WET', 'Europe/Lisbon'),
      ('Zulu', 'Etc/UTC')
    ) AS v("old", "current");
  UPDATE "users" t SET "timezone" = n."current"
    FROM "old_time_zone_names" n WHERE lower(t."timezone") = n."old";
  UPDATE "drivers" t SET "timezone" = n."current"
    FROM "old_time_zone_names" n WHERE lower(t."timezone") = n."old";
  UPDATE "sites" t SET "timezone" = n."current"
    FROM "old_time_zone_names" n WHERE lower(t."timezone") = n."old";
  UPDATE "settings" t SET "value" = to_jsonb(n."current")
    FROM "old_time_zone_names" n
    WHERE t."key" = 'system.timezone' AND lower(t."value" #>> '{}') = n."old";
  DROP TABLE "old_time_zone_names";
END $$;
-- end of time zone names block
--> statement-breakpoint
-- v0.1.57 payment outcomes block: the money call of a payment whose outcome is not
-- known yet, and what operators were told about a payment.
ALTER TABLE "payment_records" ADD COLUMN IF NOT EXISTS "open_call" jsonb;
--> statement-breakpoint
ALTER TABLE "payment_records" ADD COLUMN IF NOT EXISTS "operator_told" text;
--> statement-breakpoint
ALTER TABLE "payment_terminal_transactions" ADD COLUMN IF NOT EXISTS "operator_told_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_payment_records_open_call" ON "payment_records" ("id") WHERE "open_call" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_payment_records_pending_refunds" ON "payment_records" ("id") WHERE "provider_refunds" @> '[{"state": "pending"}]'::jsonb;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_payment_records_refunds_to_tell" ON "payment_records" ("id") WHERE "provider_refunds" @> '[{"cameBack": "to_tell"}]'::jsonb;
--> statement-breakpoint
-- Earlier releases took a payment provider that did not answer for a decline. The payments
-- of the last 90 days this can be true for are marked once, and the payment-settlement job
-- looks them up at the provider. It never charges them. Stripe answers a lookup, so every
-- failed payment of it is marked; Adyen does not, so only those whose stored reason is an
-- unanswered request. The job's own cronjobs row, inserted below, keeps a second run from
-- marking them again.
UPDATE "payment_records" SET "open_call" = jsonb_build_object(
    'operation', 'check',
    'key', '',
    'requestedAt', to_char("created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'triedAt', to_char("created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
WHERE "open_call" IS NULL
  AND "pending_operation" IS NULL
  AND "created_at" > now() - interval '90 days'
  AND NOT EXISTS (SELECT 1 FROM "cronjobs" WHERE "name" = 'payment-settlement')
  AND NOT (coalesce("metadata", '{}'::jsonb) ? 'rebill')
  AND (
    ("status" = 'failed' AND ("provider_payment_id" IS NOT NULL OR "charge_type" <> 'session'))
    OR ("status" = 'captured' AND "failure_reason" LIKE 'Top-up declined:%')
  )
  AND (
    "provider" = 'stripe'
    OR ("provider" = 'adyen' AND "failure_reason" ~ 'Adyen (GET|POST|PATCH|DELETE) ')
  );
--> statement-breakpoint
INSERT INTO "cronjobs" ("name", "schedule", "status", "next_run_at")
SELECT 'payment-settlement', '*/10 * * * *', 'pending', now()
WHERE NOT EXISTS (SELECT 1 FROM "cronjobs" WHERE "name" = 'payment-settlement');
-- end of payment outcomes block
--> statement-breakpoint
-- v0.1.57 refused tokens block: blocked driver tokens a partner refuses for good, so it may
-- still accept them. Shown on the partner page and sent again once a day.
CREATE TABLE IF NOT EXISTS "ocpi_refused_tokens" (
  "partner_id" text NOT NULL REFERENCES "ocpi_partners"("id") ON DELETE CASCADE,
  "id_token" varchar(255) NOT NULL,
  "token_type" varchar(20) NOT NULL,
  "reason" varchar(200) NOT NULL,
  "refused_at" timestamp with time zone DEFAULT now() NOT NULL,
  "tried_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ocpi_refused_tokens_partner_id_id_token_token_type_pk" PRIMARY KEY ("partner_id", "id_token", "token_type")
);
-- end of refused tokens block
--> statement-breakpoint
-- v0.1.57 guest payment block: one payment at the provider belongs to one guest session. A
-- 3D Secure result sent to another start could put one payment on two. Of such doubles the
-- session with the payment record keeps it, else the oldest. The others lose the payment id,
-- which was never theirs: they hold nothing, so one that still charges ends as not paid.
DO $$
DECLARE
  doubled integer;
BEGIN
  IF to_regclass('uq_guest_sessions_provider_payment') IS NULL THEN
    UPDATE "guest_sessions" g SET "provider_payment_id" = NULL
    FROM (
      SELECT d."id", row_number() OVER (
        PARTITION BY d."provider", d."provider_payment_id"
        ORDER BY EXISTS (
          SELECT 1 FROM "payment_records" pr
          WHERE pr."session_id" = d."charging_session_id"
            AND pr."provider" = d."provider"
            AND pr."provider_payment_id" = d."provider_payment_id") DESC, d."id") AS "place"
      FROM "guest_sessions" d
      WHERE d."provider_payment_id" IS NOT NULL
    ) r
    WHERE r."id" = g."id" AND r."place" > 1;
    GET DIAGNOSTICS doubled = ROW_COUNT;
    IF doubled > 0 THEN
      RAISE WARNING '% guest sessions had the payment of another one and hold none now', doubled;
    END IF;
    CREATE UNIQUE INDEX "uq_guest_sessions_provider_payment"
      ON "guest_sessions" ("provider", "provider_payment_id")
      WHERE "provider_payment_id" IS NOT NULL;
  END IF;
END $$;
-- end of guest payment block
--> statement-breakpoint

-- v0.1.57 RFID card numbers block: a station sends the number without spaces, so a card stored as
-- printed ("04 A2 B3 C4") never started a charge. A number that another card of the type already
-- has, in any letter case, stays as it is: an operator decides which of the two is right.
UPDATE "driver_tokens" t
SET "id_token" = spaced."plain", "updated_at" = now()
FROM (
  SELECT d."id", regexp_replace(d."id_token", '\s', '', 'g') AS "plain",
         count(*) OVER (
           PARTITION BY d."token_type", lower(regexp_replace(d."id_token", '\s', '', 'g'))
         ) AS "same"
  FROM "driver_tokens" d
  WHERE d."token_type" IN ('ISO14443', 'ISO15693')
) spaced
WHERE t."id" = spaced."id"
  AND t."id_token" <> spaced."plain"
  AND spaced."plain" <> ''
  AND spaced."same" = 1;
--> statement-breakpoint

-- v0.1.57 positions block: an empty or unreadable coordinate, taken by earlier versions, made the
-- search for chargers nearby fail for every driver (the query reads the text as a number). So did
-- a number too large for the column type. Such a position is no position, nor is one off the globe;
-- a unit has its own check.
UPDATE "sites" SET "latitude" = NULL, "longitude" = NULL, "updated_at" = now()
WHERE CASE WHEN "latitude" ~ '^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d{1,2})?\s*$'
        THEN abs("latitude"::double precision) > 90 ELSE "latitude" IS NOT NULL END
   OR CASE WHEN "longitude" ~ '^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d{1,2})?\s*$'
        THEN abs("longitude"::double precision) > 180 ELSE "longitude" IS NOT NULL END;
--> statement-breakpoint
UPDATE "charging_stations" SET "latitude" = NULL, "longitude" = NULL, "updated_at" = now()
WHERE CASE WHEN "latitude" ~ '^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d{1,2})?\s*$'
        THEN abs("latitude"::double precision) > 90 ELSE "latitude" IS NOT NULL END
   OR CASE WHEN "longitude" ~ '^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d{1,2})?\s*$'
        THEN abs("longitude"::double precision) > 180 ELSE "longitude" IS NOT NULL END;
--> statement-breakpoint

-- v0.1.57 sub-panels block: deleting a panel left its sub-panels with a parent that is gone. They
-- showed at the top level but could never take a service transformer. The phase connections name
-- phases of the parent, so they go with it.
UPDATE "panels" p SET "parent_panel_id" = NULL, "phase_connections" = NULL, "updated_at" = now()
WHERE p."parent_panel_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "panels" parent WHERE parent."id" = p."parent_panel_id");
--> statement-breakpoint

-- v0.1.57 Free Vend switch block: when a site was last switched, so that a station that connects
-- later gets the template of the switch once. Null for the sites switched before.
ALTER TABLE "sites" ADD COLUMN IF NOT EXISTS "free_vend_switched_at" timestamp with time zone;
--> statement-breakpoint

-- v0.1.57 maintenance finish block: the minute job reads the newest command of each online station.
CREATE INDEX IF NOT EXISTS "idx_maintenance_event_stations_station" ON "maintenance_event_stations" ("station_id", "id");
--> statement-breakpoint

-- v0.1.57 maintenance start block: set by the last step of a start, so that one that was cut short
-- runs again. The start wrote its audit row last until now, so the windows with one are done.
ALTER TABLE "maintenance_events" ADD COLUMN IF NOT EXISTS "start_done_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "maintenance_events" e SET "start_done_at" = "started_at"
WHERE e."start_done_at" IS NULL AND e."started_at" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "maintenance_event_audit_log" l
    WHERE l."maintenance_event_id" = e."id" AND l."action" = 'started');
--> statement-breakpoint

-- v0.1.57 limit check cancel block: a cancel is stored while a Charging Limit Check sends; the
-- process that runs the check reads it before each test limit.
ALTER TABLE "station_limit_checks" ADD COLUMN IF NOT EXISTS "cancel_requested_at" timestamp with time zone;
--> statement-breakpoint
-- A check also ends when its process stopped, and when a Local Controller took the station over.
ALTER TABLE "station_limit_checks" DROP CONSTRAINT IF EXISTS "station_limit_checks_incomplete_reason_check";
--> statement-breakpoint
ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_incomplete_reason_check"
  CHECK ("incomplete_reason" IS NULL OR "incomplete_reason" IN ('session_started', 'station_not_idle', 'station_offline', 'abandoned', 'interrupted', 'controller_zone', 'command_failed'));
--> statement-breakpoint

-- v0.1.57 reservation cancel reason block: a reservation cancelled for a maintenance window names
-- it. Stored rows keep `system_cleanup`; no statement of this file uses the new value.
ALTER TYPE "reservation_cancel_reason" ADD VALUE IF NOT EXISTS 'maintenance';
--> statement-breakpoint

-- v0.1.57 charger certificates block: the authorities that sign the client certificates of
-- stations, the installation runs and their batches. The tables start empty. The new columns of
-- station_certificates and charging_stations are null or a constant default. One data pass gives the
-- certificates stations sign in with their fingerprint.
DO $$ BEGIN
  CREATE TYPE "charger_certificate_authority_status" AS ENUM ('signing', 'trusted', 'removed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "certificate_install_state" AS ENUM ('queued', 'preparing', 'requested', 'signed', 'installed', 'switching', 'returning', 'not_back', 'done', 'failed', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "certificate_batch_status" AS ENUM ('running', 'paused', 'stopped', 'cancelled', 'completed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "charger_certificate_authorities" (
  "id" text PRIMARY KEY NOT NULL,
  "status" "charger_certificate_authority_status" NOT NULL,
  "source" varchar(16) NOT NULL,
  "organization_name" varchar(64) NOT NULL,
  "certificate" text NOT NULL,
  "chain" text,
  "private_key_enc" text,
  "fingerprint" varchar(95) NOT NULL,
  "subject" varchar(500) NOT NULL,
  "serial_number" varchar(255) NOT NULL,
  "valid_from" timestamp with time zone NOT NULL,
  "valid_to" timestamp with time zone NOT NULL,
  "alert_step" integer,
  "rsa_only" boolean DEFAULT false NOT NULL,
  "created_by" text,
  "removed_by" text,
  "removed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ck_charger_certificate_authorities_source" CHECK (source IN ('generated', 'imported')),
  -- Only an imported authority may sign by hand, outside of the CSMS.
  CONSTRAINT "ck_charger_certificate_authorities_signing_key"
    CHECK (status <> 'signing' OR private_key_enc IS NOT NULL OR source = 'imported')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "charger_server_roots" (
  "id" text PRIMARY KEY NOT NULL,
  "root_for" varchar(16) NOT NULL,
  "certificate" text NOT NULL,
  "server_certificate" text,
  "fingerprint" varchar(95) NOT NULL,
  "subject" varchar(500) NOT NULL,
  "valid_to" timestamp with time zone NOT NULL,
  "created_by" text,
  "removed_by" text,
  "removed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ck_charger_server_roots_root_for" CHECK (root_for IN ('server', 'gateway'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "charger_root_checks" (
  "root_id" text NOT NULL,
  "station_id" text NOT NULL,
  "checked_by" text,
  "checked_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "charger_root_checks_root_id_station_id_pk" PRIMARY KEY("root_id", "station_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "certificate_batches" (
  "id" text PRIMARY KEY NOT NULL,
  "kind" varchar(16) NOT NULL,
  "server_root_id" text,
  "status" "certificate_batch_status" DEFAULT 'running' NOT NULL,
  "scope" jsonb NOT NULL,
  "group_size" integer DEFAULT 10 NOT NULL,
  "current_group" integer DEFAULT 1 NOT NULL,
  "stopped_by_station_id" text,
  "created_by" text,
  "pause_reason" varchar(16),
  "alerted_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ck_certificate_batches_kind" CHECK (kind IN ('install', 'renewal', 'server_root')),
  CONSTRAINT "ck_certificate_batches_server_root" CHECK ((kind = 'server_root') = (server_root_id IS NOT NULL)),
  CONSTRAINT "ck_certificate_batches_group_size" CHECK (group_size BETWEEN 1 AND 100),
  CONSTRAINT "ck_certificate_batches_pause_reason" CHECK (pause_reason IN ('operator', 'group_failed'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "certificate_installs" (
  "id" text PRIMARY KEY NOT NULL,
  "station_id" text NOT NULL,
  "batch_id" text,
  "group_number" integer,
  "kind" varchar(16) NOT NULL,
  "started_by" varchar(16) NOT NULL,
  "user_id" text,
  "state" "certificate_install_state" DEFAULT 'queued' NOT NULL,
  "state_since" timestamp with time zone DEFAULT now() NOT NULL,
  "progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "version" integer DEFAULT 0 NOT NULL,
  "errors" integer DEFAULT 0 NOT NULL,
  "tries" integer DEFAULT 0 NOT NULL,
  "deadline_at" timestamp with time zone,
  "next_action_at" timestamp with time zone DEFAULT now(),
  "lease_until" timestamp with time zone,
  "reason" varchar(64),
  "reason_detail" text,
  "authority_id" text,
  "csr_id" integer,
  "certificate_id" integer,
  "ocpp_interface" varchar(20),
  "previous_network_priority" text,
  "network_slot" integer,
  "restart_sent_at" timestamp with time zone,
  "excused_at" timestamp with time zone,
  "loss_alerted_at" timestamp with time zone,
  "requested_at" timestamp with time zone,
  "signed_at" timestamp with time zone,
  "installed_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ck_certificate_installs_kind" CHECK (kind IN ('install', 'renewal', 'server_root')),
  CONSTRAINT "ck_certificate_installs_started_by"
    CHECK (started_by IN ('operator', 'batch', 'automatic', 'setup_code'))
);
--> statement-breakpoint
ALTER TABLE "station_certificates"
  ADD COLUMN IF NOT EXISTS "authority_id" text,
  ADD COLUMN IF NOT EXISTS "fingerprint" varchar(95),
  ADD COLUMN IF NOT EXISTS "last_used_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "renew_after" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "renewal_alert_step" integer,
  ADD COLUMN IF NOT EXISTS "revoked_reason" varchar(64),
  ADD COLUMN IF NOT EXISTS "expired_allowed_until" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "listed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "charging_stations"
  ADD COLUMN IF NOT EXISTS "connected_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "connected_security_profile" integer,
  ADD COLUMN IF NOT EXISTS "connected_certificate_id" integer,
  ADD COLUMN IF NOT EXISTS "connected_tls" boolean,
  ADD COLUMN IF NOT EXISTS "disconnected_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "connected_through_controller" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "connected_server_root" varchar(95),
  ADD COLUMN IF NOT EXISTS "started_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "boot_triggered_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "roots_changed_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "roots_listed_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "roots_asked_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "lists_roots" boolean,
  ADD COLUMN IF NOT EXISTS "certificate_support" varchar(16) DEFAULT 'unknown' NOT NULL,
  ADD COLUMN IF NOT EXISTS "certificate_support_reason" varchar(64),
  ADD COLUMN IF NOT EXISTS "certificate_support_checked_at" timestamp with time zone;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charging_stations" ADD CONSTRAINT "ck_charging_stations_certificate_support" CHECK (certificate_support IN ('unknown', 'supported', 'not_supported'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "pki_csr_requests"
  ADD COLUMN IF NOT EXISTS "refusal" varchar(32),
  ADD COLUMN IF NOT EXISTS "security_profile" integer;
--> statement-breakpoint
ALTER TABLE "local_controllers"
  ADD COLUMN IF NOT EXISTS "station_trust_hash" varchar(64),
  ADD COLUMN IF NOT EXISTS "station_trust_refused" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "station_trust_lease_until" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "setup_redeemed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'certificate_revoked';
--> statement-breakpoint
-- How a simulator departs from the standard while a certificate is installed on it.
ALTER TABLE "css_stations" ADD COLUMN IF NOT EXISTS "certificate_behavior" varchar(24);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "css_stations" ADD CONSTRAINT "css_stations_certificate_behavior_check" CHECK ("certificate_behavior" IS NULL OR "certificate_behavior" IN ('not_supported', 'refuse_root', 'one_root_only', 'refuse_certificate', 'lose_answer', 'never_back', 'fall_back', 'keep_old_certificate', 'wait_for_close', 'needs_reset', 'rsa_only'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "css_stations" ADD COLUMN IF NOT EXISTS "root_behaviors" text[];
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "css_stations" ADD CONSTRAINT "css_stations_root_behaviors_check" CHECK ("root_behaviors" <@ ARRAY['keeps_newest', 'lists_none', 'reads_at_start']);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charger_certificate_authorities" ADD CONSTRAINT "charger_certificate_authorities_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charger_certificate_authorities" ADD CONSTRAINT "charger_certificate_authorities_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charger_server_roots" ADD CONSTRAINT "charger_server_roots_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charger_server_roots" ADD CONSTRAINT "charger_server_roots_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charger_root_checks" ADD CONSTRAINT "charger_root_checks_root_id_charger_server_roots_id_fk" FOREIGN KEY ("root_id") REFERENCES "charger_server_roots"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charger_root_checks" ADD CONSTRAINT "charger_root_checks_station_id_charging_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "charging_stations"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "charger_root_checks" ADD CONSTRAINT "charger_root_checks_checked_by_users_id_fk" FOREIGN KEY ("checked_by") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_batches" ADD CONSTRAINT "certificate_batches_server_root_id_charger_server_roots_id_fk" FOREIGN KEY ("server_root_id") REFERENCES "charger_server_roots"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "station_certificates" ADD CONSTRAINT "station_certificates_authority_id_charger_certificate_authoriti" FOREIGN KEY ("authority_id") REFERENCES "charger_certificate_authorities"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_batches" ADD CONSTRAINT "certificate_batches_stopped_by_station_id_charging_stations_id_" FOREIGN KEY ("stopped_by_station_id") REFERENCES "charging_stations"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_batches" ADD CONSTRAINT "certificate_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_installs" ADD CONSTRAINT "certificate_installs_station_id_charging_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "charging_stations"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_installs" ADD CONSTRAINT "certificate_installs_batch_id_certificate_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "certificate_batches"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_installs" ADD CONSTRAINT "certificate_installs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_installs" ADD CONSTRAINT "certificate_installs_authority_id_charger_certificate_authoriti" FOREIGN KEY ("authority_id") REFERENCES "charger_certificate_authorities"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_installs" ADD CONSTRAINT "certificate_installs_csr_id_pki_csr_requests_id_fk" FOREIGN KEY ("csr_id") REFERENCES "pki_csr_requests"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "certificate_installs" ADD CONSTRAINT "certificate_installs_certificate_id_station_certificates_id_fk" FOREIGN KEY ("certificate_id") REFERENCES "station_certificates"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_charger_certificate_authorities_fingerprint" ON "charger_certificate_authorities" ("fingerprint");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_charger_certificate_authorities_signing" ON "charger_certificate_authorities" ("rsa_only") WHERE status = 'signing';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_charger_server_roots_fingerprint" ON "charger_server_roots" ("fingerprint", "root_for") WHERE removed_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_station_certificates_root" ON "station_certificates" ("station_id", "fingerprint") WHERE certificate_type = 'CSMSRootCertificate';
--> statement-breakpoint
-- Two answers of a station at once stored one root twice; the newest row stays.
UPDATE "station_certificates" sc
SET "status" = 'revoked', "revoked_at" = now(), "revoked_reason" = 'duplicate', "updated_at" = now()
WHERE sc.certificate_type = 'CSMSRootCertificate' AND sc.status = 'active'
  AND sc.fingerprint IS NOT NULL AND EXISTS (
    SELECT 1 FROM "station_certificates" newer
    WHERE newer.station_id = sc.station_id AND newer.fingerprint = sc.fingerprint
      AND newer.certificate_type = sc.certificate_type AND newer.status = 'active'
      AND newer.id > sc.id
  );
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_station_certificates_root" ON "station_certificates" ("station_id", "fingerprint") WHERE certificate_type = 'CSMSRootCertificate' AND status = 'active';
--> statement-breakpoint
-- The SHA-256 of the first certificate in the text, as Node writes it. One that does not read keeps
-- none and signs nobody in.
DO $$ DECLARE
  stored record;
BEGIN
  FOR stored IN
    SELECT id, certificate FROM "station_certificates"
    WHERE certificate_type = 'ChargingStationCertificate' AND fingerprint IS NULL
      AND certificate LIKE '%-----BEGIN CERTIFICATE-----%'
  LOOP
    BEGIN
      UPDATE "station_certificates"
      SET "fingerprint" = regexp_replace(upper(encode(sha256(decode(substring(
        stored.certificate from '-----BEGIN CERTIFICATE-----([^-]+)-----END CERTIFICATE-----'
      ), 'base64')), 'hex')), '(..)(?=.)', '\1:', 'g')
      WHERE id = stored.id;
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_station_certificates_fingerprint" ON "station_certificates" ("fingerprint") WHERE certificate_type = 'ChargingStationCertificate';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_station_certificates_authority" ON "station_certificates" ("authority_id") WHERE authority_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_batches_status" ON "certificate_batches" ("status");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_certificate_installs_open_station" ON "certificate_installs" ("station_id") WHERE state NOT IN ('done', 'failed', 'cancelled');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_due" ON "certificate_installs" ("next_action_at") WHERE state NOT IN ('done', 'failed', 'cancelled');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_batch" ON "certificate_installs" ("batch_id", "group_number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_changing" ON "certificate_installs" ("batch_id") WHERE progress ? 'changing' AND state NOT IN ('done', 'cancelled');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_station" ON "certificate_installs" ("station_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_certificate" ON "certificate_installs" ("certificate_id") WHERE certificate_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_csr" ON "certificate_installs" ("csr_id") WHERE csr_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_authority" ON "certificate_installs" ("authority_id") WHERE authority_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_certificate_installs_user" ON "certificate_installs" ("user_id") WHERE user_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "certificate_alert_claims" (
  "key" varchar(64) PRIMARY KEY NOT NULL,
  "until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES
  ('chargerCertificates.renewAutomatically', 'true'::jsonb),
  ('localController.installCertificates', 'true'::jsonb)
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
-- Simulators created in the dashboard got an interface name where OCPP 2.x lists slot numbers, so no
-- change of the security profile ever worked on them.
UPDATE "css_config_variables" SET "value" = '1'
WHERE "key" = 'OCPPCommCtrlr.NetworkConfigurationPriority' AND "value" = 'Wired0';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'batch_started';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'batch_paused';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'batch_resumed';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'lost_charger_excused';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'expired_certificate_allowed';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'batch_stopped';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'batch_cancelled';
--> statement-breakpoint
ALTER TYPE "certificate_audit_action" ADD VALUE IF NOT EXISTS 'batch_completed';
-- end of charger certificates block
--> statement-breakpoint
INSERT INTO cronjobs (name, schedule, status, next_run_at)
SELECT 'certificate-alerts', '0 7 * * *', 'pending', NOW()
WHERE NOT EXISTS (SELECT 1 FROM cronjobs WHERE name = 'certificate-alerts');
--> statement-breakpoint

-- v0.1.57 SIM attachment site block: a site of an attachment that is final, also when it is null
-- (the station had no site, or the site was deleted). Runs once, with the column: nothing says where
-- the station of a closed row without a site stood, so such a row stays without one and only people
-- with access to every site see it. An open row keeps following its station.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sim_attachments' AND column_name = 'site_fixed'
  ) THEN
    ALTER TABLE "sim_attachments" ADD COLUMN "site_fixed" boolean DEFAULT false NOT NULL;
    UPDATE "sim_attachments" SET "site_fixed" = true
    WHERE "site_id" IS NOT NULL OR "payment_terminal_id" IS NOT NULL OR "detached_at" IS NOT NULL;
  END IF;
END $$;
--> statement-breakpoint

-- v0.1.57 terminal payment connectors block: the connectors a payment offered on the terminal. An
-- approval for another one is given back. Null on the payments of earlier releases.
ALTER TABLE "payment_terminal_transactions" ADD COLUMN IF NOT EXISTS "offered_evses" integer[];
--> statement-breakpoint

-- v0.1.57 web call addresses block: the address of a web call can hold a secret in its path or
-- query. The history keeps the host only, as every change writes it now.
UPDATE "notification_template_audit_log" SET
  "before" = CASE WHEN "before"->>'recipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://' THEN jsonb_set("before", '{recipient}',
    to_jsonb(coalesce(substring(btrim("before"->>'recipient') from '^[A-Za-z]+://(?:[^/?#\\]*@)?(\[[^]]*\]|[^/?#:\\@]+)'), '')))
    ELSE "before" END,
  "after" = CASE WHEN "after"->>'recipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://' THEN jsonb_set("after", '{recipient}',
    to_jsonb(coalesce(substring(btrim("after"->>'recipient') from '^[A-Za-z]+://(?:[^/?#\\]*@)?(\[[^]]*\]|[^/?#:\\@]+)'), '')))
    ELSE "after" END
WHERE "before"->>'recipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://'
  OR "after"->>'recipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://';
--> statement-breakpoint
UPDATE "event_alert_rule_audit_log" SET
  "before" = CASE WHEN "before"->>'notifyRecipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://' THEN jsonb_set("before", '{notifyRecipient}',
    to_jsonb(coalesce(substring(btrim("before"->>'notifyRecipient') from '^[A-Za-z]+://(?:[^/?#\\]*@)?(\[[^]]*\]|[^/?#:\\@]+)'), '')))
    ELSE "before" END,
  "after" = CASE WHEN "after"->>'notifyRecipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://' THEN jsonb_set("after", '{notifyRecipient}',
    to_jsonb(coalesce(substring(btrim("after"->>'notifyRecipient') from '^[A-Za-z]+://(?:[^/?#\\]*@)?(\[[^]]*\]|[^/?#:\\@]+)'), '')))
    ELSE "after" END
WHERE "before"->>'notifyRecipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://'
  OR "after"->>'notifyRecipient' ~ '^\s*[A-Za-z][A-Za-z0-9+.-]*://';
--> statement-breakpoint

-- v0.1.57 invoice email claims block: who sends an invoice email or overdue notice right now. The
-- times that say "emailed" (sent_at, overdue_notice_sent_at) are set only after a mail server took it.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "email_claimed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "overdue_notice_claimed_at" timestamp with time zone;
--> statement-breakpoint

-- v0.1.57 station security changes block: the passwords a station may hold beside the one it uses
-- (hashes of a sent password whose answer is missing, or that waits for a restart), since when, whether
-- it may still change to its certificate after No Auth, and the change that runs now. A row exists only once one of them is needed.
CREATE TABLE IF NOT EXISTS "station_security_changes" (
  "station_id" text PRIMARY KEY REFERENCES "charging_stations" ("id") ON DELETE CASCADE,
  "offered_password_hashes" text[] DEFAULT '{}'::text[] NOT NULL,
  "offered_since" timestamp with time zone,
  "last_offered_at" timestamp with time zone,
  "old_password_used_at" timestamp with time zone,
  "old_password_restart_at" timestamp with time zone,
  "password_after_restart" boolean DEFAULT false NOT NULL,
  "may_use_certificate" boolean DEFAULT false NOT NULL,
  "claim_token" text,
  "claimed_until" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

-- v0.1.57 ledger request content block: what an allocation, refund, release or reversal asked for,
-- as a hash. Its request id with other content is refused. Null on the requests of earlier releases.
ALTER TABLE "received_payment_requests" ADD COLUMN IF NOT EXISTS "content_hash" varchar(64);
--> statement-breakpoint

-- v0.1.57 refund request block: the request ids of refunds, so a request that is sent again answers
-- with the refund it made. The parts name its keys in payment_records.
CREATE TABLE IF NOT EXISTS "payment_refund_requests" (
  "request_id" uuid PRIMARY KEY NOT NULL,
  "payment_record_id" integer NOT NULL REFERENCES "payment_records"("id") ON DELETE CASCADE,
  "content_hash" varchar(64) NOT NULL,
  "parts" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_payment_refund_requests_payment_record_id" ON "payment_refund_requests" ("payment_record_id");
--> statement-breakpoint

-- v0.1.57 depot system connection block: when the open connection of a depot system was last seen
-- and which one it is, null without one. Null on stored rows until the next connection.
ALTER TABLE "depot_systems" ADD COLUMN IF NOT EXISTS "connection_seen_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "depot_systems" ADD COLUMN IF NOT EXISTS "connection_id" text;
--> statement-breakpoint

-- v0.1.57 charging profile history block: taking the profiles of a template back from the stations
-- has an action of its own. The release file 0497 changes the stored rows, because a new enum value
-- cannot be used in the transaction that adds it.
ALTER TYPE "smart_charging_template_audit_action" ADD VALUE IF NOT EXISTS 'cleared';
--> statement-breakpoint

-- v0.1.57 firmware answer block: when the station accepted the update. An accepted update is never
-- ended by the clock. Null on stored rows.
ALTER TABLE "firmware_updates" ADD COLUMN IF NOT EXISTS "accepted_at" timestamp with time zone;
--> statement-breakpoint

-- v0.1.57 insight step notes block: the notes of the suggested steps in the language of the text, one
-- entry per step. Null on the generated text, and on a translation made before.
ALTER TABLE "ai_insight_texts" ADD COLUMN IF NOT EXISTS "fix_notes" jsonb;
--> statement-breakpoint

-- v0.1.57 invoice table layout block: the layout of the line table an invoice was issued with.
-- Invoices issued before stay null and are drawn with the first one, as they were issued.
ALTER TABLE "invoice_snapshots" ADD COLUMN IF NOT EXISTS "table_layout" smallint;
--> statement-breakpoint

-- v0.1.57 provisional plan block: since when each departure of a site has had only plans made before
-- the stations confirmed their limits. Null: the last plan was made on confirmed limits.
ALTER TABLE "site_charging_plans" ADD COLUMN IF NOT EXISTS "provisional_since" jsonb;
--> statement-breakpoint

-- v0.1.57 credit limit notice block: a changed credit limit notifies again in the same month, as the
-- usage limits do. The key gets the limit once; stored claims keep theirs.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conname = 'fleet_credit_limit_notices_pkey'
      AND c.conrelid = 'fleet_credit_limit_notices'::regclass
      AND a.attname = 'limit_cents'
  ) THEN
    ALTER TABLE "fleet_credit_limit_notices"
      DROP CONSTRAINT IF EXISTS "fleet_credit_limit_notices_pkey";
    ALTER TABLE "fleet_credit_limit_notices"
      ADD CONSTRAINT "fleet_credit_limit_notices_pkey"
      PRIMARY KEY ("fleet_id", "period_start", "kind", "limit_cents");
  END IF;
END $$;

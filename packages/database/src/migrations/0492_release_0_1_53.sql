-- v0.1.53 release migration. Idempotent: every statement can run again.

-- v0.1.53 report period, block A: the company week start (Settings > Company).
-- A fresh install starts on Monday; a stored choice is kept.
INSERT INTO "settings" ("key", "value") VALUES ('company.weekStart', '"monday"'::jsonb)
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
-- end of report period block A

-- v0.1.53 language removal, block A: Korean (ko) is no longer a supported
-- language. Stored Korean choices move to English, and the Korean templates,
-- legal texts and insight translations are deleted. Each statement touches
-- only rows still holding ko, so a rerun changes nothing.
UPDATE "drivers" SET "language" = 'en' WHERE "language" = 'ko';
--> statement-breakpoint
UPDATE "users" SET "language" = 'en' WHERE "language" = 'ko';
--> statement-breakpoint
UPDATE "fleets" SET "invoice_language" = 'en' WHERE "invoice_language" = 'ko';
--> statement-breakpoint
UPDATE "guest_sessions" SET "language" = 'en' WHERE "language" = 'ko';
--> statement-breakpoint
UPDATE "invoices" SET "language" = 'en' WHERE "language" = 'ko';
--> statement-breakpoint
UPDATE "ocpp_event_settings" SET "language" = 'en' WHERE "language" = 'ko';
--> statement-breakpoint
UPDATE "sites" SET "station_message_language" = 'en' WHERE "station_message_language" = 'ko';
--> statement-breakpoint
UPDATE "settings" SET "value" = '"en"'::jsonb
WHERE "key" IN ('system.driverLanguage', 'stationMessage.language', 'aiInsights.primaryLanguage')
  AND "value" = '"ko"'::jsonb;
--> statement-breakpoint
DELETE FROM "settings" WHERE "key" IN ('content.privacyPolicy.ko', 'content.termsOfService.ko');
--> statement-breakpoint
DELETE FROM "notification_templates" WHERE "language" = 'ko';
--> statement-breakpoint
DELETE FROM "station_message_templates" WHERE "language" = 'ko';
--> statement-breakpoint
DELETE FROM "ai_insight_texts" WHERE "language" = 'ko' AND "source" = 'translated';
--> statement-breakpoint
-- end of language removal block A

-- v0.1.53 report period, block B: the period of a report schedule. Existing
-- schedules keep their fixed dates as custom.
-- Fixed dates stored as timestamps (an API or assistant client) become the
-- company-local day they fall on, so the stricter day filter keeps them. A value
-- that is no ISO date and time stays and is counted.
DO $$
DECLARE
  tz text;
  r record;
  k text;
  v text;
  day date;
  changed jsonb;
  converted integer := 0;
  unparsable integer := 0;
BEGIN
  SELECT value #>> '{}' INTO tz FROM settings WHERE key = 'system.timezone';
  BEGIN
    PERFORM now() AT TIME ZONE tz;
  EXCEPTION WHEN others THEN
    tz := NULL;
  END;
  tz := COALESCE(tz, 'America/New_York');
  FOR r IN
    SELECT id, filters FROM report_schedules
    WHERE jsonb_typeof(filters) = 'object'
      AND (
        (filters ? 'dateFrom' AND filters ->> 'dateFrom' !~ '^\d{4}-\d{2}-\d{2}$')
        OR (filters ? 'dateTo' AND filters ->> 'dateTo' !~ '^\d{4}-\d{2}-\d{2}$')
      )
  LOOP
    changed := r.filters;
    FOREACH k IN ARRAY ARRAY['dateFrom', 'dateTo'] LOOP
      v := r.filters ->> k;
      CONTINUE WHEN v IS NULL OR jsonb_typeof(r.filters -> k) = 'null' OR v ~ '^\d{4}-\d{2}-\d{2}$';
      -- Only an ISO date and time: Postgres also reads words such as 'yesterday'.
      IF v !~ '^\d{4}-\d{2}-\d{2}[T ]' THEN
        unparsable := unparsable + 1;
        CONTINUE;
      END IF;
      BEGIN
        day := (v::timestamptz AT TIME ZONE tz)::date;
        changed := jsonb_set(changed, ARRAY[k], to_jsonb(to_char(day, 'YYYY-MM-DD')));
        converted := converted + 1;
      EXCEPTION WHEN others THEN
        unparsable := unparsable + 1;
      END;
    END LOOP;
    IF changed IS DISTINCT FROM r.filters THEN
      UPDATE report_schedules SET filters = changed WHERE id = r.id;
    END IF;
  END LOOP;
  IF converted > 0 OR unparsable > 0 THEN
    RAISE NOTICE 'report schedule dates: % converted to company days, % left as they are (not a timestamp)',
      converted, unparsable;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "report_schedules"
  ADD COLUMN IF NOT EXISTS "report_period" varchar(32) NOT NULL DEFAULT 'custom';
--> statement-breakpoint
ALTER TABLE "report_schedules" DROP CONSTRAINT IF EXISTS "report_schedules_report_period_check";
--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_report_period_check"
  CHECK ("report_period" IN ('previousDay', 'previousWeek', 'previousMonth', 'previousQuarter',
    'previousYear', 'currentWeekToDate', 'currentMonthToDate', 'currentYearToDate',
    'last7Days', 'last30Days', 'custom'));
--> statement-breakpoint
-- end of report period block B
--
-- v0.1.53 load management, block A: tariff current limits and per-EVSE balancing.
-- The maximum charging current of a session on a tariff, A per phase (6 to 500),
-- applied by load management; null is no limit. A DC tariff takes none.
ALTER TABLE "tariffs" ADD COLUMN IF NOT EXISTS "max_current_a" numeric(5, 1);
--> statement-breakpoint
ALTER TABLE "tariffs" DROP CONSTRAINT IF EXISTS "tariffs_max_current_a_check";
--> statement-breakpoint
ALTER TABLE "tariffs" ADD CONSTRAINT "tariffs_max_current_a_check"
  CHECK ("max_current_a" IS NULL OR ("max_current_a" >= 6 AND "max_current_a" <= 500));
--> statement-breakpoint
ALTER TABLE "tariffs" DROP CONSTRAINT IF EXISTS "tariffs_max_current_a_dc_check";
--> statement-breakpoint
ALTER TABLE "tariffs" ADD CONSTRAINT "tariffs_max_current_a_dc_check"
  CHECK ("max_current_a" IS NULL OR "charging_type" <> 'dc');
--> statement-breakpoint
-- The limit is copied with the prices when a session or a tariff segment opens,
-- so a tariff edit never changes a running session. Null on every existing row.
ALTER TABLE "session_tariff_segments" ADD COLUMN IF NOT EXISTS "max_current_a" numeric(5, 1);
--> statement-breakpoint
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "tariff_max_current_a" numeric(5, 1);
--> statement-breakpoint
-- The phases a session charges on, from the station's per-phase current readings.
-- Null: not known, counted on every phase of its circuit.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "ev_phases" varchar(6);
--> statement-breakpoint
-- Added NOT VALID only while missing (no scan under this file's locks); the
-- 0493 file validates it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'charging_sessions_ev_phases_check'
      AND conrelid = 'charging_sessions'::regclass
  ) THEN
    ALTER TABLE "charging_sessions" ADD CONSTRAINT "charging_sessions_ev_phases_check"
      CHECK ("ev_phases" IS NULL OR "ev_phases" IN ('L1', 'L2', 'L3', 'L1L2', 'L1L3', 'L2L3', 'L1L2L3')) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
-- How load management limits a station: 'station' one limit for the whole
-- station (every station before v0.1.53), 'evse' a limit per charging EVSE.
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "load_balancing_mode" varchar(8) NOT NULL DEFAULT 'station';
--> statement-breakpoint
ALTER TABLE "charging_stations" DROP CONSTRAINT IF EXISTS "charging_stations_load_balancing_mode_check";
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD CONSTRAINT "charging_stations_load_balancing_mode_check"
  CHECK ("load_balancing_mode" IN ('station', 'evse'));
--> statement-breakpoint
-- How the stations of a circuit are wired to the panel phases, set by the
-- operator over what the stations report (PhaseRotation, ConnectorPhaseRotation).
-- Null: the reported rotation, else not known.
ALTER TABLE "circuits" ADD COLUMN IF NOT EXISTS "phase_rotation" varchar(3);
--> statement-breakpoint
ALTER TABLE "circuits" DROP CONSTRAINT IF EXISTS "circuits_phase_rotation_check";
--> statement-breakpoint
ALTER TABLE "circuits" ADD CONSTRAINT "circuits_phase_rotation_check"
  CHECK ("phase_rotation" IS NULL OR "phase_rotation" IN ('RST', 'RTS', 'SRT', 'STR', 'TRS', 'TSR'));
--> statement-breakpoint
-- When an event last asked for the site's allocation to be computed again; a
-- cycle that started before it runs once more.
ALTER TABLE "site_load_management" ADD COLUMN IF NOT EXISTS "recompute_requested_at" timestamptz;
--> statement-breakpoint
-- Raised by each holder of the site lock; a claim of an older holder writes and sends nothing.
ALTER TABLE "site_load_management" ADD COLUMN IF NOT EXISTS "cycle_fence" bigint DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- New batteries and solar arrays keep a reading fresh for 120 s: a credit needs
-- more than the 60 s clock margin plus one 10 s cycle. Existing assets keep theirs.
ALTER TABLE "site_energy_assets" ALTER COLUMN "reading_ttl_seconds" SET DEFAULT 120;
-- end of load management block A
--> statement-breakpoint
-- v0.1.53 load management, block B: Station Unit budgets.
-- The most one physical charger box takes, shared by its EVSEs: AC in A per
-- phase on 1 or 3 phases, DC in kW. A deleted unit or station drops its budget.
CREATE TABLE IF NOT EXISTS "station_unit_load_budgets" (
  "unit_id" text PRIMARY KEY NOT NULL,
  "station_id" text NOT NULL,
  "kind" varchar(2) NOT NULL,
  "max_current_a" numeric(5, 1),
  "phases" smallint,
  "max_power_kw" numeric(8, 2),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "station_unit_load_budgets_unit_fk" FOREIGN KEY ("unit_id", "station_id")
    REFERENCES "station_units" ("id", "station_id") ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE "station_unit_load_budgets" DROP CONSTRAINT IF EXISTS "station_unit_load_budgets_shape_check";
--> statement-breakpoint
ALTER TABLE "station_unit_load_budgets" ADD CONSTRAINT "station_unit_load_budgets_shape_check" CHECK (
  ("kind" = 'ac' AND "max_current_a" IS NOT NULL AND "phases" IS NOT NULL
    AND "max_current_a" BETWEEN 6 AND 1000 AND "phases" IN (1, 3) AND "max_power_kw" IS NULL)
  OR ("kind" = 'dc' AND "max_power_kw" IS NOT NULL AND "max_power_kw" > 0 AND "max_power_kw" <= 5000
    AND "max_current_a" IS NULL AND "phases" IS NULL));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_station_unit_load_budgets_station" ON "station_unit_load_budgets" ("station_id");
-- end of load management block B
--> statement-breakpoint
-- v0.1.53 load management, block C: every limit load management sends, per
-- station and EVSE, with the station's reply. The header row of a send keeps
-- the site totals; the per-station summary moves to the entries, so the old
-- jsonb is null on new rows (v0.1.52 workers still write it during an upgrade).
ALTER TABLE "load_allocation_log" ALTER COLUMN "allocations" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "load_allocation_log" ADD COLUMN IF NOT EXISTS "kind" varchar(8) NOT NULL DEFAULT 'change';
--> statement-breakpoint
-- Added NOT VALID only while missing (no scan under this file's locks); the
-- 0493 file validates it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'load_allocation_log_kind_check'
      AND conrelid = 'load_allocation_log'::regclass
  ) THEN
    ALTER TABLE "load_allocation_log" ADD CONSTRAINT "load_allocation_log_kind_check"
      CHECK ("kind" IN ('change', 'refresh', 'credit')) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "load_allocation_entries" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "log_id" integer NOT NULL REFERENCES "load_allocation_log" ("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "site_id" text NOT NULL REFERENCES "sites" ("id") ON DELETE CASCADE,
  "station_id" text REFERENCES "charging_stations" ("id") ON DELETE SET NULL,
  "station_ocpp_id" varchar(48) NOT NULL,
  "unit_id" text,
  "unit_name" varchar(50),
  "evse_number" integer,
  "scope" varchar(8) NOT NULL,
  "mode" varchar(8) NOT NULL,
  "limit_kw" numeric(10, 3) NOT NULL,
  "limit_a" numeric(6, 1),
  "phases" smallint,
  "rate_unit" varchar(1) NOT NULL,
  "reason" varchar(20) NOT NULL,
  "session_id" text REFERENCES "charging_sessions" ("id") ON DELETE SET NULL,
  "tariff_id" text,
  "tariff_max_current_a" numeric(5, 1),
  "profile_id" bigint NOT NULL,
  "stack_level" smallint NOT NULL,
  "purpose" varchar(40) NOT NULL,
  "command_id" text,
  "reply" varchar(10),
  "replied_at" timestamp with time zone,
  "refresh" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" DROP CONSTRAINT IF EXISTS "load_allocation_entries_scope_check";
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" ADD CONSTRAINT "load_allocation_entries_scope_check"
  CHECK ("scope" IN ('station', 'evse'));
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" DROP CONSTRAINT IF EXISTS "load_allocation_entries_mode_check";
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" ADD CONSTRAINT "load_allocation_entries_mode_check"
  CHECK ("mode" IN ('station', 'evse'));
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" DROP CONSTRAINT IF EXISTS "load_allocation_entries_rate_unit_check";
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" ADD CONSTRAINT "load_allocation_entries_rate_unit_check"
  CHECK ("rate_unit" IN ('A', 'W'));
--> statement-breakpoint
-- The list of @evtivity/lib/load-allocation-reasons.
ALTER TABLE "load_allocation_entries" DROP CONSTRAINT IF EXISTS "load_allocation_entries_reason_check";
--> statement-breakpoint
UPDATE "load_allocation_entries" SET "reason" = 'idle' WHERE "reason" = 'idle_allowance';
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" ADD CONSTRAINT "load_allocation_entries_reason_check"
  CHECK ("reason" IN ('tariff_limit', 'unit_budget', 'station_share', 'circuit_limit',
    'panel_limit', 'transformer_limit', 'ac_min_pause', 'min_power_stop', 'depot_plan',
    'station_max', 'connector_max', 'reserved', 'idle', 'measured_draw'));
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" DROP CONSTRAINT IF EXISTS "load_allocation_entries_reply_check";
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" ADD CONSTRAINT "load_allocation_entries_reply_check"
  CHECK ("reply" IS NULL OR "reply" IN ('accepted', 'rejected', 'not_sent'));
--> statement-breakpoint
-- Why a limit was not sent: a raise held beside a lowered limit no reading proves yet,
-- with the OCPP ids of the stations it waits for a reading from.
ALTER TABLE "load_allocation_entries" ADD COLUMN IF NOT EXISTS "not_sent_cause" varchar(20);
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" ADD COLUMN IF NOT EXISTS "awaiting_reading_from" text[];
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" DROP CONSTRAINT IF EXISTS "load_allocation_entries_not_sent_cause_check";
--> statement-breakpoint
ALTER TABLE "load_allocation_entries" ADD CONSTRAINT "load_allocation_entries_not_sent_cause_check"
  CHECK ("not_sent_cause" IS NULL OR ("not_sent_cause" IN ('awaiting_reading') AND "reply" = 'not_sent'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_load_alloc_entries_site_created" ON "load_allocation_entries" ("site_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_load_alloc_entries_station_created" ON "load_allocation_entries" ("station_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_load_alloc_entries_created" ON "load_allocation_entries" ("created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_load_alloc_entries_command" ON "load_allocation_entries" ("command_id")
  WHERE "command_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_load_alloc_entries_log" ON "load_allocation_entries" ("log_id");
-- end of load management block C
--> statement-breakpoint
-- v0.1.53 vehicle AC phases: the AC phases the vehicle's onboard charger uses
-- (1 or 3). Null on every existing row: not known.
ALTER TABLE "vehicles" ADD COLUMN IF NOT EXISTS "ac_phases" smallint;
--> statement-breakpoint
ALTER TABLE "vehicles" DROP CONSTRAINT IF EXISTS "vehicles_ac_phases_check";
--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_ac_phases_check"
  CHECK ("ac_phases" IS NULL OR "ac_phases" IN (1, 3));
-- end of vehicle AC phases block
--> statement-breakpoint
-- v0.1.53 load management, block D: the limit state records. Every stored
-- station entry without a `limit` record (written by an earlier build) gets
-- the safest state its old fields allow: refused while its limit was pending,
-- unknown while unconfirmed at no known kW, else lost at the highest kW it
-- stored (it may hold any of them); EVSE entries are lost at their limit; a
-- credit profile is kept with its end. The old fields go, and the site sends
-- on its next cycle. Entries that hold a record are left alone, so a rerun
-- changes nothing.
CREATE OR REPLACE FUNCTION pg_temp.evtivity_0492_limit_entry(e jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  kw numeric;
  rec jsonb;
  out jsonb;
  evses jsonb;
BEGIN
  IF jsonb_typeof(e) IS DISTINCT FROM 'object' OR e ? 'limit' THEN
    RETURN e;
  END IF;
  kw := GREATEST(
    CASE WHEN jsonb_typeof(e -> 'allocatedKw') = 'number' THEN (e ->> 'allocatedKw')::numeric END,
    CASE WHEN jsonb_typeof(e -> 'sentKw') = 'number' THEN (e ->> 'sentKw')::numeric END,
    CASE WHEN jsonb_typeof(e -> 'confirmedKw') = 'number' THEN (e ->> 'confirmedKw')::numeric END,
    CASE WHEN jsonb_typeof(e -> 'previousKw') = 'number' THEN (e ->> 'previousKw')::numeric END,
    CASE WHEN jsonb_typeof(e -> 'unconfirmedKw') = 'number' THEN (e ->> 'unconfirmedKw')::numeric END
  );
  IF e -> 'limitPending' = 'true'::jsonb THEN
    rec := jsonb_build_object('state', 'refused', 'mightKw', NULL);
  ELSIF e -> 'unconfirmed' = 'true'::jsonb
    AND jsonb_typeof(e -> 'unconfirmedKw') IS DISTINCT FROM 'number' THEN
    rec := jsonb_build_object('state', 'unknown', 'mightKw', NULL);
  ELSIF kw IS NULL THEN
    rec := jsonb_build_object('state', 'unknown', 'mightKw', NULL);
  ELSE
    rec := jsonb_build_object('state', 'lost', 'mightKw', kw);
  END IF;
  out := (e - 'sentKw' - 'sentLimit' - 'sentUnit' - 'sentCommandId' - 'awaitingReply'
    - 'confirmedKw' - 'previousKw' - 'unconfirmed' - 'unconfirmedKw' - 'limitPending'
    - 'baseKw' - 'creditUntil') || jsonb_build_object('limit', rec);
  IF jsonb_typeof(e -> 'baseKw') = 'number' THEN
    out := out || jsonb_build_object('allocatedBaseKw', e -> 'baseKw');
  END IF;
  IF jsonb_typeof(e -> 'creditUntil') = 'string' AND jsonb_typeof(e -> 'allocatedKw') = 'number' THEN
    out := out || jsonb_build_object(
      'credit', jsonb_build_object(
        'limit', jsonb_build_object('state', 'lost', 'mightKw', e -> 'allocatedKw'),
        'until', e -> 'creditUntil'));
  END IF;
  IF jsonb_typeof(e -> 'evses') = 'array' THEN
    SELECT COALESCE(jsonb_agg(
      CASE WHEN jsonb_typeof(v.x) = 'object' AND NOT (v.x ? 'limit')
        AND jsonb_typeof(v.x -> 'limitKw') = 'number'
        THEN v.x || jsonb_build_object('limit',
          jsonb_build_object('state', 'lost', 'mightKw', v.x -> 'limitKw'))
        ELSE v.x END
      ORDER BY v.ord), '[]'::jsonb)
    INTO evses
    FROM jsonb_array_elements(e -> 'evses') WITH ORDINALITY AS v(x, ord);
    out := out || jsonb_build_object('evses', evses);
  END IF;
  RETURN out;
END;
$$;
--> statement-breakpoint
UPDATE site_load_management slm
SET applied_allocations = (
      SELECT jsonb_agg(pg_temp.evtivity_0492_limit_entry(t.e) ORDER BY t.ord)
      FROM jsonb_array_elements(slm.applied_allocations) WITH ORDINALITY AS t(e, ord)
    ),
    applied_at = NULL
WHERE jsonb_typeof(slm.applied_allocations) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(slm.applied_allocations) AS x(e)
    WHERE jsonb_typeof(x.e) = 'object' AND NOT (x.e ? 'limit')
  );
-- end of load management block D
--> statement-breakpoint
-- v0.1.53 simulator device profiles: a simulator station that answers like one
-- named charger model instead of the OCPP specification. Null on every existing
-- row: the station follows the specification of its OCPP version.
ALTER TABLE "css_stations" ADD COLUMN IF NOT EXISTS "device_profile" varchar(40);
--> statement-breakpoint
ALTER TABLE "css_stations" DROP CONSTRAINT IF EXISTS "css_stations_device_profile_check";
--> statement-breakpoint
ALTER TABLE "css_stations" ADD CONSTRAINT "css_stations_device_profile_check"
  CHECK ("device_profile" IS NULL OR "device_profile" IN ('abl_em4'));
-- end of simulator device profile block
--> statement-breakpoint
-- v0.1.53 limit method and proven rate units: how load management holds a
-- station to its allocation (null: not confirmed, one station limit as before),
-- and the charging rate units the station accepted a load management limit in.
-- Null on every existing row.
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "load_limit_method" varchar(24);
--> statement-breakpoint
ALTER TABLE "charging_stations" DROP CONSTRAINT IF EXISTS "charging_stations_load_limit_method_check";
--> statement-breakpoint
-- History note: an earlier build of this unreleased file stored the EVSE Default Limits
-- method as connector_defaults_l1 and _l0 (and the station entry method connector_defaults).
UPDATE "charging_stations"
SET "load_limit_method" = replace("load_limit_method", 'connector_defaults_', 'evse_defaults_')
WHERE "load_limit_method" IN ('connector_defaults_l1', 'connector_defaults_l0');
--> statement-breakpoint
UPDATE "site_load_management"
SET "applied_allocations" = replace(
  "applied_allocations"::text, '"method": "connector_defaults"', '"method": "evse_defaults"'
)::jsonb
WHERE "applied_allocations"::text LIKE '%"method": "connector_defaults"%';
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD CONSTRAINT "charging_stations_load_limit_method_check"
  CHECK ("load_limit_method" IS NULL OR "load_limit_method" IN ('station_max', 'evse_defaults_l1', 'evse_defaults_l0'));
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD COLUMN IF NOT EXISTS "load_limit_rate_units" varchar(3);
--> statement-breakpoint
ALTER TABLE "charging_stations" DROP CONSTRAINT IF EXISTS "charging_stations_load_limit_rate_units_check";
--> statement-breakpoint
ALTER TABLE "charging_stations" ADD CONSTRAINT "charging_stations_load_limit_rate_units_check"
  CHECK ("load_limit_rate_units" IS NULL OR "load_limit_rate_units" IN ('A', 'W', 'A,W'));
-- end of limit method block
--> statement-breakpoint
-- v0.1.53 held charging stations removed (the takeover hold is gone): drop the
-- columns earlier builds of this release added.
ALTER TABLE "charging_stations" DROP COLUMN IF EXISTS "load_held_since";
--> statement-breakpoint
ALTER TABLE "charging_stations" DROP COLUMN IF EXISTS "load_held_alerted_at";
-- end of held charging station block
--> statement-breakpoint
-- v0.1.53 per-EVSE refusal fallback removed (a refused EVSE limit backs off like
-- every refusal): drop the columns earlier builds of this release added.
ALTER TABLE "charging_stations" DROP COLUMN IF EXISTS "evse_limits_refused_at";
--> statement-breakpoint
ALTER TABLE "charging_stations" DROP COLUMN IF EXISTS "evse_limit_refusals";
--> statement-breakpoint
ALTER TABLE "charging_stations" DROP COLUMN IF EXISTS "evse_limit_refusal_at";
-- end of EVSE refusal fallback block
--> statement-breakpoint
-- v0.1.53 unavoidable breach: the nodes charging stations load management cannot bound
-- put over their limit, the stations, and since when. Null on every existing row.
ALTER TABLE "site_load_management" ADD COLUMN IF NOT EXISTS "unbound_breach" jsonb;
--> statement-breakpoint
-- The health of the site the cycle stores after each send, for the Dashboard and the metrics.
ALTER TABLE "site_load_management" ADD COLUMN IF NOT EXISTS "limit_health" jsonb;
-- end of unavoidable breach block
--> statement-breakpoint
-- v0.1.53 load management, block E: the Charging Limit Check runs of a station
-- (one open run per station). A new table: every statement is idempotent.
CREATE TABLE IF NOT EXISTS "station_limit_checks" (
  "id" text PRIMARY KEY NOT NULL,
  "station_id" text NOT NULL,
  "status" varchar(16) DEFAULT 'running' NOT NULL,
  "incomplete_reason" varchar(32),
  "ocpp_protocol" varchar(20),
  "firmware_version" varchar(255),
  "started_by" text,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "busy_until" timestamp with time zone,
  "steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "known_profiles" jsonb,
  "pending_clears" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "result" jsonb,
  "applied_method" varchar(32),
  "applied_by" text,
  "applied_at" timestamp with time zone,
  "follow_state" varchar(16) DEFAULT 'pending' NOT NULL,
  "follow_evidence" jsonb
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_station_id_charging_stations_id_fk"
    FOREIGN KEY ("station_id") REFERENCES "charging_stations"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_started_by_users_id_fk"
    FOREIGN KEY ("started_by") REFERENCES "users"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_applied_by_users_id_fk"
    FOREIGN KEY ("applied_by") REFERENCES "users"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
ALTER TABLE "station_limit_checks" DROP CONSTRAINT IF EXISTS "station_limit_checks_status_check";
--> statement-breakpoint
ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_status_check"
  CHECK ("status" IN ('running', 'completed', 'incomplete', 'cancelled'));
--> statement-breakpoint
ALTER TABLE "station_limit_checks" DROP CONSTRAINT IF EXISTS "station_limit_checks_method_check";
--> statement-breakpoint
ALTER TABLE "station_limit_checks" DROP COLUMN IF EXISTS "proposed_method";
--> statement-breakpoint
UPDATE "station_limit_checks"
SET "applied_method" = replace("applied_method", 'connector_defaults_', 'evse_defaults_')
WHERE "applied_method" IN ('connector_defaults_l1', 'connector_defaults_l0');
--> statement-breakpoint
ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_method_check"
  CHECK ("applied_method" IS NULL OR "applied_method" IN ('station_max', 'evse_defaults_l1', 'evse_defaults_l0'));
--> statement-breakpoint
ALTER TABLE "station_limit_checks" DROP CONSTRAINT IF EXISTS "station_limit_checks_incomplete_reason_check";
--> statement-breakpoint
ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_incomplete_reason_check"
  CHECK ("incomplete_reason" IS NULL OR "incomplete_reason" IN ('session_started', 'station_not_idle', 'station_offline', 'abandoned', 'command_failed'));
--> statement-breakpoint
ALTER TABLE "station_limit_checks" DROP CONSTRAINT IF EXISTS "station_limit_checks_follow_check";
--> statement-breakpoint
ALTER TABLE "station_limit_checks" ADD CONSTRAINT "station_limit_checks_follow_check"
  CHECK ("follow_state" IN ('pending', 'confirmed', 'not_followed'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_station_limit_checks_station"
  ON "station_limit_checks" ("station_id", "started_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_station_limit_checks_running"
  ON "station_limit_checks" ("station_id") WHERE "status" = 'running';
--> statement-breakpoint
ALTER TABLE "station_limit_checks" ADD COLUMN IF NOT EXISTS "out_of_date_at" timestamp with time zone;
--> statement-breakpoint
INSERT INTO cronjobs (name, schedule, status, next_run_at)
SELECT 'limit-check-cleanup', '*/5 * * * *', 'pending', NOW()
WHERE NOT EXISTS (SELECT 1 FROM cronjobs WHERE name = 'limit-check-cleanup');
-- end of load management block E
--> statement-breakpoint
-- v0.1.53 language removal, block B: the site station display language no
-- longer allows ko (block A moved every stored ko to en).
ALTER TABLE "sites" DROP CONSTRAINT IF EXISTS "sites_station_message_language_check";
--> statement-breakpoint
ALTER TABLE "sites" ADD CONSTRAINT "sites_station_message_language_check"
  CHECK ("station_message_language" IN ('en', 'de', 'es', 'zh', 'zh-TW'));
-- end of language removal block B
--> statement-breakpoint
-- v0.1.53 load management, block F (review of f38743de2).
-- The EVSE and connector set of the station when its Charging Limit Check
-- started: Apply refuses a check whose station has another set. Null on every
-- existing check, which Apply then treats as out of date.
ALTER TABLE "station_limit_checks" ADD COLUMN IF NOT EXISTS "evse_set" text;
-- end of load management block F
--> statement-breakpoint
-- v0.1.53 load management, block G (owner decision 2026-12-01): a minimum
-- power applies to DC EVSEs only, AC sessions keep their 6 A floor. Clears
-- the stored minimum of every station with no DC connector (the DC rule of
-- isDcConnector: CCS1, CCS2, CHAdeMO, the reported DC couplers, MCS,
-- OppCharge, Pan, and GB/T, Tesla or NACS above 22 kW). Only rows still
-- holding a value, so a rerun changes nothing.
DO $$
DECLARE
  cleared integer;
BEGIN
  UPDATE "charging_stations" cs
  SET "load_min_power_kw" = NULL, "updated_at" = now()
  WHERE cs."load_min_power_kw" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM "evses" e
      JOIN "connectors" c ON c."evse_id" = e."id"
      WHERE e."station_id" = cs."id"
        AND (
          lower(regexp_replace(coalesce(c."connector_type", ''), '[^a-zA-Z0-9]', '', 'g')) IN (
            'ccs1', 'ccs2', 'chademo', 'cccs1', 'cccs2', 'cg105', 'cg1052019', 'cchaoji',
            'cultrachaoji', 'cgbtdc', 'cleccs', 'mcs', 'cmcs', 'oppcharge', 'pan'
          )
          OR (
            lower(regexp_replace(coalesce(c."connector_type", ''), '[^a-zA-Z0-9]', '', 'g')) IN (
              'gbt', 'tesla', 'nacs', 'ctesla', 'cnacs'
            )
            AND c."max_power_kw" > 22
          )
        )
    );
  GET DIAGNOSTICS cleared = ROW_COUNT;
  IF cleared > 0 THEN
    RAISE NOTICE 'minimum power: cleared on % stations without a DC connector', cleared;
  END IF;
END $$;
-- end of load management block G
--> statement-breakpoint
-- v0.1.53 fleet invitations, block A (discussion 67): a fleet manager or an
-- operator invites a driver by email into a fleet. The emailed token is stored
-- only as its SHA-256; a pending row past its expiry counts as expired.
ALTER TYPE "fleet_audit_action" ADD VALUE IF NOT EXISTS 'invitation_sent';
--> statement-breakpoint
ALTER TYPE "fleet_audit_action" ADD VALUE IF NOT EXISTS 'invitation_revoked';
--> statement-breakpoint
ALTER TYPE "fleet_audit_action" ADD VALUE IF NOT EXISTS 'invitation_accepted';
--> statement-breakpoint
ALTER TYPE "fleet_audit_action" ADD VALUE IF NOT EXISTS 'invitation_declined';
--> statement-breakpoint
ALTER TYPE "fleet_audit_action" ADD VALUE IF NOT EXISTS 'invitation_expired';
--> statement-breakpoint
-- The Manage Fleet Members permissions, once, to the users of the Fleet Manager
-- role (its new defaults), only while no user holds them yet.
INSERT INTO "user_permissions" ("user_id", "permission")
SELECT u."id", p.perm
FROM "users" u
JOIN "roles" r ON r."id" = u."role_id"
CROSS JOIN (VALUES ('fleetMembers:read'), ('fleetMembers:write')) AS p(perm)
WHERE r."name" = 'fleet_manager'
  AND NOT EXISTS (SELECT 1 FROM "user_permissions" WHERE "permission" = 'fleetMembers:read')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fleet_invitations" (
  "id" text PRIMARY KEY NOT NULL,
  "fleet_id" text NOT NULL,
  "email" varchar(255) NOT NULL,
  "token_hash" varchar(64) NOT NULL,
  "status" varchar(10) DEFAULT 'pending' NOT NULL,
  "invited_by_user_id" text,
  "inviter_scope" varchar(10) NOT NULL,
  "inviter_name" varchar(200),
  "driver_id" text,
  "expires_at" timestamp with time zone NOT NULL,
  "responded_at" timestamp with time zone,
  "revoked_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "fleet_invitations_token_hash_unique" UNIQUE ("token_hash"),
  CONSTRAINT "fleet_invitations_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "fleets"("id") ON DELETE cascade,
  CONSTRAINT "fleet_invitations_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE set null,
  CONSTRAINT "fleet_invitations_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE set null,
  CONSTRAINT "fleet_invitations_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE "fleet_invitations" DROP CONSTRAINT IF EXISTS "fleet_invitations_status_check";
--> statement-breakpoint
ALTER TABLE "fleet_invitations" ADD CONSTRAINT "fleet_invitations_status_check" CHECK ("status" IN ('pending', 'accepted', 'declined', 'revoked', 'expired'));
--> statement-breakpoint
ALTER TABLE "fleet_invitations" DROP CONSTRAINT IF EXISTS "fleet_invitations_inviter_scope_check";
--> statement-breakpoint
ALTER TABLE "fleet_invitations" ADD CONSTRAINT "fleet_invitations_inviter_scope_check" CHECK ("inviter_scope" IN ('sites', 'fleets'));
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_fleet_invitations_pending" ON "fleet_invitations" ("fleet_id", "email") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fleet_invitations_fleet" ON "fleet_invitations" ("fleet_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fleet_invitations_email_pending" ON "fleet_invitations" ("email") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fleet_invitations_inviter_created" ON "fleet_invitations" ("invited_by_user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fleet_invitations_expiry" ON "fleet_invitations" ("expires_at") WHERE "status" = 'pending';
--> statement-breakpoint
-- Hourly: marks pending invitations past their expiry and tells the inviter.
INSERT INTO "cronjobs" ("name", "schedule", "status", "next_run_at")
SELECT 'fleet-invitation-expiry', '17 * * * *', 'pending', now() + interval '1 hour'
WHERE NOT EXISTS (SELECT 1 FROM "cronjobs" WHERE "name" = 'fleet-invitation-expiry');
-- end of fleet invitations block A
--> statement-breakpoint
-- v0.1.53 fleet manager additions, block A:
-- where a fleet RFID card charges on the operator's network, usage limits of fleet cards and fleets,
-- usage limit alert claims, and the energy a session may take.
-- The two new authorize outcomes (no statement of this file uses them).
ALTER TYPE "authorize_outcome" ADD VALUE IF NOT EXISTS 'not_at_this_location';
--> statement-breakpoint
ALTER TYPE "authorize_outcome" ADD VALUE IF NOT EXISTS 'not_at_this_time';
--> statement-breakpoint
ALTER TABLE "driver_tokens" ADD COLUMN IF NOT EXISTS "charge_scope" varchar(16) DEFAULT 'network' NOT NULL;
--> statement-breakpoint
ALTER TABLE "driver_tokens" ADD COLUMN IF NOT EXISTS "daily_session_limit" integer;
--> statement-breakpoint
ALTER TABLE "driver_tokens" ADD COLUMN IF NOT EXISTS "concurrent_session_limit" integer;
--> statement-breakpoint
ALTER TABLE "driver_tokens" ADD COLUMN IF NOT EXISTS "monthly_energy_limit_kwh" integer;
--> statement-breakpoint
ALTER TABLE "driver_tokens" DROP CONSTRAINT IF EXISTS "driver_tokens_charge_scope_check";
--> statement-breakpoint
ALTER TABLE "driver_tokens" ADD CONSTRAINT "driver_tokens_charge_scope_check" CHECK ("charge_scope" IN ('network', 'fleet_stations', 'sites'));
--> statement-breakpoint
ALTER TABLE "driver_tokens" DROP CONSTRAINT IF EXISTS "driver_tokens_usage_limits_check";
--> statement-breakpoint
ALTER TABLE "driver_tokens" ADD CONSTRAINT "driver_tokens_usage_limits_check" CHECK (("daily_session_limit" IS NULL OR "daily_session_limit" > 0) AND ("concurrent_session_limit" IS NULL OR "concurrent_session_limit" > 0) AND ("monthly_energy_limit_kwh" IS NULL OR "monthly_energy_limit_kwh" > 0));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "driver_token_charge_sites" (
  "token_id" text NOT NULL,
  "site_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "driver_token_charge_sites_pkey" PRIMARY KEY ("token_id", "site_id"),
  CONSTRAINT "driver_token_charge_sites_token_id_driver_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "driver_tokens"("id") ON DELETE cascade,
  CONSTRAINT "driver_token_charge_sites_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_driver_token_charge_sites_site" ON "driver_token_charge_sites" ("site_id");
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "daily_session_limit" integer;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "concurrent_session_limit" integer;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "monthly_energy_limit_kwh" integer;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "monthly_spend_limit_cents" integer;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "member_monthly_spend_limit_cents" integer;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "usage_alert_percent" smallint DEFAULT 80 NOT NULL;
--> statement-breakpoint
ALTER TABLE "fleets" DROP CONSTRAINT IF EXISTS "fleets_usage_limits_check";
--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_usage_limits_check" CHECK (("daily_session_limit" IS NULL OR "daily_session_limit" > 0) AND ("concurrent_session_limit" IS NULL OR "concurrent_session_limit" > 0) AND ("monthly_energy_limit_kwh" IS NULL OR "monthly_energy_limit_kwh" > 0) AND ("monthly_spend_limit_cents" IS NULL OR "monthly_spend_limit_cents" > 0) AND ("member_monthly_spend_limit_cents" IS NULL OR "member_monthly_spend_limit_cents" > 0));
--> statement-breakpoint
ALTER TABLE "fleets" DROP CONSTRAINT IF EXISTS "fleets_usage_alert_percent_check";
--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_usage_alert_percent_check" CHECK ("usage_alert_percent" BETWEEN 1 AND 99);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fleet_usage_limit_notices" (
  "fleet_id" text NOT NULL,
  "subject" varchar(80) NOT NULL,
  "kind" varchar(24) NOT NULL,
  "level" varchar(8) NOT NULL,
  "period_start" date NOT NULL,
  "limit_value" bigint NOT NULL,
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "fleet_usage_limit_notices_pkey" PRIMARY KEY ("fleet_id", "subject", "kind", "level", "period_start", "limit_value"),
  CONSTRAINT "fleet_usage_limit_notices_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "fleets"("id") ON DELETE cascade,
  CONSTRAINT "fleet_usage_limit_notices_level_check" CHECK ("level" IN ('warning', 'reached'))
);
--> statement-breakpoint
-- Nullable columns without a default: metadata only on charging_sessions.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "energy_limit_wh" bigint;
--> statement-breakpoint
-- Fleet cards never charge on partner networks: the OCPI Tokens module now
-- serves them as valid = false. Moves last_updated of the cards a member held
-- before this release, so a partner pulling changes since a date learns it.
UPDATE "driver_tokens" SET "updated_at" = now()
WHERE "fleet_id" IS NOT NULL AND "driver_id" IS NOT NULL
  AND "updated_at" < '2026-12-01 00:00:00+00';
--> statement-breakpoint
-- Push-only partners never pull: the OCPI sweep pushes those cards as
-- valid = false once to each partner that existed before this release (null),
-- then marks it. Partners added later never got them valid (default now()).
ALTER TABLE "ocpi_partners" ADD COLUMN IF NOT EXISTS "fleet_cards_invalidated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "ocpi_partners" ALTER COLUMN "fleet_cards_invalidated_at" SET DEFAULT now();
-- end of fleet manager additions block A
--> statement-breakpoint
-- v0.1.53 fleet usage slot, block A:
-- when the payment gate gave a start its daily and concurrent slot. Nullable, no
-- default: metadata only on charging_sessions, no backfill.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "usage_slot_at" timestamp with time zone;
-- end of fleet usage slot block A
--> statement-breakpoint
-- v0.1.53 continuous load block (owner decision 2026-12-01, R11): Continuous
-- Load (%) on panels, circuits and Station Unit budgets, null for the site
-- country default (100 in IEC countries, 80 elsewhere). Every stored capacity
-- was computed at 80 percent, so the run that adds the column scales the
-- panels and circuits of a site in an IEC country by 100 / 80; a rerun finds
-- the column and scales nothing. The country keys are the codes and English
-- names of IEC_CONTINUOUS_LOAD_COUNTRIES (letters only, lower case); a country
-- written another way stays at 80 until the site or the node is saved.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'panels'
      AND column_name = 'continuous_load_percent'
  ) THEN
    ALTER TABLE "panels" ADD COLUMN "continuous_load_percent" smallint;
    UPDATE "panels" p SET "max_continuous_kw" = p."max_continuous_kw" * 100 / 80
    FROM "sites" s
    WHERE s."id" = p."site_id" AND lower(regexp_replace(coalesce(s."country", ''), '[^A-Za-z]', '', 'g')) IN (
      'at', 'au', 'aus', 'australia', 'austria', 'aut', 'be', 'bel', 'belgium', 'bg', 'bgr',
      'bulgaria', 'ch', 'che', 'croatia', 'cy', 'cyp', 'cyprus', 'cz', 'cze', 'czechia',
      'czechrepublic', 'de', 'denmark', 'deu', 'dk', 'dnk', 'ee', 'england', 'es', 'esp', 'est',
      'estonia', 'fi', 'fin', 'finland', 'fr', 'fra', 'france', 'gb', 'gbr', 'germany', 'gr', 'grc',
      'greatbritain', 'greece', 'holland', 'hr', 'hrv', 'hu', 'hun', 'hungary', 'iceland', 'ie',
      'ireland', 'irl', 'is', 'isl', 'it', 'ita', 'italy', 'latvia', 'lithuania', 'lt', 'ltu', 'lu',
      'lux', 'luxembourg', 'lv', 'lva', 'macedonia', 'malta', 'mk', 'mkd', 'mlt', 'mt',
      'netherlands', 'newzealand', 'nl', 'nld', 'no', 'nor', 'northernireland', 'northmacedonia',
      'norway', 'nz', 'nzl', 'pl', 'pol', 'poland', 'portugal', 'prt', 'pt', 'ro', 'romania', 'rou',
      'rs', 'scotland', 'se', 'serbia', 'si', 'sk', 'slovakia', 'slovenia', 'spain', 'srb', 'svk',
      'svn', 'swe', 'sweden', 'switzerland', 'thenetherlands', 'tr', 'tur', 'turkey', 'turkiye',
      'uk', 'unitedkingdom', 'wales'
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'circuits'
      AND column_name = 'continuous_load_percent'
  ) THEN
    ALTER TABLE "circuits" ADD COLUMN "continuous_load_percent" smallint;
    UPDATE "circuits" c SET "max_continuous_kw" = c."max_continuous_kw" * 100 / 80
    FROM "panels" p JOIN "sites" s ON s."id" = p."site_id"
    WHERE p."id" = c."panel_id" AND lower(regexp_replace(coalesce(s."country", ''), '[^A-Za-z]', '', 'g')) IN (
      'at', 'au', 'aus', 'australia', 'austria', 'aut', 'be', 'bel', 'belgium', 'bg', 'bgr',
      'bulgaria', 'ch', 'che', 'croatia', 'cy', 'cyp', 'cyprus', 'cz', 'cze', 'czechia',
      'czechrepublic', 'de', 'denmark', 'deu', 'dk', 'dnk', 'ee', 'england', 'es', 'esp', 'est',
      'estonia', 'fi', 'fin', 'finland', 'fr', 'fra', 'france', 'gb', 'gbr', 'germany', 'gr', 'grc',
      'greatbritain', 'greece', 'holland', 'hr', 'hrv', 'hu', 'hun', 'hungary', 'iceland', 'ie',
      'ireland', 'irl', 'is', 'isl', 'it', 'ita', 'italy', 'latvia', 'lithuania', 'lt', 'ltu', 'lu',
      'lux', 'luxembourg', 'lv', 'lva', 'macedonia', 'malta', 'mk', 'mkd', 'mlt', 'mt',
      'netherlands', 'newzealand', 'nl', 'nld', 'no', 'nor', 'northernireland', 'northmacedonia',
      'norway', 'nz', 'nzl', 'pl', 'pol', 'poland', 'portugal', 'prt', 'pt', 'ro', 'romania', 'rou',
      'rs', 'scotland', 'se', 'serbia', 'si', 'sk', 'slovakia', 'slovenia', 'spain', 'srb', 'svk',
      'svn', 'swe', 'sweden', 'switzerland', 'thenetherlands', 'tr', 'tur', 'turkey', 'turkiye',
      'uk', 'unitedkingdom', 'wales'
    );
  END IF;
END $$;
--> statement-breakpoint
-- A unit box ticked Rated for Continuous Load (rated_continuous, added by an
-- earlier build of this file) becomes 100 percent, an unticked one the site
-- country default, then the checkbox column goes.
ALTER TABLE "station_unit_load_budgets" ADD COLUMN IF NOT EXISTS "continuous_load_percent" smallint;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'station_unit_load_budgets'
      AND column_name = 'rated_continuous'
  ) THEN
    EXECUTE 'UPDATE "station_unit_load_budgets" SET "continuous_load_percent" = 100 '
      || 'WHERE "rated_continuous" AND "continuous_load_percent" IS NULL';
    ALTER TABLE "station_unit_load_budgets" DROP COLUMN "rated_continuous";
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "panels" DROP CONSTRAINT IF EXISTS "panels_continuous_load_percent_check";
--> statement-breakpoint
ALTER TABLE "panels" ADD CONSTRAINT "panels_continuous_load_percent_check"
  CHECK ("continuous_load_percent" IS NULL OR "continuous_load_percent" BETWEEN 50 AND 100);
--> statement-breakpoint
ALTER TABLE "circuits" DROP CONSTRAINT IF EXISTS "circuits_continuous_load_percent_check";
--> statement-breakpoint
ALTER TABLE "circuits" ADD CONSTRAINT "circuits_continuous_load_percent_check"
  CHECK ("continuous_load_percent" IS NULL OR "continuous_load_percent" BETWEEN 50 AND 100);
--> statement-breakpoint
ALTER TABLE "station_unit_load_budgets" DROP CONSTRAINT IF EXISTS "station_unit_load_budgets_continuous_load_percent_check";
--> statement-breakpoint
ALTER TABLE "station_unit_load_budgets" ADD CONSTRAINT "station_unit_load_budgets_continuous_load_percent_check"
  CHECK ("continuous_load_percent" IS NULL OR "continuous_load_percent" BETWEEN 50 AND 100);
-- end of continuous load block
--> statement-breakpoint
-- v0.1.53 sessions lost at boot, block A:
-- when the station booted while the session was active (null: no boot check
-- pending). Nullable, no default: metadata only on charging_sessions, no backfill.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "boot_check_at" timestamp with time zone;
-- end of sessions lost at boot block A
--> statement-breakpoint
-- v0.1.53 sessions lost at boot, block B:
-- when the station reported the session's connector Available after a boot
-- without the transaction (the wait before the PowerLoss end starts there).
-- Nullable, no default: metadata only on charging_sessions, no backfill.
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "boot_available_at" timestamp with time zone;
--> statement-breakpoint
-- Every session end clears both boot marks, whatever path ended it.
CREATE OR REPLACE FUNCTION "charging_sessions_clear_boot_check"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.boot_check_at := NULL;
  NEW.boot_available_at := NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "charging_sessions_clear_boot_check" ON "charging_sessions";
--> statement-breakpoint
CREATE TRIGGER "charging_sessions_clear_boot_check"
BEFORE UPDATE ON "charging_sessions"
FOR EACH ROW
WHEN (NEW.status <> 'active' AND (NEW.boot_check_at IS NOT NULL OR NEW.boot_available_at IS NOT NULL))
EXECUTE FUNCTION "charging_sessions_clear_boot_check"();
-- end of sessions lost at boot block B
--> statement-breakpoint
-- v0.1.53 tariff load priority (discussion 64): under the Priority strategy it
-- ranks sessions whose stations have the same priority. Existing tariffs take 5,
-- the station priority default, so their sessions rank as before.
ALTER TABLE "tariffs" ADD COLUMN IF NOT EXISTS "load_priority" integer DEFAULT 5 NOT NULL;
--> statement-breakpoint
ALTER TABLE "tariffs" DROP CONSTRAINT IF EXISTS "tariffs_load_priority_check";
--> statement-breakpoint
ALTER TABLE "tariffs" ADD CONSTRAINT "tariffs_load_priority_check"
  CHECK ("load_priority" BETWEEN 1 AND 10);
--> statement-breakpoint
-- The snapshots copied with the prices. Nullable, no default, no backfill: a null
-- snapshot counts as 5.
ALTER TABLE "session_tariff_segments" ADD COLUMN IF NOT EXISTS "load_priority" integer;
--> statement-breakpoint
ALTER TABLE "charging_sessions" ADD COLUMN IF NOT EXISTS "tariff_load_priority" integer;
-- end of tariff load priority block
--> statement-breakpoint
-- v0.1.53 fleet manager invoice email link (GitHub issue 74): the shipped template wrote the
-- link as {invoiceUrl}, which the template engine leaves as text. A stored copy of that event
-- (an operator saved the default) gets {{invoiceUrl}}; other text is kept, and a rerun matches
-- nothing.
UPDATE "notification_templates"
SET "body_html" = regexp_replace("body_html", '(?<!\{)\{invoiceUrl\}(?!\})', '{{invoiceUrl}}', 'g'),
  "updated_at" = now()
WHERE "event_type" = 'fleet.ManagerInvoiceIssued'
  AND "body_html" ~ '(?<!\{)\{invoiceUrl\}(?!\})';
-- end of fleet manager invoice email link block
--> statement-breakpoint
-- v0.1.53 site simulation runs (owner decisions 2026-12-02): one automatic simulator run per site.
CREATE TABLE IF NOT EXISTS "site_simulation_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "site_id" text NOT NULL REFERENCES "sites"("id") ON DELETE CASCADE,
  "status" varchar(16) DEFAULT 'running' NOT NULL,
  "cars" integer NOT NULL,
  "starts_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ends_at" timestamp with time zone NOT NULL,
  "started_by_user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "stopped_at" timestamp with time zone,
  "stopped_by_user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "site_simulation_runs_status_check" CHECK ("status" IN ('running', 'stopped', 'finished')),
  CONSTRAINT "site_simulation_runs_cars_check" CHECK ("cars" BETWEEN 1 AND 500),
  CONSTRAINT "site_simulation_runs_window_check" CHECK ("ends_at" > "starts_at")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_site_simulation_runs_site" ON "site_simulation_runs" ("site_id", "created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_site_simulation_runs_running" ON "site_simulation_runs" ("site_id") WHERE "status" = 'running';
-- end of site simulation runs block
--> statement-breakpoint
-- v0.1.53 site simulation driver (owner decision 2026-12-02): a run charges with the cards of one chosen driver.
ALTER TABLE "site_simulation_runs" ADD COLUMN IF NOT EXISTS "driver_id" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "site_simulation_runs" ADD CONSTRAINT "site_simulation_runs_driver_id_drivers_id_fk"
    FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
UPDATE "site_simulation_runs" SET "status" = 'stopped', "stopped_at" = now(), "updated_at" = now()
WHERE "status" = 'running' AND "driver_id" IS NULL;
-- end of site simulation driver block
--> statement-breakpoint
-- v0.1.53 simulator test driver (owner decision 2026-12-03): its cards charge at simulator stations only.
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "simulator_only" boolean DEFAULT false NOT NULL;
-- end of simulator test driver block
--> statement-breakpoint
-- v0.1.53 invoice templates, block A: the seller's VAT ID and tax number, each
-- with its own label, replace company.taxId and its label. A stored tax ID
-- goes to company.vatId only when company.country is an EU member state (code
-- or name), the value has a VAT ID format and the old label does not name
-- another tax number (EIN, TIN, ABN, GST, Steuernummer, tax ID); else to
-- company.taxNumber. The label follows its value. A field is free when its
-- value (and, with a label to move, its label) is unset or blank; a field
-- holding a value is never overwritten. When the chosen field is taken the
-- value goes to the other one if it is free and takes that format; when
-- neither is free the old keys stay and a notice says why. The old keys are
-- deleted once their value was written or was empty, so a rerun changes
-- nothing.
DO $$
DECLARE v text; raw text; lbl text; country text; wanted text; other text; target text; chosen text;
BEGIN
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'company.taxId') THEN
    SELECT btrim(coalesce(value #>> '{}', '')) INTO raw
      FROM settings WHERE key = 'company.taxId';
    v := upper(regexp_replace(raw, '\s', '', 'g'));
    SELECT btrim(coalesce(value #>> '{}', '')) INTO lbl
      FROM settings WHERE key = 'company.taxIdLabel';
    lbl := coalesce(lbl, '');
    SELECT lower(btrim(coalesce(value #>> '{}', ''))) INTO country
      FROM settings WHERE key = 'company.country';
    IF raw <> '' THEN
      IF coalesce(country, '') IN (
          'at', 'be', 'bg', 'hr', 'cy', 'cz', 'dk', 'ee', 'fi', 'fr', 'de', 'gr', 'el', 'hu', 'ie',
          'it', 'lv', 'lt', 'lu', 'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'si', 'es', 'se',
          'austria', 'österreich', 'belgium', 'belgië', 'belgique', 'belgien', 'bulgaria', 'българия',
          'bulgarien', 'croatia', 'hrvatska', 'kroatien', 'cyprus', 'κύπρος', 'zypern', 'czechia',
          'czech republic', 'česko', 'česká republika', 'tschechien', 'denmark', 'danmark', 'dänemark',
          'estonia', 'eesti', 'estland', 'finland', 'suomi', 'finnland', 'france', 'frankreich',
          'germany', 'deutschland', 'greece', 'ελλάδα', 'ellada', 'griechenland', 'hungary',
          'magyarország', 'ungarn', 'ireland', 'éire', 'irland', 'italy', 'italia', 'italien',
          'latvia', 'latvija', 'lettland', 'lithuania', 'lietuva', 'litauen', 'luxembourg',
          'luxemburg', 'malta', 'netherlands', 'the netherlands', 'nederland', 'niederlande',
          'poland', 'polska', 'polen', 'portugal', 'romania', 'românia', 'rumänien', 'slovakia',
          'slovensko', 'slowakei', 'slovenia', 'slovenija', 'slowenien', 'spain', 'españa',
          'spanien', 'sweden', 'sverige', 'schweden'
        )
        AND v ~ '^[A-Z]{2}[0-9A-Z+*]{2,14}$'
        AND lower(lbl) !~ '(\m(ein|tin|itin|ssn|abn|gst|hst|pan)\M|steuernummer|\mst\.?-?nr|tax ?(number|no|id|identification))' THEN
        wanted := 'company.vatId';
        other := 'company.taxNumber';
      ELSE
        wanted := 'company.taxNumber';
        other := 'company.vatId';
      END IF;
      chosen := NULL;
      FOREACH target IN ARRAY ARRAY[wanted, other] LOOP
        -- The VAT ID field takes only a value in the VAT ID format.
        CONTINUE WHEN target = 'company.vatId' AND v !~ '^[A-Z]{2}[0-9A-Z+*]{2,14}$';
        CONTINUE WHEN EXISTS (
          SELECT 1 FROM settings
          WHERE key = target AND btrim(coalesce(value #>> '{}', '')) <> ''
        );
        CONTINUE WHEN lbl <> '' AND EXISTS (
          SELECT 1 FROM settings
          WHERE key = target || 'Label' AND btrim(coalesce(value #>> '{}', '')) NOT IN ('', lbl)
        );
        chosen := target;
        EXIT;
      END LOOP;
      IF chosen IS NULL THEN
        RAISE NOTICE 'company.taxId and company.taxIdLabel kept: company.vatId and company.taxNumber (or their labels) already hold values';
        RETURN;
      END IF;
      target := chosen;
      INSERT INTO settings (key, value)
        VALUES (target, to_jsonb(CASE WHEN target = 'company.vatId' THEN v ELSE raw END))
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
      IF lbl <> '' THEN
        INSERT INTO settings (key, value) VALUES (target || 'Label', to_jsonb(lbl))
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
      END IF;
    END IF;
  END IF;
  DELETE FROM settings WHERE key IN ('company.taxId', 'company.taxIdLabel');
END $$;
--> statement-breakpoint
INSERT INTO settings (key, value) VALUES ('company.vatId', '""'::jsonb), ('company.vatIdLabel', '""'::jsonb),
  ('company.taxNumber', '""'::jsonb), ('company.taxNumberLabel', '""'::jsonb)
ON CONFLICT (key) DO NOTHING;
-- end of invoice templates block A
--> statement-breakpoint
-- v0.1.53 invoice templates, block B: the bytes an issued invoice points at
-- (logo, letterhead) and the snapshot each invoice is issued with. Both are
-- immutable: a snapshot only takes its stored PDF columns once.
CREATE TABLE IF NOT EXISTS "invoice_assets" (
  "sha256" varchar(64) PRIMARY KEY NOT NULL,
  "kind" varchar(16) NOT NULL,
  "content_type" varchar(64) NOT NULL,
  "byte_size" integer NOT NULL,
  "bytes" bytea NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_assets_kind_check" CHECK ("kind" IN ('logo', 'letterhead'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoice_snapshots" (
  "invoice_id" text PRIMARY KEY NOT NULL REFERENCES "invoices"("id") ON DELETE CASCADE,
  "schema_version" integer NOT NULL,
  "language" varchar(10) NOT NULL,
  "number_format" varchar(16) NOT NULL,
  "seller" jsonb NOT NULL,
  "bill_to" jsonb NOT NULL,
  "payment" jsonb NOT NULL,
  "branding" jsonb NOT NULL,
  "logo_sha256" varchar(64) REFERENCES "invoice_assets"("sha256") ON DELETE RESTRICT,
  "service_period" jsonb,
  "status_at_issue" "invoice_status" NOT NULL,
  "template_revision_id" text,
  "source" varchar(16) NOT NULL,
  "rendered_pdf_bucket" text,
  "rendered_pdf_key" text,
  "rendered_pdf_sha256" varchar(64),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_snapshots_source_check" CHECK ("source" IN ('issue', 'backfill', 'first_render'))
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_invoice_asset_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'invoice assets are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_assets_immutable ON invoice_assets;
--> statement-breakpoint
CREATE TRIGGER invoice_assets_immutable BEFORE UPDATE OR DELETE ON invoice_assets
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_asset_immutable();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_invoice_snapshot_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.rendered_pdf_key IS NULL
     AND (to_jsonb(NEW) - 'rendered_pdf_bucket' - 'rendered_pdf_key' - 'rendered_pdf_sha256')
       = (to_jsonb(OLD) - 'rendered_pdf_bucket' - 'rendered_pdf_key' - 'rendered_pdf_sha256') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'invoice snapshots are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_snapshots_immutable ON invoice_snapshots;
--> statement-breakpoint
CREATE TRIGGER invoice_snapshots_immutable BEFORE UPDATE ON invoice_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_snapshot_immutable();
--> statement-breakpoint
-- A deleted session no longer deletes the lines of an issued invoice.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_line_items_session_id_charging_sessions_id_fk' AND confdeltype = 'c'
  ) THEN
    ALTER TABLE "invoice_line_items" DROP CONSTRAINT "invoice_line_items_session_id_charging_sessions_id_fk";
    ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_session_id_charging_sessions_id_fk"
      FOREIGN KEY ("session_id") REFERENCES "public"."charging_sessions"("id") ON DELETE SET NULL;
  END IF;
END $$;
-- end of invoice templates block B
--> statement-breakpoint
-- v0.1.53 invoice templates, block D: templates and their append-only
-- revisions, and the two system templates Standard and Modern.
CREATE TABLE IF NOT EXISTS "invoice_templates" (
  "id" text PRIMARY KEY NOT NULL,
  "name" varchar(100) NOT NULL,
  "is_system" boolean DEFAULT false NOT NULL,
  "is_default" boolean DEFAULT false NOT NULL,
  "current_revision_id" text,
  "archived_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_templates_default_live_check" CHECK (NOT "is_default" OR "archived_at" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoice_templates_default" ON "invoice_templates" ("is_default") WHERE is_default;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoice_templates_name" ON "invoice_templates" (lower("name")) WHERE archived_at IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoice_template_revisions" (
  "id" text PRIMARY KEY NOT NULL,
  "template_id" text NOT NULL REFERENCES "invoice_templates"("id") ON DELETE RESTRICT,
  "revision" integer NOT NULL,
  "document" jsonb NOT NULL,
  "letterhead_sha256" varchar(64) REFERENCES "invoice_assets"("sha256") ON DELETE RESTRICT,
  "created_by_user_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_invoice_template_revisions" UNIQUE ("template_id", "revision")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "invoice_templates" ADD CONSTRAINT "invoice_templates_current_revision_id_invoice_template_revisions_id_fk"
    FOREIGN KEY ("current_revision_id") REFERENCES "invoice_template_revisions"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "invoice_snapshots" ADD CONSTRAINT "invoice_snapshots_template_revision_id_invoice_template_revisions_id_fk"
    FOREIGN KEY ("template_revision_id") REFERENCES "invoice_template_revisions"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_invoice_template_revision_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'invoice template revisions are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_template_revisions_immutable ON invoice_template_revisions;
--> statement-breakpoint
CREATE TRIGGER invoice_template_revisions_immutable BEFORE UPDATE OR DELETE ON invoice_template_revisions
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_template_revision_immutable();
--> statement-breakpoint
-- invoice-template-sql:begin
INSERT INTO "invoice_templates" ("id", "name", "is_system", "is_default")
VALUES ('ivt_000000000001', 'Standard', true, NOT EXISTS (SELECT 1 FROM "invoice_templates" WHERE "is_default")),
       ('ivt_000000000002', 'Modern', true, false)
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "invoice_template_revisions" ("id", "template_id", "revision", "document")
VALUES ('ivr_000000000001', 'ivt_000000000001', 1, '{"version":1,"style":"classic","accentColor":"#0f172a","font":"helvetica","numberFormat":"language","logoPosition":"left","addressPreset":"standard","blocks":[{"type":"introText","visible":true},{"type":"sessionTable","visible":true},{"type":"taxSummary","visible":true},{"type":"totals","visible":true},{"type":"creditNoteReference","visible":true},{"type":"paymentDetails","visible":true},{"type":"paymentQr","visible":true},{"type":"closingText","visible":true}],"columns":["description","quantity","unitPrice","taxRate","net"],"labels":{"en":{"title":"INVOICE","creditNoteTitle":"CREDIT NOTE","billedTo":"BILLED TO","from":"FROM","status":"Status","issued":"Issued","due":"Due","statuses.draft":"Draft","statuses.issued":"Issued","statuses.paid":"Paid","statuses.void":"Void","statuses.credited":"Credited","creditsInvoice":"Credits invoice","creditedBy":"Credit note","reason":"Reason","creditNotePaidNote":"The credited invoice was paid. The amount is refunded separately.","period":"Period","taxId":"VAT ID: {id}","sellerVatId":"VAT ID: {id}","sellerTaxNumber":"Tax ID: {id}","registrationNumber":"Registration no.: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Unknown driver","fleetCards":"Fleet RFID Cards","viaFleet":"Charged on account of {fleet}","description":"DESCRIPTION","quantity":"QTY","unitPrice":"UNIT PRICE","taxRate":"TAX RATE","taxRateValue":"{rate}%","amount":"AMOUNT","taxSummary":"TAX SUMMARY","netAmount":"Net amount","tax":"Tax","grossAmount":"Gross amount","subtotal":"Subtotal (net)","totalTax":"Total tax","total":"Total","amountsNote":"Unit prices and amounts exclude tax.","kinds.energy":"Energy","kinds.time":"Charging time","kinds.sessionFee":"Session fee","kinds.idleFee":"Idle fee","kinds.reservationFee":"Reservation fee","kinds.cancellationFee":"Reservation cancellation fee","kinds.noShowFee":"Reservation no-show fee","session":"Charging session {date} ({kwh} kWh)","segment":"Segment {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"PAYMENT INFORMATION","paymentAccountHolder":"Account holder","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Payment reference","paymentTransfer":"Please transfer {amount} by {date}, quoting the payment reference {reference}.","paymentTransferNoDue":"Please transfer {amount}, quoting the payment reference {reference}.","paymentQrHint":"Scan with your banking app to pay by SEPA transfer.","paymentPaid":"Paid on {date}. No payment is due.","paymentPaidByCard":"Paid by card on {date}. No payment is due.","paymentCreditNote":"No payment is due. The amount is refunded or offset against open invoices.","servicePeriod":"Service period","discountRow":"Discount: {label}","discountsTotal":"Discounts","listSubtotal":"Subtotal before discounts","pageNumber":"Page {page} of {pages}","paymentQrFallbackHint":"Scan the QR code to pay.","columns.description":"DESCRIPTION","columns.date":"DATE","columns.startTime":"START","columns.endTime":"END","columns.duration":"DURATION","columns.site":"SITE","columns.station":"STATION","columns.unit":"UNIT","columns.evse":"EVSE","columns.connector":"CONNECTOR","columns.token":"RFID CARD","columns.driver":"DRIVER","columns.energyKwh":"KWH","columns.pricePerKwh":"PRICE/KWH","columns.quantity":"QTY","columns.unitPrice":"UNIT PRICE","columns.energyFee":"ENERGY","columns.timeFee":"TIME","columns.sessionFee":"SESSION FEE","columns.idleFee":"IDLE FEE","columns.net":"AMOUNT","columns.taxRate":"TAX RATE","columns.tax":"TAX","columns.gross":"GROSS","columns.transactionId":"TRANSACTION","columns.tariff":"TARIFF"},"de":{"title":"RECHNUNG","creditNoteTitle":"STORNORECHNUNG","billedTo":"RECHNUNGSEMPFÄNGER","from":"RECHNUNGSSTELLER","status":"Status","issued":"Rechnungsdatum","due":"Fällig am","statuses.draft":"Entwurf","statuses.issued":"Ausgestellt","statuses.paid":"Bezahlt","statuses.void":"Storniert","statuses.credited":"Storniert (Stornorechnung)","creditsInvoice":"Zu Rechnung","creditedBy":"Stornorechnung","reason":"Grund","creditNotePaidNote":"Die stornierte Rechnung wurde bezahlt. Der Betrag wird gesondert erstattet.","period":"Zeitraum","taxId":"USt-IdNr.: {id}","sellerVatId":"USt-IdNr.: {id}","sellerTaxNumber":"Steuernummer: {id}","registrationNumber":"Registernummer: {id}","driverSubtotal":"Zwischensumme {driver}","unknownDriver":"Unbekannter Fahrer","fleetCards":"RFID-Karten der Flotte","viaFleet":"Abgerechnet über das Konto von {fleet}","description":"BESCHREIBUNG","quantity":"MENGE","unitPrice":"EINZELPREIS","taxRate":"STEUERSATZ","taxRateValue":"{rate} %","amount":"BETRAG","taxSummary":"STEUERAUFSTELLUNG","netAmount":"Nettobetrag","tax":"Steuer","grossAmount":"Bruttobetrag","subtotal":"Zwischensumme (netto)","totalTax":"Steuer gesamt","total":"Gesamtbetrag","amountsNote":"Einzelpreise und Beträge ohne Steuer.","kinds.energy":"Energie","kinds.time":"Ladezeit","kinds.sessionFee":"Gebühr pro Vorgang","kinds.idleFee":"Standgebühr","kinds.reservationFee":"Reservierungsgebühr","kinds.cancellationFee":"Stornogebühr Reservierung","kinds.noShowFee":"Gebühr für nicht genutzte Reservierung","session":"Ladevorgang {date} ({kwh} kWh)","segment":"Abschnitt {n}: {label}","idleFeeMinutes":"{label}, {minutes} Min.","paymentInformation":"ZAHLUNGSINFORMATIONEN","paymentAccountHolder":"Kontoinhaber","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Verwendungszweck","paymentTransfer":"Bitte überweisen Sie {amount} bis zum {date} unter Angabe des Verwendungszwecks {reference}.","paymentTransferNoDue":"Bitte überweisen Sie {amount} unter Angabe des Verwendungszwecks {reference}.","paymentQrHint":"Mit der Banking-App scannen, um per SEPA-Überweisung zu bezahlen.","paymentPaid":"Bezahlt am {date}. Es ist keine Zahlung fällig.","paymentPaidByCard":"Am {date} per Karte bezahlt. Es ist keine Zahlung fällig.","paymentCreditNote":"Es ist keine Zahlung fällig. Der Betrag wird erstattet oder mit offenen Rechnungen verrechnet.","servicePeriod":"Leistungszeitraum","discountRow":"Rabatt: {label}","discountsTotal":"Rabatte","listSubtotal":"Zwischensumme vor Rabatten","pageNumber":"Seite {page} von {pages}","paymentQrFallbackHint":"QR-Code scannen, um zu bezahlen.","columns.description":"BESCHREIBUNG","columns.date":"DATUM","columns.startTime":"BEGINN","columns.endTime":"ENDE","columns.duration":"DAUER","columns.site":"STANDORT","columns.station":"LADESTATION","columns.unit":"EINHEIT","columns.evse":"EVSE","columns.connector":"ANSCHLUSS","columns.token":"RFID-KARTE","columns.driver":"FAHRER","columns.energyKwh":"KWH","columns.pricePerKwh":"PREIS/KWH","columns.quantity":"MENGE","columns.unitPrice":"EINZELPREIS","columns.energyFee":"ENERGIE","columns.timeFee":"ZEIT","columns.sessionFee":"STARTGEBÜHR","columns.idleFee":"BLOCKIERGEBÜHR","columns.net":"BETRAG","columns.taxRate":"STEUERSATZ","columns.tax":"STEUER","columns.gross":"BRUTTO","columns.transactionId":"TRANSAKTION","columns.tariff":"TARIF"},"es":{"title":"FACTURA","creditNoteTitle":"NOTA DE CRÉDITO","billedTo":"FACTURADO A","from":"EMISOR","status":"Estado","issued":"Emitida","due":"Vencimiento","statuses.draft":"Borrador","statuses.issued":"Emitida","statuses.paid":"Pagada","statuses.void":"Anulada","statuses.credited":"Acreditada","creditsInvoice":"Acredita la factura","creditedBy":"Nota de crédito","reason":"Motivo","creditNotePaidNote":"La factura acreditada fue pagada. El importe se reembolsa por separado.","period":"Periodo","taxId":"NIF/CIF: {id}","sellerVatId":"NIF-IVA: {id}","sellerTaxNumber":"Identificación fiscal: {id}","registrationNumber":"N.º de registro: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Conductor desconocido","fleetCards":"Tarjetas RFID de la flota","viaFleet":"Cargado a la cuenta de {fleet}","description":"DESCRIPCIÓN","quantity":"CANT.","unitPrice":"PRECIO UNITARIO","taxRate":"TIPO IMPOSITIVO","taxRateValue":"{rate} %","amount":"IMPORTE","taxSummary":"DESGLOSE DE IMPUESTOS","netAmount":"Base imponible","tax":"Impuesto","grossAmount":"Importe bruto","subtotal":"Subtotal (base imponible)","totalTax":"Total impuestos","total":"Total","amountsNote":"Los precios unitarios y los importes no incluyen impuestos.","kinds.energy":"Energía","kinds.time":"Tiempo de carga","kinds.sessionFee":"Tarifa por sesión","kinds.idleFee":"Tarifa de inactividad","kinds.reservationFee":"Tarifa de reserva","kinds.cancellationFee":"Tarifa de cancelación de reserva","kinds.noShowFee":"Tarifa por reserva no utilizada","session":"Sesión de carga {date} ({kwh} kWh)","segment":"Tramo {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"INFORMACIÓN DE PAGO","paymentAccountHolder":"Titular de la cuenta","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Banco","paymentReference":"Referencia de pago","paymentTransfer":"Transfiera {amount} antes del {date} indicando la referencia de pago {reference}.","paymentTransferNoDue":"Transfiera {amount} indicando la referencia de pago {reference}.","paymentQrHint":"Escanee el código con su app bancaria para pagar por transferencia SEPA.","paymentPaid":"Pagada el {date}. No hay ningún pago pendiente.","paymentPaidByCard":"Pagada con tarjeta el {date}. No hay ningún pago pendiente.","paymentCreditNote":"No hay ningún pago pendiente. El importe se reembolsa o se compensa con facturas pendientes.","servicePeriod":"Período del servicio","discountRow":"Descuento: {label}","discountsTotal":"Descuentos","listSubtotal":"Subtotal antes de descuentos","pageNumber":"Página {page} de {pages}","paymentQrFallbackHint":"Escanee el código QR para pagar.","columns.description":"DESCRIPCIÓN","columns.date":"FECHA","columns.startTime":"INICIO","columns.endTime":"FIN","columns.duration":"DURACIÓN","columns.site":"UBICACIÓN","columns.station":"ESTACIÓN","columns.unit":"UNIDAD","columns.evse":"EVSE","columns.connector":"CONECTOR","columns.token":"TARJETA RFID","columns.driver":"CONDUCTOR","columns.energyKwh":"KWH","columns.pricePerKwh":"PRECIO/KWH","columns.quantity":"CANT.","columns.unitPrice":"PRECIO UNITARIO","columns.energyFee":"ENERGÍA","columns.timeFee":"TIEMPO","columns.sessionFee":"TARIFA DE SESIÓN","columns.idleFee":"TARIFA DE INACTIVIDAD","columns.net":"IMPORTE","columns.taxRate":"TIPO IMPOSITIVO","columns.tax":"IMPUESTO","columns.gross":"BRUTO","columns.transactionId":"TRANSACCIÓN","columns.tariff":"TARIFA"},"zh":{"title":"发票","creditNoteTitle":"贷项通知单","billedTo":"账单对象","from":"开票方","status":"状态","issued":"开具日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已开具","statuses.paid":"已支付","statuses.void":"已作废","statuses.credited":"已贷记","creditsInvoice":"对应发票","creditedBy":"贷项通知单","reason":"原因","creditNotePaidNote":"被贷记的发票已支付。款项将另行退还。","period":"账期","taxId":"税号：{id}","sellerVatId":"增值税号：{id}","sellerTaxNumber":"税号：{id}","registrationNumber":"注册号：{id}","driverSubtotal":"{driver} 小计","unknownDriver":"未知驾驶员","fleetCards":"车队 RFID 卡","viaFleet":"通过 {fleet} 账户计费","description":"描述","quantity":"数量","unitPrice":"单价","taxRate":"税率","taxRateValue":"{rate}%","amount":"金额","taxSummary":"税额明细","netAmount":"不含税金额","tax":"税额","grossAmount":"含税金额","subtotal":"小计（不含税）","totalTax":"税额合计","total":"合计","amountsNote":"单价和金额均不含税。","kinds.energy":"电量","kinds.time":"充电时长","kinds.sessionFee":"每次会话费用","kinds.idleFee":"闲置费","kinds.reservationFee":"预约保留费","kinds.cancellationFee":"预约取消费","kinds.noShowFee":"预约未到场费","session":"充电会话 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分钟","paymentInformation":"付款信息","paymentAccountHolder":"账户持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"银行","paymentReference":"付款备注","paymentTransfer":"请于 {date} 前转账 {amount}，并注明付款备注 {reference}。","paymentTransferNoDue":"请转账 {amount}，并注明付款备注 {reference}。","paymentQrHint":"使用银行应用扫描二维码，通过 SEPA 转账付款。","paymentPaid":"已于 {date} 付款，无需再付款。","paymentPaidByCard":"已于 {date} 通过银行卡付款，无需再付款。","paymentCreditNote":"无需付款。该金额将退还或与未结发票抵销。","servicePeriod":"服务期间","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小计","pageNumber":"第 {page} 页，共 {pages} 页","paymentQrFallbackHint":"扫描二维码付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"开始","columns.endTime":"结束","columns.duration":"时长","columns.site":"站点","columns.station":"充电桩","columns.unit":"单元","columns.evse":"EVSE","columns.connector":"接口","columns.token":"RFID 卡","columns.driver":"驾驶员","columns.energyKwh":"千瓦时","columns.pricePerKwh":"每千瓦时价格","columns.quantity":"数量","columns.unitPrice":"单价","columns.energyFee":"电量费","columns.timeFee":"时长费","columns.sessionFee":"启动费","columns.idleFee":"占位费","columns.net":"金额","columns.taxRate":"税率","columns.tax":"税额","columns.gross":"含税金额","columns.transactionId":"交易","columns.tariff":"资费"},"zh-TW":{"title":"發票","creditNoteTitle":"貸項通知單","billedTo":"帳單對象","from":"開立方","status":"狀態","issued":"開立日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已開立","statuses.paid":"已付款","statuses.void":"已作廢","statuses.credited":"已貸記","creditsInvoice":"對應發票","creditedBy":"貸項通知單","reason":"原因","creditNotePaidNote":"被貸記的發票已付款。款項將另行退還。","period":"帳期","taxId":"統一編號：{id}","sellerVatId":"加值稅號：{id}","sellerTaxNumber":"稅號：{id}","registrationNumber":"登記字號：{id}","driverSubtotal":"{driver} 小計","unknownDriver":"未知駕駛員","fleetCards":"車隊 RFID 卡","viaFleet":"透過 {fleet} 帳戶計費","description":"描述","quantity":"數量","unitPrice":"單價","taxRate":"稅率","taxRateValue":"{rate}%","amount":"金額","taxSummary":"稅額明細","netAmount":"未稅金額","tax":"稅額","grossAmount":"含稅金額","subtotal":"小計（未稅）","totalTax":"稅額合計","total":"合計","amountsNote":"單價與金額均未稅。","kinds.energy":"電量","kinds.time":"充電時長","kinds.sessionFee":"每次會話費用","kinds.idleFee":"閒置費","kinds.reservationFee":"預約保留費","kinds.cancellationFee":"預約取消費","kinds.noShowFee":"預約未到場費","session":"充電會話 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分鐘","paymentInformation":"付款資訊","paymentAccountHolder":"帳戶持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"銀行","paymentReference":"付款備註","paymentTransfer":"請於 {date} 前轉帳 {amount}，並註明付款備註 {reference}。","paymentTransferNoDue":"請轉帳 {amount}，並註明付款備註 {reference}。","paymentQrHint":"使用銀行應用程式掃描 QR 碼，以 SEPA 轉帳付款。","paymentPaid":"已於 {date} 付款，無需再付款。","paymentPaidByCard":"已於 {date} 以卡片付款，無需再付款。","paymentCreditNote":"無需付款。該金額將退還或與未結發票抵銷。","servicePeriod":"服務期間","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小計","pageNumber":"第 {page} 頁，共 {pages} 頁","paymentQrFallbackHint":"掃描 QR 碼付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"開始","columns.endTime":"結束","columns.duration":"時長","columns.site":"站點","columns.station":"充電樁","columns.unit":"單元","columns.evse":"EVSE","columns.connector":"插頭","columns.token":"RFID 卡","columns.driver":"駕駛員","columns.energyKwh":"千瓦時","columns.pricePerKwh":"每千瓦時價格","columns.quantity":"數量","columns.unitPrice":"單價","columns.energyFee":"電量費","columns.timeFee":"時長費","columns.sessionFee":"啟動費","columns.idleFee":"佔位費","columns.net":"金額","columns.taxRate":"稅率","columns.tax":"稅額","columns.gross":"含稅金額","columns.transactionId":"交易","columns.tariff":"費率"}},"texts":{"en":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"de":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"es":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh-TW":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""}},"smallInvoiceProfile":false,"letterheadCarriesSellerDetails":false,"letterheadTopMm":0,"letterheadBottomMm":0}'::jsonb),
       ('ivr_000000000002', 'ivt_000000000002', 1, '{"version":1,"style":"modern","accentColor":"#2563eb","font":"helvetica","numberFormat":"language","logoPosition":"left","addressPreset":"standard","blocks":[{"type":"introText","visible":true},{"type":"sessionTable","visible":true},{"type":"taxSummary","visible":true},{"type":"totals","visible":true},{"type":"creditNoteReference","visible":true},{"type":"paymentDetails","visible":true},{"type":"paymentQr","visible":true},{"type":"closingText","visible":true}],"columns":["description","quantity","unitPrice","taxRate","net"],"labels":{"en":{"title":"INVOICE","creditNoteTitle":"CREDIT NOTE","billedTo":"BILLED TO","from":"FROM","status":"Status","issued":"Issued","due":"Due","statuses.draft":"Draft","statuses.issued":"Issued","statuses.paid":"Paid","statuses.void":"Void","statuses.credited":"Credited","creditsInvoice":"Credits invoice","creditedBy":"Credit note","reason":"Reason","creditNotePaidNote":"The credited invoice was paid. The amount is refunded separately.","period":"Period","taxId":"VAT ID: {id}","sellerVatId":"VAT ID: {id}","sellerTaxNumber":"Tax ID: {id}","registrationNumber":"Registration no.: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Unknown driver","fleetCards":"Fleet RFID Cards","viaFleet":"Charged on account of {fleet}","description":"DESCRIPTION","quantity":"QTY","unitPrice":"UNIT PRICE","taxRate":"TAX RATE","taxRateValue":"{rate}%","amount":"AMOUNT","taxSummary":"TAX SUMMARY","netAmount":"Net amount","tax":"Tax","grossAmount":"Gross amount","subtotal":"Subtotal (net)","totalTax":"Total tax","total":"Total","amountsNote":"Unit prices and amounts exclude tax.","kinds.energy":"Energy","kinds.time":"Charging time","kinds.sessionFee":"Session fee","kinds.idleFee":"Idle fee","kinds.reservationFee":"Reservation fee","kinds.cancellationFee":"Reservation cancellation fee","kinds.noShowFee":"Reservation no-show fee","session":"Charging session {date} ({kwh} kWh)","segment":"Segment {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"PAYMENT INFORMATION","paymentAccountHolder":"Account holder","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Payment reference","paymentTransfer":"Please transfer {amount} by {date}, quoting the payment reference {reference}.","paymentTransferNoDue":"Please transfer {amount}, quoting the payment reference {reference}.","paymentQrHint":"Scan with your banking app to pay by SEPA transfer.","paymentPaid":"Paid on {date}. No payment is due.","paymentPaidByCard":"Paid by card on {date}. No payment is due.","paymentCreditNote":"No payment is due. The amount is refunded or offset against open invoices.","servicePeriod":"Service period","discountRow":"Discount: {label}","discountsTotal":"Discounts","listSubtotal":"Subtotal before discounts","pageNumber":"Page {page} of {pages}","paymentQrFallbackHint":"Scan the QR code to pay.","columns.description":"DESCRIPTION","columns.date":"DATE","columns.startTime":"START","columns.endTime":"END","columns.duration":"DURATION","columns.site":"SITE","columns.station":"STATION","columns.unit":"UNIT","columns.evse":"EVSE","columns.connector":"CONNECTOR","columns.token":"RFID CARD","columns.driver":"DRIVER","columns.energyKwh":"KWH","columns.pricePerKwh":"PRICE/KWH","columns.quantity":"QTY","columns.unitPrice":"UNIT PRICE","columns.energyFee":"ENERGY","columns.timeFee":"TIME","columns.sessionFee":"SESSION FEE","columns.idleFee":"IDLE FEE","columns.net":"AMOUNT","columns.taxRate":"TAX RATE","columns.tax":"TAX","columns.gross":"GROSS","columns.transactionId":"TRANSACTION","columns.tariff":"TARIFF"},"de":{"title":"RECHNUNG","creditNoteTitle":"STORNORECHNUNG","billedTo":"RECHNUNGSEMPFÄNGER","from":"RECHNUNGSSTELLER","status":"Status","issued":"Rechnungsdatum","due":"Fällig am","statuses.draft":"Entwurf","statuses.issued":"Ausgestellt","statuses.paid":"Bezahlt","statuses.void":"Storniert","statuses.credited":"Storniert (Stornorechnung)","creditsInvoice":"Zu Rechnung","creditedBy":"Stornorechnung","reason":"Grund","creditNotePaidNote":"Die stornierte Rechnung wurde bezahlt. Der Betrag wird gesondert erstattet.","period":"Zeitraum","taxId":"USt-IdNr.: {id}","sellerVatId":"USt-IdNr.: {id}","sellerTaxNumber":"Steuernummer: {id}","registrationNumber":"Registernummer: {id}","driverSubtotal":"Zwischensumme {driver}","unknownDriver":"Unbekannter Fahrer","fleetCards":"RFID-Karten der Flotte","viaFleet":"Abgerechnet über das Konto von {fleet}","description":"BESCHREIBUNG","quantity":"MENGE","unitPrice":"EINZELPREIS","taxRate":"STEUERSATZ","taxRateValue":"{rate} %","amount":"BETRAG","taxSummary":"STEUERAUFSTELLUNG","netAmount":"Nettobetrag","tax":"Steuer","grossAmount":"Bruttobetrag","subtotal":"Zwischensumme (netto)","totalTax":"Steuer gesamt","total":"Gesamtbetrag","amountsNote":"Einzelpreise und Beträge ohne Steuer.","kinds.energy":"Energie","kinds.time":"Ladezeit","kinds.sessionFee":"Gebühr pro Vorgang","kinds.idleFee":"Standgebühr","kinds.reservationFee":"Reservierungsgebühr","kinds.cancellationFee":"Stornogebühr Reservierung","kinds.noShowFee":"Gebühr für nicht genutzte Reservierung","session":"Ladevorgang {date} ({kwh} kWh)","segment":"Abschnitt {n}: {label}","idleFeeMinutes":"{label}, {minutes} Min.","paymentInformation":"ZAHLUNGSINFORMATIONEN","paymentAccountHolder":"Kontoinhaber","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Verwendungszweck","paymentTransfer":"Bitte überweisen Sie {amount} bis zum {date} unter Angabe des Verwendungszwecks {reference}.","paymentTransferNoDue":"Bitte überweisen Sie {amount} unter Angabe des Verwendungszwecks {reference}.","paymentQrHint":"Mit der Banking-App scannen, um per SEPA-Überweisung zu bezahlen.","paymentPaid":"Bezahlt am {date}. Es ist keine Zahlung fällig.","paymentPaidByCard":"Am {date} per Karte bezahlt. Es ist keine Zahlung fällig.","paymentCreditNote":"Es ist keine Zahlung fällig. Der Betrag wird erstattet oder mit offenen Rechnungen verrechnet.","servicePeriod":"Leistungszeitraum","discountRow":"Rabatt: {label}","discountsTotal":"Rabatte","listSubtotal":"Zwischensumme vor Rabatten","pageNumber":"Seite {page} von {pages}","paymentQrFallbackHint":"QR-Code scannen, um zu bezahlen.","columns.description":"BESCHREIBUNG","columns.date":"DATUM","columns.startTime":"BEGINN","columns.endTime":"ENDE","columns.duration":"DAUER","columns.site":"STANDORT","columns.station":"LADESTATION","columns.unit":"EINHEIT","columns.evse":"EVSE","columns.connector":"ANSCHLUSS","columns.token":"RFID-KARTE","columns.driver":"FAHRER","columns.energyKwh":"KWH","columns.pricePerKwh":"PREIS/KWH","columns.quantity":"MENGE","columns.unitPrice":"EINZELPREIS","columns.energyFee":"ENERGIE","columns.timeFee":"ZEIT","columns.sessionFee":"STARTGEBÜHR","columns.idleFee":"BLOCKIERGEBÜHR","columns.net":"BETRAG","columns.taxRate":"STEUERSATZ","columns.tax":"STEUER","columns.gross":"BRUTTO","columns.transactionId":"TRANSAKTION","columns.tariff":"TARIF"},"es":{"title":"FACTURA","creditNoteTitle":"NOTA DE CRÉDITO","billedTo":"FACTURADO A","from":"EMISOR","status":"Estado","issued":"Emitida","due":"Vencimiento","statuses.draft":"Borrador","statuses.issued":"Emitida","statuses.paid":"Pagada","statuses.void":"Anulada","statuses.credited":"Acreditada","creditsInvoice":"Acredita la factura","creditedBy":"Nota de crédito","reason":"Motivo","creditNotePaidNote":"La factura acreditada fue pagada. El importe se reembolsa por separado.","period":"Periodo","taxId":"NIF/CIF: {id}","sellerVatId":"NIF-IVA: {id}","sellerTaxNumber":"Identificación fiscal: {id}","registrationNumber":"N.º de registro: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Conductor desconocido","fleetCards":"Tarjetas RFID de la flota","viaFleet":"Cargado a la cuenta de {fleet}","description":"DESCRIPCIÓN","quantity":"CANT.","unitPrice":"PRECIO UNITARIO","taxRate":"TIPO IMPOSITIVO","taxRateValue":"{rate} %","amount":"IMPORTE","taxSummary":"DESGLOSE DE IMPUESTOS","netAmount":"Base imponible","tax":"Impuesto","grossAmount":"Importe bruto","subtotal":"Subtotal (base imponible)","totalTax":"Total impuestos","total":"Total","amountsNote":"Los precios unitarios y los importes no incluyen impuestos.","kinds.energy":"Energía","kinds.time":"Tiempo de carga","kinds.sessionFee":"Tarifa por sesión","kinds.idleFee":"Tarifa de inactividad","kinds.reservationFee":"Tarifa de reserva","kinds.cancellationFee":"Tarifa de cancelación de reserva","kinds.noShowFee":"Tarifa por reserva no utilizada","session":"Sesión de carga {date} ({kwh} kWh)","segment":"Tramo {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"INFORMACIÓN DE PAGO","paymentAccountHolder":"Titular de la cuenta","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Banco","paymentReference":"Referencia de pago","paymentTransfer":"Transfiera {amount} antes del {date} indicando la referencia de pago {reference}.","paymentTransferNoDue":"Transfiera {amount} indicando la referencia de pago {reference}.","paymentQrHint":"Escanee el código con su app bancaria para pagar por transferencia SEPA.","paymentPaid":"Pagada el {date}. No hay ningún pago pendiente.","paymentPaidByCard":"Pagada con tarjeta el {date}. No hay ningún pago pendiente.","paymentCreditNote":"No hay ningún pago pendiente. El importe se reembolsa o se compensa con facturas pendientes.","servicePeriod":"Período del servicio","discountRow":"Descuento: {label}","discountsTotal":"Descuentos","listSubtotal":"Subtotal antes de descuentos","pageNumber":"Página {page} de {pages}","paymentQrFallbackHint":"Escanee el código QR para pagar.","columns.description":"DESCRIPCIÓN","columns.date":"FECHA","columns.startTime":"INICIO","columns.endTime":"FIN","columns.duration":"DURACIÓN","columns.site":"UBICACIÓN","columns.station":"ESTACIÓN","columns.unit":"UNIDAD","columns.evse":"EVSE","columns.connector":"CONECTOR","columns.token":"TARJETA RFID","columns.driver":"CONDUCTOR","columns.energyKwh":"KWH","columns.pricePerKwh":"PRECIO/KWH","columns.quantity":"CANT.","columns.unitPrice":"PRECIO UNITARIO","columns.energyFee":"ENERGÍA","columns.timeFee":"TIEMPO","columns.sessionFee":"TARIFA DE SESIÓN","columns.idleFee":"TARIFA DE INACTIVIDAD","columns.net":"IMPORTE","columns.taxRate":"TIPO IMPOSITIVO","columns.tax":"IMPUESTO","columns.gross":"BRUTO","columns.transactionId":"TRANSACCIÓN","columns.tariff":"TARIFA"},"zh":{"title":"发票","creditNoteTitle":"贷项通知单","billedTo":"账单对象","from":"开票方","status":"状态","issued":"开具日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已开具","statuses.paid":"已支付","statuses.void":"已作废","statuses.credited":"已贷记","creditsInvoice":"对应发票","creditedBy":"贷项通知单","reason":"原因","creditNotePaidNote":"被贷记的发票已支付。款项将另行退还。","period":"账期","taxId":"税号：{id}","sellerVatId":"增值税号：{id}","sellerTaxNumber":"税号：{id}","registrationNumber":"注册号：{id}","driverSubtotal":"{driver} 小计","unknownDriver":"未知驾驶员","fleetCards":"车队 RFID 卡","viaFleet":"通过 {fleet} 账户计费","description":"描述","quantity":"数量","unitPrice":"单价","taxRate":"税率","taxRateValue":"{rate}%","amount":"金额","taxSummary":"税额明细","netAmount":"不含税金额","tax":"税额","grossAmount":"含税金额","subtotal":"小计（不含税）","totalTax":"税额合计","total":"合计","amountsNote":"单价和金额均不含税。","kinds.energy":"电量","kinds.time":"充电时长","kinds.sessionFee":"每次会话费用","kinds.idleFee":"闲置费","kinds.reservationFee":"预约保留费","kinds.cancellationFee":"预约取消费","kinds.noShowFee":"预约未到场费","session":"充电会话 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分钟","paymentInformation":"付款信息","paymentAccountHolder":"账户持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"银行","paymentReference":"付款备注","paymentTransfer":"请于 {date} 前转账 {amount}，并注明付款备注 {reference}。","paymentTransferNoDue":"请转账 {amount}，并注明付款备注 {reference}。","paymentQrHint":"使用银行应用扫描二维码，通过 SEPA 转账付款。","paymentPaid":"已于 {date} 付款，无需再付款。","paymentPaidByCard":"已于 {date} 通过银行卡付款，无需再付款。","paymentCreditNote":"无需付款。该金额将退还或与未结发票抵销。","servicePeriod":"服务期间","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小计","pageNumber":"第 {page} 页，共 {pages} 页","paymentQrFallbackHint":"扫描二维码付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"开始","columns.endTime":"结束","columns.duration":"时长","columns.site":"站点","columns.station":"充电桩","columns.unit":"单元","columns.evse":"EVSE","columns.connector":"接口","columns.token":"RFID 卡","columns.driver":"驾驶员","columns.energyKwh":"千瓦时","columns.pricePerKwh":"每千瓦时价格","columns.quantity":"数量","columns.unitPrice":"单价","columns.energyFee":"电量费","columns.timeFee":"时长费","columns.sessionFee":"启动费","columns.idleFee":"占位费","columns.net":"金额","columns.taxRate":"税率","columns.tax":"税额","columns.gross":"含税金额","columns.transactionId":"交易","columns.tariff":"资费"},"zh-TW":{"title":"發票","creditNoteTitle":"貸項通知單","billedTo":"帳單對象","from":"開立方","status":"狀態","issued":"開立日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已開立","statuses.paid":"已付款","statuses.void":"已作廢","statuses.credited":"已貸記","creditsInvoice":"對應發票","creditedBy":"貸項通知單","reason":"原因","creditNotePaidNote":"被貸記的發票已付款。款項將另行退還。","period":"帳期","taxId":"統一編號：{id}","sellerVatId":"加值稅號：{id}","sellerTaxNumber":"稅號：{id}","registrationNumber":"登記字號：{id}","driverSubtotal":"{driver} 小計","unknownDriver":"未知駕駛員","fleetCards":"車隊 RFID 卡","viaFleet":"透過 {fleet} 帳戶計費","description":"描述","quantity":"數量","unitPrice":"單價","taxRate":"稅率","taxRateValue":"{rate}%","amount":"金額","taxSummary":"稅額明細","netAmount":"未稅金額","tax":"稅額","grossAmount":"含稅金額","subtotal":"小計（未稅）","totalTax":"稅額合計","total":"合計","amountsNote":"單價與金額均未稅。","kinds.energy":"電量","kinds.time":"充電時長","kinds.sessionFee":"每次會話費用","kinds.idleFee":"閒置費","kinds.reservationFee":"預約保留費","kinds.cancellationFee":"預約取消費","kinds.noShowFee":"預約未到場費","session":"充電會話 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分鐘","paymentInformation":"付款資訊","paymentAccountHolder":"帳戶持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"銀行","paymentReference":"付款備註","paymentTransfer":"請於 {date} 前轉帳 {amount}，並註明付款備註 {reference}。","paymentTransferNoDue":"請轉帳 {amount}，並註明付款備註 {reference}。","paymentQrHint":"使用銀行應用程式掃描 QR 碼，以 SEPA 轉帳付款。","paymentPaid":"已於 {date} 付款，無需再付款。","paymentPaidByCard":"已於 {date} 以卡片付款，無需再付款。","paymentCreditNote":"無需付款。該金額將退還或與未結發票抵銷。","servicePeriod":"服務期間","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小計","pageNumber":"第 {page} 頁，共 {pages} 頁","paymentQrFallbackHint":"掃描 QR 碼付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"開始","columns.endTime":"結束","columns.duration":"時長","columns.site":"站點","columns.station":"充電樁","columns.unit":"單元","columns.evse":"EVSE","columns.connector":"插頭","columns.token":"RFID 卡","columns.driver":"駕駛員","columns.energyKwh":"千瓦時","columns.pricePerKwh":"每千瓦時價格","columns.quantity":"數量","columns.unitPrice":"單價","columns.energyFee":"電量費","columns.timeFee":"時長費","columns.sessionFee":"啟動費","columns.idleFee":"佔位費","columns.net":"金額","columns.taxRate":"稅率","columns.tax":"稅額","columns.gross":"含稅金額","columns.transactionId":"交易","columns.tariff":"費率"}},"texts":{"en":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"de":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"es":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh-TW":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""}},"smallInvoiceProfile":false,"letterheadCarriesSellerDetails":false,"letterheadTopMm":0,"letterheadBottomMm":0}'::jsonb)
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
UPDATE "invoice_templates" SET "current_revision_id" = 'ivr_000000000001'
WHERE "id" = 'ivt_000000000001' AND "current_revision_id" IS NULL;
--> statement-breakpoint
UPDATE "invoice_templates" SET "current_revision_id" = 'ivr_000000000002'
WHERE "id" = 'ivt_000000000002' AND "current_revision_id" IS NULL;
--> statement-breakpoint
INSERT INTO "invoice_template_revisions" ("id", "template_id", "revision", "document")
SELECT 'ivr_000000000003', 'ivt_000000000001', 2, '{"version":2,"style":"classic","accentColor":"#0f172a","font":"helvetica","numberFormat":"language","logoPosition":"left","addressPreset":"standard","blocks":[{"type":"introText","visible":true},{"type":"sessionTable","visible":true},{"type":"taxSummary","visible":true},{"type":"totals","visible":true},{"type":"creditNoteReference","visible":true},{"type":"paymentDetails","visible":true},{"type":"paymentQr","visible":true},{"type":"closingText","visible":true}],"columns":[{"key":"description","width":"auto","align":"left","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":false,"italic":false,"underline":false}},{"key":"quantity","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":false,"italic":false,"underline":false}},{"key":"unitPrice","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":true,"italic":false,"underline":false}},{"key":"taxRate","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":true,"italic":false,"underline":false}},{"key":"net","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":true,"italic":false,"underline":false}}],"labels":{"en":{"title":"INVOICE","creditNoteTitle":"CREDIT NOTE","billedTo":"BILLED TO","from":"FROM","documentNumber":"Number","status":"Status","issued":"Issued","due":"Due","statuses.draft":"Draft","statuses.issued":"Issued","statuses.paid":"Paid","statuses.void":"Void","statuses.credited":"Credited","creditsInvoice":"Credits invoice","creditedBy":"Credit note","reason":"Reason","creditNotePaidNote":"The credited invoice was paid. The amount is refunded separately.","period":"Period","taxId":"VAT ID: {id}","sellerVatId":"VAT ID: {id}","sellerTaxNumber":"Tax ID: {id}","registrationNumber":"Registration no.: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Unknown driver","fleetCards":"Fleet RFID Cards","viaFleet":"Charged on account of {fleet}","description":"DESCRIPTION","quantity":"QTY","unitPrice":"UNIT PRICE","taxRate":"TAX RATE","taxRateValue":"{rate}%","amount":"AMOUNT","taxSummary":"TAX SUMMARY","netAmount":"Net amount","tax":"Tax","grossAmount":"Gross amount","subtotal":"Subtotal (net)","totalTax":"Total tax","total":"Total","amountsNote":"Unit prices and amounts exclude tax.","kinds.energy":"Energy","kinds.time":"Charging time","kinds.sessionFee":"Session fee","kinds.idleFee":"Idle fee","kinds.reservationFee":"Reservation fee","kinds.cancellationFee":"Reservation cancellation fee","kinds.noShowFee":"Reservation no-show fee","session":"Charging session {date} ({kwh} kWh)","segment":"Segment {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"PAYMENT INFORMATION","paymentAccountHolder":"Account holder","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Payment reference","paymentTransfer":"Please transfer {amount} by {date}, quoting the payment reference {reference}.","paymentTransferNoDue":"Please transfer {amount}, quoting the payment reference {reference}.","paymentQrHint":"Scan with your banking app to pay by SEPA transfer.","paymentPaid":"Paid on {date}. No payment is due.","paymentPaidByCard":"Paid by card on {date}. No payment is due.","paymentCreditNote":"No payment is due. The amount is refunded or offset against open invoices.","servicePeriod":"Service period","discountRow":"Discount: {label}","discountsTotal":"Discounts","listSubtotal":"Subtotal before discounts","pageNumber":"Page {page} of {pages}","paymentQrFallbackHint":"Scan the QR code to pay.","columns.description":"DESCRIPTION","columns.date":"DATE","columns.startTime":"START","columns.endTime":"END","columns.duration":"DURATION","columns.site":"SITE","columns.station":"STATION","columns.unit":"UNIT","columns.evse":"EVSE","columns.connector":"CONNECTOR","columns.token":"RFID CARD","columns.driver":"DRIVER","columns.energyKwh":"KWH","columns.pricePerKwh":"PRICE/KWH","columns.quantity":"QTY","columns.unitPrice":"UNIT PRICE","columns.energyFee":"ENERGY","columns.timeFee":"TIME","columns.sessionFee":"SESSION FEE","columns.idleFee":"IDLE FEE","columns.net":"AMOUNT","columns.taxRate":"TAX RATE","columns.tax":"TAX","columns.gross":"GROSS","columns.transactionId":"TRANSACTION","columns.tariff":"TARIFF"},"de":{"title":"RECHNUNG","creditNoteTitle":"STORNORECHNUNG","billedTo":"RECHNUNGSEMPFÄNGER","from":"RECHNUNGSSTELLER","documentNumber":"Nummer","status":"Status","issued":"Rechnungsdatum","due":"Fällig am","statuses.draft":"Entwurf","statuses.issued":"Ausgestellt","statuses.paid":"Bezahlt","statuses.void":"Storniert","statuses.credited":"Storniert (Stornorechnung)","creditsInvoice":"Zu Rechnung","creditedBy":"Stornorechnung","reason":"Grund","creditNotePaidNote":"Die stornierte Rechnung wurde bezahlt. Der Betrag wird gesondert erstattet.","period":"Zeitraum","taxId":"USt-IdNr.: {id}","sellerVatId":"USt-IdNr.: {id}","sellerTaxNumber":"Steuernummer: {id}","registrationNumber":"Registernummer: {id}","driverSubtotal":"Zwischensumme {driver}","unknownDriver":"Unbekannter Fahrer","fleetCards":"RFID-Karten der Flotte","viaFleet":"Abgerechnet über das Konto von {fleet}","description":"BESCHREIBUNG","quantity":"MENGE","unitPrice":"EINZELPREIS","taxRate":"STEUERSATZ","taxRateValue":"{rate} %","amount":"BETRAG","taxSummary":"STEUERAUFSTELLUNG","netAmount":"Nettobetrag","tax":"Steuer","grossAmount":"Bruttobetrag","subtotal":"Zwischensumme (netto)","totalTax":"Steuer gesamt","total":"Gesamtbetrag","amountsNote":"Einzelpreise und Beträge ohne Steuer.","kinds.energy":"Energie","kinds.time":"Ladezeit","kinds.sessionFee":"Gebühr pro Vorgang","kinds.idleFee":"Standgebühr","kinds.reservationFee":"Reservierungsgebühr","kinds.cancellationFee":"Stornogebühr Reservierung","kinds.noShowFee":"Gebühr für nicht genutzte Reservierung","session":"Ladevorgang {date} ({kwh} kWh)","segment":"Abschnitt {n}: {label}","idleFeeMinutes":"{label}, {minutes} Min.","paymentInformation":"ZAHLUNGSINFORMATIONEN","paymentAccountHolder":"Kontoinhaber","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Verwendungszweck","paymentTransfer":"Bitte überweisen Sie {amount} bis zum {date} unter Angabe des Verwendungszwecks {reference}.","paymentTransferNoDue":"Bitte überweisen Sie {amount} unter Angabe des Verwendungszwecks {reference}.","paymentQrHint":"Mit der Banking-App scannen, um per SEPA-Überweisung zu bezahlen.","paymentPaid":"Bezahlt am {date}. Es ist keine Zahlung fällig.","paymentPaidByCard":"Am {date} per Karte bezahlt. Es ist keine Zahlung fällig.","paymentCreditNote":"Es ist keine Zahlung fällig. Der Betrag wird erstattet oder mit offenen Rechnungen verrechnet.","servicePeriod":"Leistungszeitraum","discountRow":"Rabatt: {label}","discountsTotal":"Rabatte","listSubtotal":"Zwischensumme vor Rabatten","pageNumber":"Seite {page} von {pages}","paymentQrFallbackHint":"QR-Code scannen, um zu bezahlen.","columns.description":"BESCHREIBUNG","columns.date":"DATUM","columns.startTime":"BEGINN","columns.endTime":"ENDE","columns.duration":"DAUER","columns.site":"STANDORT","columns.station":"LADESTATION","columns.unit":"EINHEIT","columns.evse":"EVSE","columns.connector":"ANSCHLUSS","columns.token":"RFID-KARTE","columns.driver":"FAHRER","columns.energyKwh":"KWH","columns.pricePerKwh":"PREIS/KWH","columns.quantity":"MENGE","columns.unitPrice":"EINZELPREIS","columns.energyFee":"ENERGIE","columns.timeFee":"ZEIT","columns.sessionFee":"STARTGEBÜHR","columns.idleFee":"BLOCKIERGEBÜHR","columns.net":"BETRAG","columns.taxRate":"STEUERSATZ","columns.tax":"STEUER","columns.gross":"BRUTTO","columns.transactionId":"TRANSAKTION","columns.tariff":"TARIF"},"es":{"title":"FACTURA","creditNoteTitle":"NOTA DE CRÉDITO","billedTo":"FACTURADO A","from":"EMISOR","documentNumber":"Número","status":"Estado","issued":"Emitida","due":"Vencimiento","statuses.draft":"Borrador","statuses.issued":"Emitida","statuses.paid":"Pagada","statuses.void":"Anulada","statuses.credited":"Acreditada","creditsInvoice":"Acredita la factura","creditedBy":"Nota de crédito","reason":"Motivo","creditNotePaidNote":"La factura acreditada fue pagada. El importe se reembolsa por separado.","period":"Periodo","taxId":"NIF/CIF: {id}","sellerVatId":"NIF-IVA: {id}","sellerTaxNumber":"Identificación fiscal: {id}","registrationNumber":"N.º de registro: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Conductor desconocido","fleetCards":"Tarjetas RFID de la flota","viaFleet":"Cargado a la cuenta de {fleet}","description":"DESCRIPCIÓN","quantity":"CANT.","unitPrice":"PRECIO UNITARIO","taxRate":"TIPO IMPOSITIVO","taxRateValue":"{rate} %","amount":"IMPORTE","taxSummary":"DESGLOSE DE IMPUESTOS","netAmount":"Base imponible","tax":"Impuesto","grossAmount":"Importe bruto","subtotal":"Subtotal (base imponible)","totalTax":"Total impuestos","total":"Total","amountsNote":"Los precios unitarios y los importes no incluyen impuestos.","kinds.energy":"Energía","kinds.time":"Tiempo de carga","kinds.sessionFee":"Tarifa por sesión","kinds.idleFee":"Tarifa de inactividad","kinds.reservationFee":"Tarifa de reserva","kinds.cancellationFee":"Tarifa de cancelación de reserva","kinds.noShowFee":"Tarifa por reserva no utilizada","session":"Sesión de carga {date} ({kwh} kWh)","segment":"Tramo {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"INFORMACIÓN DE PAGO","paymentAccountHolder":"Titular de la cuenta","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Banco","paymentReference":"Referencia de pago","paymentTransfer":"Transfiera {amount} antes del {date} indicando la referencia de pago {reference}.","paymentTransferNoDue":"Transfiera {amount} indicando la referencia de pago {reference}.","paymentQrHint":"Escanee el código con su app bancaria para pagar por transferencia SEPA.","paymentPaid":"Pagada el {date}. No hay ningún pago pendiente.","paymentPaidByCard":"Pagada con tarjeta el {date}. No hay ningún pago pendiente.","paymentCreditNote":"No hay ningún pago pendiente. El importe se reembolsa o se compensa con facturas pendientes.","servicePeriod":"Período del servicio","discountRow":"Descuento: {label}","discountsTotal":"Descuentos","listSubtotal":"Subtotal antes de descuentos","pageNumber":"Página {page} de {pages}","paymentQrFallbackHint":"Escanee el código QR para pagar.","columns.description":"DESCRIPCIÓN","columns.date":"FECHA","columns.startTime":"INICIO","columns.endTime":"FIN","columns.duration":"DURACIÓN","columns.site":"UBICACIÓN","columns.station":"ESTACIÓN","columns.unit":"UNIDAD","columns.evse":"EVSE","columns.connector":"CONECTOR","columns.token":"TARJETA RFID","columns.driver":"CONDUCTOR","columns.energyKwh":"KWH","columns.pricePerKwh":"PRECIO/KWH","columns.quantity":"CANT.","columns.unitPrice":"PRECIO UNITARIO","columns.energyFee":"ENERGÍA","columns.timeFee":"TIEMPO","columns.sessionFee":"TARIFA DE SESIÓN","columns.idleFee":"TARIFA DE INACTIVIDAD","columns.net":"IMPORTE","columns.taxRate":"TIPO IMPOSITIVO","columns.tax":"IMPUESTO","columns.gross":"BRUTO","columns.transactionId":"TRANSACCIÓN","columns.tariff":"TARIFA"},"zh":{"title":"发票","creditNoteTitle":"贷项通知单","billedTo":"账单对象","from":"开票方","documentNumber":"编号","status":"状态","issued":"开具日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已开具","statuses.paid":"已支付","statuses.void":"已作废","statuses.credited":"已贷记","creditsInvoice":"对应发票","creditedBy":"贷项通知单","reason":"原因","creditNotePaidNote":"被贷记的发票已支付。款项将另行退还。","period":"账期","taxId":"税号：{id}","sellerVatId":"增值税号：{id}","sellerTaxNumber":"税号：{id}","registrationNumber":"注册号：{id}","driverSubtotal":"{driver} 小计","unknownDriver":"未知驾驶员","fleetCards":"车队 RFID 卡","viaFleet":"通过 {fleet} 账户计费","description":"描述","quantity":"数量","unitPrice":"单价","taxRate":"税率","taxRateValue":"{rate}%","amount":"金额","taxSummary":"税额明细","netAmount":"不含税金额","tax":"税额","grossAmount":"含税金额","subtotal":"小计（不含税）","totalTax":"税额合计","total":"合计","amountsNote":"单价和金额均不含税。","kinds.energy":"电量","kinds.time":"充电时长","kinds.sessionFee":"每次会话费用","kinds.idleFee":"闲置费","kinds.reservationFee":"预约保留费","kinds.cancellationFee":"预约取消费","kinds.noShowFee":"预约未到场费","session":"充电会话 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分钟","paymentInformation":"付款信息","paymentAccountHolder":"账户持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"银行","paymentReference":"付款备注","paymentTransfer":"请于 {date} 前转账 {amount}，并注明付款备注 {reference}。","paymentTransferNoDue":"请转账 {amount}，并注明付款备注 {reference}。","paymentQrHint":"使用银行应用扫描二维码，通过 SEPA 转账付款。","paymentPaid":"已于 {date} 付款，无需再付款。","paymentPaidByCard":"已于 {date} 通过银行卡付款，无需再付款。","paymentCreditNote":"无需付款。该金额将退还或与未结发票抵销。","servicePeriod":"服务期间","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小计","pageNumber":"第 {page} 页，共 {pages} 页","paymentQrFallbackHint":"扫描二维码付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"开始","columns.endTime":"结束","columns.duration":"时长","columns.site":"站点","columns.station":"充电桩","columns.unit":"单元","columns.evse":"EVSE","columns.connector":"接口","columns.token":"RFID 卡","columns.driver":"驾驶员","columns.energyKwh":"千瓦时","columns.pricePerKwh":"每千瓦时价格","columns.quantity":"数量","columns.unitPrice":"单价","columns.energyFee":"电量费","columns.timeFee":"时长费","columns.sessionFee":"启动费","columns.idleFee":"占位费","columns.net":"金额","columns.taxRate":"税率","columns.tax":"税额","columns.gross":"含税金额","columns.transactionId":"交易","columns.tariff":"资费"},"zh-TW":{"title":"發票","creditNoteTitle":"貸項通知單","billedTo":"帳單對象","from":"開立方","documentNumber":"編號","status":"狀態","issued":"開立日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已開立","statuses.paid":"已付款","statuses.void":"已作廢","statuses.credited":"已貸記","creditsInvoice":"對應發票","creditedBy":"貸項通知單","reason":"原因","creditNotePaidNote":"被貸記的發票已付款。款項將另行退還。","period":"帳期","taxId":"統一編號：{id}","sellerVatId":"加值稅號：{id}","sellerTaxNumber":"稅號：{id}","registrationNumber":"登記字號：{id}","driverSubtotal":"{driver} 小計","unknownDriver":"未知駕駛員","fleetCards":"車隊 RFID 卡","viaFleet":"透過 {fleet} 帳戶計費","description":"描述","quantity":"數量","unitPrice":"單價","taxRate":"稅率","taxRateValue":"{rate}%","amount":"金額","taxSummary":"稅額明細","netAmount":"未稅金額","tax":"稅額","grossAmount":"含稅金額","subtotal":"小計（未稅）","totalTax":"稅額合計","total":"合計","amountsNote":"單價與金額均未稅。","kinds.energy":"電量","kinds.time":"充電時長","kinds.sessionFee":"每次會話費用","kinds.idleFee":"閒置費","kinds.reservationFee":"預約保留費","kinds.cancellationFee":"預約取消費","kinds.noShowFee":"預約未到場費","session":"充電會話 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分鐘","paymentInformation":"付款資訊","paymentAccountHolder":"帳戶持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"銀行","paymentReference":"付款備註","paymentTransfer":"請於 {date} 前轉帳 {amount}，並註明付款備註 {reference}。","paymentTransferNoDue":"請轉帳 {amount}，並註明付款備註 {reference}。","paymentQrHint":"使用銀行應用程式掃描 QR 碼，以 SEPA 轉帳付款。","paymentPaid":"已於 {date} 付款，無需再付款。","paymentPaidByCard":"已於 {date} 以卡片付款，無需再付款。","paymentCreditNote":"無需付款。該金額將退還或與未結發票抵銷。","servicePeriod":"服務期間","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小計","pageNumber":"第 {page} 頁，共 {pages} 頁","paymentQrFallbackHint":"掃描 QR 碼付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"開始","columns.endTime":"結束","columns.duration":"時長","columns.site":"站點","columns.station":"充電樁","columns.unit":"單元","columns.evse":"EVSE","columns.connector":"插頭","columns.token":"RFID 卡","columns.driver":"駕駛員","columns.energyKwh":"千瓦時","columns.pricePerKwh":"每千瓦時價格","columns.quantity":"數量","columns.unitPrice":"單價","columns.energyFee":"電量費","columns.timeFee":"時長費","columns.sessionFee":"啟動費","columns.idleFee":"佔位費","columns.net":"金額","columns.taxRate":"稅率","columns.tax":"稅額","columns.gross":"含稅金額","columns.transactionId":"交易","columns.tariff":"費率"}},"texts":{"en":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"de":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"es":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh-TW":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""}},"smallInvoiceProfile":false,"letterheadCarriesSellerDetails":false,"letterheadTopMm":0,"letterheadBottomMm":0,"description":{"parts":["summary","place"],"separator":" · "},"pageNumber":{"position":"topRight"},"numbering":{"invoicePattern":"INV-{YYYY}{MM}-{SEQ:4}","creditNotePattern":"CN-{YYYY}{MM}-{SEQ:4}","reset":"never","startAt":1},"sellerFields":[{"field":"address","visible":true,"placement":"seller"},{"field":"vatId","visible":true,"placement":"seller"},{"field":"taxNumber","visible":true,"placement":"seller"},{"field":"registrationNumber","visible":true,"placement":"seller"},{"field":"email","visible":true,"placement":"seller"},{"field":"phone","visible":true,"placement":"seller"}],"recipientFields":[{"field":"street","visible":true},{"field":"postalCodeCity","visible":true},{"field":"state","visible":true},{"field":"country","visible":true},{"field":"email","visible":true},{"field":"taxId","visible":true},{"field":"viaFleet","visible":true}],"rulesProfile":"auto","printFoldMarks":false}'::jsonb
WHERE EXISTS (SELECT 1 FROM "invoice_templates" WHERE "id" = 'ivt_000000000001' AND "current_revision_id" = 'ivr_000000000001')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "invoice_templates" SET "current_revision_id" = 'ivr_000000000003'
WHERE "id" = 'ivt_000000000001' AND "current_revision_id" = 'ivr_000000000001'
  AND EXISTS (SELECT 1 FROM "invoice_template_revisions" WHERE "id" = 'ivr_000000000003');
--> statement-breakpoint
INSERT INTO "invoice_template_revisions" ("id", "template_id", "revision", "document")
SELECT 'ivr_000000000004', 'ivt_000000000002', 2, '{"version":2,"style":"modern","accentColor":"#2563eb","font":"helvetica","numberFormat":"language","logoPosition":"left","addressPreset":"standard","blocks":[{"type":"introText","visible":true},{"type":"sessionTable","visible":true},{"type":"taxSummary","visible":true},{"type":"totals","visible":true},{"type":"creditNoteReference","visible":true},{"type":"paymentDetails","visible":true},{"type":"paymentQr","visible":true},{"type":"closingText","visible":true}],"columns":[{"key":"description","width":"auto","align":"left","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":false,"italic":false,"underline":false}},{"key":"quantity","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":false,"italic":false,"underline":false}},{"key":"unitPrice","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":true,"italic":false,"underline":false}},{"key":"taxRate","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":true,"italic":false,"underline":false}},{"key":"net","width":"auto","align":"right","format":{"weight":"regular","size":"normal","decimals":null,"showUnit":true,"italic":false,"underline":false}}],"labels":{"en":{"title":"INVOICE","creditNoteTitle":"CREDIT NOTE","billedTo":"BILLED TO","from":"FROM","documentNumber":"Number","status":"Status","issued":"Issued","due":"Due","statuses.draft":"Draft","statuses.issued":"Issued","statuses.paid":"Paid","statuses.void":"Void","statuses.credited":"Credited","creditsInvoice":"Credits invoice","creditedBy":"Credit note","reason":"Reason","creditNotePaidNote":"The credited invoice was paid. The amount is refunded separately.","period":"Period","taxId":"VAT ID: {id}","sellerVatId":"VAT ID: {id}","sellerTaxNumber":"Tax ID: {id}","registrationNumber":"Registration no.: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Unknown driver","fleetCards":"Fleet RFID Cards","viaFleet":"Charged on account of {fleet}","description":"DESCRIPTION","quantity":"QTY","unitPrice":"UNIT PRICE","taxRate":"TAX RATE","taxRateValue":"{rate}%","amount":"AMOUNT","taxSummary":"TAX SUMMARY","netAmount":"Net amount","tax":"Tax","grossAmount":"Gross amount","subtotal":"Subtotal (net)","totalTax":"Total tax","total":"Total","amountsNote":"Unit prices and amounts exclude tax.","kinds.energy":"Energy","kinds.time":"Charging time","kinds.sessionFee":"Session fee","kinds.idleFee":"Idle fee","kinds.reservationFee":"Reservation fee","kinds.cancellationFee":"Reservation cancellation fee","kinds.noShowFee":"Reservation no-show fee","session":"Charging session {date} ({kwh} kWh)","segment":"Segment {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"PAYMENT INFORMATION","paymentAccountHolder":"Account holder","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Payment reference","paymentTransfer":"Please transfer {amount} by {date}, quoting the payment reference {reference}.","paymentTransferNoDue":"Please transfer {amount}, quoting the payment reference {reference}.","paymentQrHint":"Scan with your banking app to pay by SEPA transfer.","paymentPaid":"Paid on {date}. No payment is due.","paymentPaidByCard":"Paid by card on {date}. No payment is due.","paymentCreditNote":"No payment is due. The amount is refunded or offset against open invoices.","servicePeriod":"Service period","discountRow":"Discount: {label}","discountsTotal":"Discounts","listSubtotal":"Subtotal before discounts","pageNumber":"Page {page} of {pages}","paymentQrFallbackHint":"Scan the QR code to pay.","columns.description":"DESCRIPTION","columns.date":"DATE","columns.startTime":"START","columns.endTime":"END","columns.duration":"DURATION","columns.site":"SITE","columns.station":"STATION","columns.unit":"UNIT","columns.evse":"EVSE","columns.connector":"CONNECTOR","columns.token":"RFID CARD","columns.driver":"DRIVER","columns.energyKwh":"KWH","columns.pricePerKwh":"PRICE/KWH","columns.quantity":"QTY","columns.unitPrice":"UNIT PRICE","columns.energyFee":"ENERGY","columns.timeFee":"TIME","columns.sessionFee":"SESSION FEE","columns.idleFee":"IDLE FEE","columns.net":"AMOUNT","columns.taxRate":"TAX RATE","columns.tax":"TAX","columns.gross":"GROSS","columns.transactionId":"TRANSACTION","columns.tariff":"TARIFF"},"de":{"title":"RECHNUNG","creditNoteTitle":"STORNORECHNUNG","billedTo":"RECHNUNGSEMPFÄNGER","from":"RECHNUNGSSTELLER","documentNumber":"Nummer","status":"Status","issued":"Rechnungsdatum","due":"Fällig am","statuses.draft":"Entwurf","statuses.issued":"Ausgestellt","statuses.paid":"Bezahlt","statuses.void":"Storniert","statuses.credited":"Storniert (Stornorechnung)","creditsInvoice":"Zu Rechnung","creditedBy":"Stornorechnung","reason":"Grund","creditNotePaidNote":"Die stornierte Rechnung wurde bezahlt. Der Betrag wird gesondert erstattet.","period":"Zeitraum","taxId":"USt-IdNr.: {id}","sellerVatId":"USt-IdNr.: {id}","sellerTaxNumber":"Steuernummer: {id}","registrationNumber":"Registernummer: {id}","driverSubtotal":"Zwischensumme {driver}","unknownDriver":"Unbekannter Fahrer","fleetCards":"RFID-Karten der Flotte","viaFleet":"Abgerechnet über das Konto von {fleet}","description":"BESCHREIBUNG","quantity":"MENGE","unitPrice":"EINZELPREIS","taxRate":"STEUERSATZ","taxRateValue":"{rate} %","amount":"BETRAG","taxSummary":"STEUERAUFSTELLUNG","netAmount":"Nettobetrag","tax":"Steuer","grossAmount":"Bruttobetrag","subtotal":"Zwischensumme (netto)","totalTax":"Steuer gesamt","total":"Gesamtbetrag","amountsNote":"Einzelpreise und Beträge ohne Steuer.","kinds.energy":"Energie","kinds.time":"Ladezeit","kinds.sessionFee":"Gebühr pro Vorgang","kinds.idleFee":"Standgebühr","kinds.reservationFee":"Reservierungsgebühr","kinds.cancellationFee":"Stornogebühr Reservierung","kinds.noShowFee":"Gebühr für nicht genutzte Reservierung","session":"Ladevorgang {date} ({kwh} kWh)","segment":"Abschnitt {n}: {label}","idleFeeMinutes":"{label}, {minutes} Min.","paymentInformation":"ZAHLUNGSINFORMATIONEN","paymentAccountHolder":"Kontoinhaber","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Bank","paymentReference":"Verwendungszweck","paymentTransfer":"Bitte überweisen Sie {amount} bis zum {date} unter Angabe des Verwendungszwecks {reference}.","paymentTransferNoDue":"Bitte überweisen Sie {amount} unter Angabe des Verwendungszwecks {reference}.","paymentQrHint":"Mit der Banking-App scannen, um per SEPA-Überweisung zu bezahlen.","paymentPaid":"Bezahlt am {date}. Es ist keine Zahlung fällig.","paymentPaidByCard":"Am {date} per Karte bezahlt. Es ist keine Zahlung fällig.","paymentCreditNote":"Es ist keine Zahlung fällig. Der Betrag wird erstattet oder mit offenen Rechnungen verrechnet.","servicePeriod":"Leistungszeitraum","discountRow":"Rabatt: {label}","discountsTotal":"Rabatte","listSubtotal":"Zwischensumme vor Rabatten","pageNumber":"Seite {page} von {pages}","paymentQrFallbackHint":"QR-Code scannen, um zu bezahlen.","columns.description":"BESCHREIBUNG","columns.date":"DATUM","columns.startTime":"BEGINN","columns.endTime":"ENDE","columns.duration":"DAUER","columns.site":"STANDORT","columns.station":"LADESTATION","columns.unit":"EINHEIT","columns.evse":"EVSE","columns.connector":"ANSCHLUSS","columns.token":"RFID-KARTE","columns.driver":"FAHRER","columns.energyKwh":"KWH","columns.pricePerKwh":"PREIS/KWH","columns.quantity":"MENGE","columns.unitPrice":"EINZELPREIS","columns.energyFee":"ENERGIE","columns.timeFee":"ZEIT","columns.sessionFee":"STARTGEBÜHR","columns.idleFee":"BLOCKIERGEBÜHR","columns.net":"BETRAG","columns.taxRate":"STEUERSATZ","columns.tax":"STEUER","columns.gross":"BRUTTO","columns.transactionId":"TRANSAKTION","columns.tariff":"TARIF"},"es":{"title":"FACTURA","creditNoteTitle":"NOTA DE CRÉDITO","billedTo":"FACTURADO A","from":"EMISOR","documentNumber":"Número","status":"Estado","issued":"Emitida","due":"Vencimiento","statuses.draft":"Borrador","statuses.issued":"Emitida","statuses.paid":"Pagada","statuses.void":"Anulada","statuses.credited":"Acreditada","creditsInvoice":"Acredita la factura","creditedBy":"Nota de crédito","reason":"Motivo","creditNotePaidNote":"La factura acreditada fue pagada. El importe se reembolsa por separado.","period":"Periodo","taxId":"NIF/CIF: {id}","sellerVatId":"NIF-IVA: {id}","sellerTaxNumber":"Identificación fiscal: {id}","registrationNumber":"N.º de registro: {id}","driverSubtotal":"Subtotal {driver}","unknownDriver":"Conductor desconocido","fleetCards":"Tarjetas RFID de la flota","viaFleet":"Cargado a la cuenta de {fleet}","description":"DESCRIPCIÓN","quantity":"CANT.","unitPrice":"PRECIO UNITARIO","taxRate":"TIPO IMPOSITIVO","taxRateValue":"{rate} %","amount":"IMPORTE","taxSummary":"DESGLOSE DE IMPUESTOS","netAmount":"Base imponible","tax":"Impuesto","grossAmount":"Importe bruto","subtotal":"Subtotal (base imponible)","totalTax":"Total impuestos","total":"Total","amountsNote":"Los precios unitarios y los importes no incluyen impuestos.","kinds.energy":"Energía","kinds.time":"Tiempo de carga","kinds.sessionFee":"Tarifa por sesión","kinds.idleFee":"Tarifa de inactividad","kinds.reservationFee":"Tarifa de reserva","kinds.cancellationFee":"Tarifa de cancelación de reserva","kinds.noShowFee":"Tarifa por reserva no utilizada","session":"Sesión de carga {date} ({kwh} kWh)","segment":"Tramo {n}: {label}","idleFeeMinutes":"{label}, {minutes} min","paymentInformation":"INFORMACIÓN DE PAGO","paymentAccountHolder":"Titular de la cuenta","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"Banco","paymentReference":"Referencia de pago","paymentTransfer":"Transfiera {amount} antes del {date} indicando la referencia de pago {reference}.","paymentTransferNoDue":"Transfiera {amount} indicando la referencia de pago {reference}.","paymentQrHint":"Escanee el código con su app bancaria para pagar por transferencia SEPA.","paymentPaid":"Pagada el {date}. No hay ningún pago pendiente.","paymentPaidByCard":"Pagada con tarjeta el {date}. No hay ningún pago pendiente.","paymentCreditNote":"No hay ningún pago pendiente. El importe se reembolsa o se compensa con facturas pendientes.","servicePeriod":"Período del servicio","discountRow":"Descuento: {label}","discountsTotal":"Descuentos","listSubtotal":"Subtotal antes de descuentos","pageNumber":"Página {page} de {pages}","paymentQrFallbackHint":"Escanee el código QR para pagar.","columns.description":"DESCRIPCIÓN","columns.date":"FECHA","columns.startTime":"INICIO","columns.endTime":"FIN","columns.duration":"DURACIÓN","columns.site":"UBICACIÓN","columns.station":"ESTACIÓN","columns.unit":"UNIDAD","columns.evse":"EVSE","columns.connector":"CONECTOR","columns.token":"TARJETA RFID","columns.driver":"CONDUCTOR","columns.energyKwh":"KWH","columns.pricePerKwh":"PRECIO/KWH","columns.quantity":"CANT.","columns.unitPrice":"PRECIO UNITARIO","columns.energyFee":"ENERGÍA","columns.timeFee":"TIEMPO","columns.sessionFee":"TARIFA DE SESIÓN","columns.idleFee":"TARIFA DE INACTIVIDAD","columns.net":"IMPORTE","columns.taxRate":"TIPO IMPOSITIVO","columns.tax":"IMPUESTO","columns.gross":"BRUTO","columns.transactionId":"TRANSACCIÓN","columns.tariff":"TARIFA"},"zh":{"title":"发票","creditNoteTitle":"贷项通知单","billedTo":"账单对象","from":"开票方","documentNumber":"编号","status":"状态","issued":"开具日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已开具","statuses.paid":"已支付","statuses.void":"已作废","statuses.credited":"已贷记","creditsInvoice":"对应发票","creditedBy":"贷项通知单","reason":"原因","creditNotePaidNote":"被贷记的发票已支付。款项将另行退还。","period":"账期","taxId":"税号：{id}","sellerVatId":"增值税号：{id}","sellerTaxNumber":"税号：{id}","registrationNumber":"注册号：{id}","driverSubtotal":"{driver} 小计","unknownDriver":"未知驾驶员","fleetCards":"车队 RFID 卡","viaFleet":"通过 {fleet} 账户计费","description":"描述","quantity":"数量","unitPrice":"单价","taxRate":"税率","taxRateValue":"{rate}%","amount":"金额","taxSummary":"税额明细","netAmount":"不含税金额","tax":"税额","grossAmount":"含税金额","subtotal":"小计（不含税）","totalTax":"税额合计","total":"合计","amountsNote":"单价和金额均不含税。","kinds.energy":"电量","kinds.time":"充电时长","kinds.sessionFee":"每次会话费用","kinds.idleFee":"闲置费","kinds.reservationFee":"预约保留费","kinds.cancellationFee":"预约取消费","kinds.noShowFee":"预约未到场费","session":"充电会话 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分钟","paymentInformation":"付款信息","paymentAccountHolder":"账户持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"银行","paymentReference":"付款备注","paymentTransfer":"请于 {date} 前转账 {amount}，并注明付款备注 {reference}。","paymentTransferNoDue":"请转账 {amount}，并注明付款备注 {reference}。","paymentQrHint":"使用银行应用扫描二维码，通过 SEPA 转账付款。","paymentPaid":"已于 {date} 付款，无需再付款。","paymentPaidByCard":"已于 {date} 通过银行卡付款，无需再付款。","paymentCreditNote":"无需付款。该金额将退还或与未结发票抵销。","servicePeriod":"服务期间","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小计","pageNumber":"第 {page} 页，共 {pages} 页","paymentQrFallbackHint":"扫描二维码付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"开始","columns.endTime":"结束","columns.duration":"时长","columns.site":"站点","columns.station":"充电桩","columns.unit":"单元","columns.evse":"EVSE","columns.connector":"接口","columns.token":"RFID 卡","columns.driver":"驾驶员","columns.energyKwh":"千瓦时","columns.pricePerKwh":"每千瓦时价格","columns.quantity":"数量","columns.unitPrice":"单价","columns.energyFee":"电量费","columns.timeFee":"时长费","columns.sessionFee":"启动费","columns.idleFee":"占位费","columns.net":"金额","columns.taxRate":"税率","columns.tax":"税额","columns.gross":"含税金额","columns.transactionId":"交易","columns.tariff":"资费"},"zh-TW":{"title":"發票","creditNoteTitle":"貸項通知單","billedTo":"帳單對象","from":"開立方","documentNumber":"編號","status":"狀態","issued":"開立日期","due":"到期日","statuses.draft":"草稿","statuses.issued":"已開立","statuses.paid":"已付款","statuses.void":"已作廢","statuses.credited":"已貸記","creditsInvoice":"對應發票","creditedBy":"貸項通知單","reason":"原因","creditNotePaidNote":"被貸記的發票已付款。款項將另行退還。","period":"帳期","taxId":"統一編號：{id}","sellerVatId":"加值稅號：{id}","sellerTaxNumber":"稅號：{id}","registrationNumber":"登記字號：{id}","driverSubtotal":"{driver} 小計","unknownDriver":"未知駕駛員","fleetCards":"車隊 RFID 卡","viaFleet":"透過 {fleet} 帳戶計費","description":"描述","quantity":"數量","unitPrice":"單價","taxRate":"稅率","taxRateValue":"{rate}%","amount":"金額","taxSummary":"稅額明細","netAmount":"未稅金額","tax":"稅額","grossAmount":"含稅金額","subtotal":"小計（未稅）","totalTax":"稅額合計","total":"合計","amountsNote":"單價與金額均未稅。","kinds.energy":"電量","kinds.time":"充電時長","kinds.sessionFee":"每次會話費用","kinds.idleFee":"閒置費","kinds.reservationFee":"預約保留費","kinds.cancellationFee":"預約取消費","kinds.noShowFee":"預約未到場費","session":"充電會話 {date}（{kwh} kWh）","segment":"第 {n} 段：{label}","idleFeeMinutes":"{label}，{minutes} 分鐘","paymentInformation":"付款資訊","paymentAccountHolder":"帳戶持有人","paymentIban":"IBAN","paymentBic":"BIC","paymentBank":"銀行","paymentReference":"付款備註","paymentTransfer":"請於 {date} 前轉帳 {amount}，並註明付款備註 {reference}。","paymentTransferNoDue":"請轉帳 {amount}，並註明付款備註 {reference}。","paymentQrHint":"使用銀行應用程式掃描 QR 碼，以 SEPA 轉帳付款。","paymentPaid":"已於 {date} 付款，無需再付款。","paymentPaidByCard":"已於 {date} 以卡片付款，無需再付款。","paymentCreditNote":"無需付款。該金額將退還或與未結發票抵銷。","servicePeriod":"服務期間","discountRow":"折扣：{label}","discountsTotal":"折扣","listSubtotal":"折扣前小計","pageNumber":"第 {page} 頁，共 {pages} 頁","paymentQrFallbackHint":"掃描 QR 碼付款。","columns.description":"描述","columns.date":"日期","columns.startTime":"開始","columns.endTime":"結束","columns.duration":"時長","columns.site":"站點","columns.station":"充電樁","columns.unit":"單元","columns.evse":"EVSE","columns.connector":"插頭","columns.token":"RFID 卡","columns.driver":"駕駛員","columns.energyKwh":"千瓦時","columns.pricePerKwh":"每千瓦時價格","columns.quantity":"數量","columns.unitPrice":"單價","columns.energyFee":"電量費","columns.timeFee":"時長費","columns.sessionFee":"啟動費","columns.idleFee":"佔位費","columns.net":"金額","columns.taxRate":"稅率","columns.tax":"稅額","columns.gross":"含稅金額","columns.transactionId":"交易","columns.tariff":"費率"}},"texts":{"en":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"de":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"es":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""},"zh-TW":{"intro":[],"closing":[],"footer":[],"zeroRateNote":""}},"smallInvoiceProfile":false,"letterheadCarriesSellerDetails":false,"letterheadTopMm":0,"letterheadBottomMm":0,"description":{"parts":["summary","place"],"separator":" · "},"pageNumber":{"position":"topRight"},"numbering":{"invoicePattern":"INV-{YYYY}{MM}-{SEQ:4}","creditNotePattern":"CN-{YYYY}{MM}-{SEQ:4}","reset":"never","startAt":1},"sellerFields":[{"field":"address","visible":true,"placement":"seller"},{"field":"vatId","visible":true,"placement":"seller"},{"field":"taxNumber","visible":true,"placement":"seller"},{"field":"registrationNumber","visible":true,"placement":"seller"},{"field":"email","visible":true,"placement":"seller"},{"field":"phone","visible":true,"placement":"seller"}],"recipientFields":[{"field":"street","visible":true},{"field":"postalCodeCity","visible":true},{"field":"state","visible":true},{"field":"country","visible":true},{"field":"email","visible":true},{"field":"taxId","visible":true},{"field":"viaFleet","visible":true}],"rulesProfile":"auto","printFoldMarks":false}'::jsonb
WHERE EXISTS (SELECT 1 FROM "invoice_templates" WHERE "id" = 'ivt_000000000002' AND "current_revision_id" = 'ivr_000000000002')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "invoice_templates" SET "current_revision_id" = 'ivr_000000000004'
WHERE "id" = 'ivt_000000000002' AND "current_revision_id" = 'ivr_000000000002'
  AND EXISTS (SELECT 1 FROM "invoice_template_revisions" WHERE "id" = 'ivr_000000000004');
-- invoice-template-sql:end
-- end of invoice templates block D
--> statement-breakpoint
-- v0.1.53 invoice templates, block C: every issued invoice without a snapshot
-- gets one from the current settings on the Standard template, once (source
-- 'backfill'). Before this
-- release an invoice PDF read the settings each time it was opened. Guarded by
-- NOT EXISTS, so a rerun inserts nothing.
INSERT INTO invoice_assets (sha256, kind, content_type, byte_size, bytes)
SELECT encode(sha256(logo.bytes), 'hex'), 'logo', logo.content_type, length(logo.bytes), logo.bytes
FROM (
  SELECT decode(split_part(value #>> '{}', ',', 2), 'base64') AS bytes,
         lower(split_part(split_part(value #>> '{}', ';', 1), ':', 2)) AS content_type
  FROM settings
  WHERE key = 'pdf.logo' AND value #>> '{}' ~* '^data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+$'
) logo
WHERE length(logo.bytes) > 0
  AND EXISTS (
    SELECT 1 FROM invoices i
    WHERE i.issued_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM invoice_snapshots s WHERE s.invoice_id = i.id)
  )
ON CONFLICT (sha256) DO NOTHING;
--> statement-breakpoint
WITH cfg AS (
  SELECT
    coalesce(max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.name'), 'EVtivity') AS name,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.street') AS street,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.zip') AS zip,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.city') AS city,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.state') AS state,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.country') AS country,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.vatId') AS vat_id,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.vatIdLabel') AS vat_id_label,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.taxNumber') AS tax_number,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.taxNumberLabel') AS tax_number_label,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.registrationNumber') AS registration_number,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.invoiceEmail') AS email,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.invoicePhone') AS phone,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.bankAccountHolder') AS account_holder,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.iban') AS iban,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.bic') AS bic,
    max(nullif(btrim(value #>> '{}'), '')) FILTER (WHERE key = 'company.bankName') AS bank_name,
    coalesce(bool_or(value = 'false'::jsonb) FILTER (WHERE key = 'invoice.epcQrEnabled'), false) AS epc_off,
    coalesce(max(value #>> '{}') FILTER (WHERE key = 'pdf.footer'), 'www.evtivity.com') AS footer,
    max(
      CASE WHEN key = 'pdf.logo' AND value #>> '{}' ~* '^data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+$'
             AND length(decode(split_part(value #>> '{}', ',', 2), 'base64')) > 0
        THEN encode(sha256(decode(split_part(value #>> '{}', ',', 2), 'base64')), 'hex') END
    ) AS logo_sha256
  FROM settings
)
INSERT INTO invoice_snapshots (
  invoice_id, schema_version, language, number_format, seller, bill_to, payment, branding,
  logo_sha256, service_period, status_at_issue, template_revision_id, source
)
SELECT
  i.id,
  1,
  CASE
    WHEN i.language IN ('en', 'de', 'es', 'zh', 'zh-TW') THEN i.language
    WHEN d.language IN ('en', 'de', 'es', 'zh', 'zh-TW') THEN d.language
    ELSE 'en'
  END,
  'language',
  jsonb_build_object(
    'name', cfg.name, 'street', cfg.street, 'zip', cfg.zip, 'city', cfg.city,
    'state', cfg.state, 'country', cfg.country, 'vatId', cfg.vat_id, 'vatIdLabel', cfg.vat_id_label,
    'taxNumber', cfg.tax_number, 'taxNumberLabel', cfg.tax_number_label,
    'registrationNumber', cfg.registration_number, 'email', cfg.email, 'phone', cfg.phone
  ),
  coalesce(
    CASE WHEN jsonb_typeof(i.bill_to) = 'object' THEN i.bill_to END,
    jsonb_build_object(
      'name', coalesce(
        nullif(btrim(d.billing_name), ''),
        nullif(btrim(coalesce(d.first_name, '') || ' ' || coalesce(d.last_name, '')), ''),
        nullif(btrim(d.email), ''),
        ''
      ),
      'street', nullif(btrim(d.billing_street), ''), 'city', nullif(btrim(d.billing_city), ''),
      'state', nullif(btrim(d.billing_state), ''), 'zip', nullif(btrim(d.billing_zip), ''),
      'country', nullif(btrim(d.billing_country), ''), 'taxId', NULL,
      'email', nullif(btrim(d.email), '')
    )
  ),
  jsonb_build_object(
    'accountHolder', cfg.account_holder, 'iban', cfg.iban, 'bic', cfg.bic, 'bankName', cfg.bank_name,
    'epcQrEnabled', NOT cfg.epc_off, 'qrFallback', '',
    'paymentTermsDays', CASE
      WHEN i.due_at IS NULL THEN 0
      ELSE greatest(0, round(extract(epoch FROM (i.due_at - i.issued_at)) / 86400))::int
    END
  ),
  jsonb_build_object('footer', cfg.footer, 'logoSha256', cfg.logo_sha256),
  cfg.logo_sha256,
  (
    SELECT CASE WHEN min(coalesce(cs.started_at, cs.ended_at)) IS NULL THEN NULL ELSE jsonb_build_object(
      'start', to_char(min(coalesce(cs.started_at, cs.ended_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'end', to_char(max(coalesce(cs.ended_at, cs.started_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) END
    FROM invoice_line_items li JOIN charging_sessions cs ON cs.id = li.session_id
    WHERE li.invoice_id = i.id
  ),
  CASE WHEN i.kind = 'invoice' AND i.paid_at IS NOT NULL AND i.paid_at = i.issued_at THEN 'paid' ELSE 'issued' END::invoice_status,
  'ivr_000000000001',
  'backfill'
FROM invoices i
CROSS JOIN cfg
LEFT JOIN drivers d ON d.id = i.driver_id
WHERE i.issued_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM invoice_snapshots s WHERE s.invoice_id = i.id);
-- end of invoice templates block C
--> statement-breakpoint
-- v0.1.53 invoice templates, block E: the invoice template permission. Granted
-- once to the users who hold settings.system:write (they edited the invoice
-- layout before), only while no user holds settings.invoiceTemplates:read, so
-- a rerun never grants it back to them. Admin role users get both on every
-- run, as sync-admin-permissions does.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "user_permissions" WHERE "permission" = 'settings.invoiceTemplates:read') THEN
    INSERT INTO "user_permissions" ("user_id", "permission")
    SELECT up."user_id", p."permission"
    FROM "user_permissions" up
    CROSS JOIN (VALUES ('settings.invoiceTemplates:read'), ('settings.invoiceTemplates:write')) AS p("permission")
    WHERE up."permission" = 'settings.system:write'
    ON CONFLICT ("user_id", "permission") DO NOTHING;
  END IF;
END $$;
--> statement-breakpoint
INSERT INTO "user_permissions" ("user_id", "permission")
SELECT u."id", p."permission"
FROM "users" u
JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'admin'
CROSS JOIN (VALUES ('settings.invoiceTemplates:read'), ('settings.invoiceTemplates:write')) AS p("permission")
ON CONFLICT ("user_id", "permission") DO NOTHING;
-- end of invoice templates block E
--> statement-breakpoint
-- v0.1.53 invoice templates, block F: the invoice template audit log.
DO $$ BEGIN
  CREATE TYPE "invoice_template_audit_action" AS ENUM ('created', 'revision_created', 'default_changed', 'archived', 'restored');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoice_template_audit_log" (
  "id" serial PRIMARY KEY NOT NULL,
  "invoice_template_id" text,
  "invoice_template_id_snapshot" text NOT NULL,
  "action" "invoice_template_audit_action" NOT NULL,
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
CREATE INDEX IF NOT EXISTS "idx_invoice_template_audit_entity_id" ON "invoice_template_audit_log" ("invoice_template_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_invoice_template_audit_created_at" ON "invoice_template_audit_log" ("created_at");
-- end of invoice templates block F
--> statement-breakpoint
-- v0.1.53 invoice templates, block G: the payment QR code of invoices without
-- an EPC code (empty: none) and the PDF on driver invoice emails (off).
INSERT INTO settings (key, value) VALUES
  ('invoice.paymentQrFallback', '""'::jsonb),
  ('invoice.attachPdfToDriverEmail', 'false'::jsonb)
ON CONFLICT (key) DO NOTHING;
-- end of invoice templates block G
--> statement-breakpoint
-- v0.1.53 invoice templates, block H: the template of a fleet's and a driver's
-- invoices (null: the default template).
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "invoice_template_id" text;
--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "invoice_template_id" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fleets" ADD CONSTRAINT "fleets_invoice_template_id_invoice_templates_id_fk"
    FOREIGN KEY ("invoice_template_id") REFERENCES "invoice_templates"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "drivers" ADD CONSTRAINT "drivers_invoice_template_id_invoice_templates_id_fk"
    FOREIGN KEY ("invoice_template_id") REFERENCES "invoice_templates"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_fleets_invoice_template_id" ON "fleets" ("invoice_template_id") WHERE invoice_template_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_drivers_invoice_template_id" ON "drivers" ("invoice_template_id") WHERE invoice_template_id IS NOT NULL;
-- end of invoice templates block H
--> statement-breakpoint
-- v0.1.53 invoice templates, block I: line discounts of fleet and member
-- invoices. The fleet holds the rule; each line freezes it with its list net
-- and tax, and the amounts of an issued line never change.
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "invoice_discount_kind" varchar(8);
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "invoice_discount_percent" numeric(5, 2);
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "invoice_discount_fixed_cents" integer;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "invoice_discount_label" varchar(100);
--> statement-breakpoint
ALTER TABLE "fleets" DROP CONSTRAINT IF EXISTS "fleets_invoice_discount_check";
--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_invoice_discount_check" CHECK (
  ("invoice_discount_kind" IS NULL AND "invoice_discount_percent" IS NULL AND "invoice_discount_fixed_cents" IS NULL AND "invoice_discount_label" IS NULL)
  OR ("invoice_discount_kind" = 'percent' AND "invoice_discount_percent" BETWEEN 0.01 AND 100 AND "invoice_discount_fixed_cents" IS NULL AND "invoice_discount_label" IS NOT NULL)
  OR ("invoice_discount_kind" = 'fixed' AND "invoice_discount_fixed_cents" > 0 AND "invoice_discount_percent" IS NULL AND "invoice_discount_label" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD COLUMN IF NOT EXISTS "list_net_cents" integer;
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD COLUMN IF NOT EXISTS "list_tax_cents" integer;
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD COLUMN IF NOT EXISTS "discount_cents" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD COLUMN IF NOT EXISTS "discount_kind" varchar(8);
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD COLUMN IF NOT EXISTS "discount_percent" numeric(5, 2);
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD COLUMN IF NOT EXISTS "discount_fixed_cents" integer;
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD COLUMN IF NOT EXISTS "discount_label" varchar(100);
--> statement-breakpoint
ALTER TABLE "invoice_line_items" DROP CONSTRAINT IF EXISTS "invoice_line_items_discount_check";
--> statement-breakpoint
ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_discount_check" CHECK (
  ("discount_kind" IS NULL AND "discount_cents" = 0 AND "list_net_cents" IS NULL AND "list_tax_cents" IS NULL AND "discount_percent" IS NULL AND "discount_fixed_cents" IS NULL AND "discount_label" IS NULL)
  OR (
    (("discount_kind" = 'percent' AND "discount_percent" IS NOT NULL AND "discount_fixed_cents" IS NULL)
      OR ("discount_kind" = 'fixed' AND "discount_fixed_cents" IS NOT NULL AND "discount_percent" IS NULL))
    AND "list_net_cents" IS NOT NULL AND "list_tax_cents" IS NOT NULL AND "discount_label" IS NOT NULL
    AND "total_cents" = "list_net_cents" - "discount_cents"
    AND (("discount_cents" BETWEEN 0 AND greatest("list_net_cents", 0)) OR ("discount_cents" BETWEEN least("list_net_cents", 0) AND 0))
  )
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.evtivity_invoice_line_item_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (NEW.quantity, NEW.unit_price_cents, NEW.total_cents, NEW.tax_cents, NEW.tax_rate,
      NEW.list_net_cents, NEW.list_tax_cents, NEW.discount_cents, NEW.discount_kind,
      NEW.discount_percent, NEW.discount_fixed_cents, NEW.discount_label)
     IS DISTINCT FROM
     (OLD.quantity, OLD.unit_price_cents, OLD.total_cents, OLD.tax_cents, OLD.tax_rate,
      OLD.list_net_cents, OLD.list_tax_cents, OLD.discount_cents, OLD.discount_kind,
      OLD.discount_percent, OLD.discount_fixed_cents, OLD.discount_label) THEN
    RAISE EXCEPTION 'invoice line amounts are frozen' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_line_items_frozen ON invoice_line_items;
--> statement-breakpoint
CREATE TRIGGER invoice_line_items_frozen BEFORE UPDATE ON invoice_line_items
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_line_item_frozen();
-- end of invoice templates block I
--> statement-breakpoint
-- v0.1.53 invoice templates, block J (review fixes): a stored discount label
-- holds 1 to 100 characters after trimming, as the rule parser requires.
ALTER TABLE "fleets" DROP CONSTRAINT IF EXISTS "fleets_invoice_discount_check";
--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_invoice_discount_check" CHECK (
  ("invoice_discount_kind" IS NULL AND "invoice_discount_percent" IS NULL AND "invoice_discount_fixed_cents" IS NULL AND "invoice_discount_label" IS NULL)
  OR ("invoice_discount_kind" = 'percent' AND "invoice_discount_percent" BETWEEN 0.01 AND 100 AND "invoice_discount_fixed_cents" IS NULL AND "invoice_discount_label" IS NOT NULL AND length(btrim("invoice_discount_label")) BETWEEN 1 AND 100)
  OR ("invoice_discount_kind" = 'fixed' AND "invoice_discount_fixed_cents" > 0 AND "invoice_discount_percent" IS NULL AND "invoice_discount_label" IS NOT NULL AND length(btrim("invoice_discount_label")) BETWEEN 1 AND 100)
);
--> statement-breakpoint
-- The integration test cleanup lifts the invoice and legal evidence triggers by
-- setting evtivity.invoice_test_cleanup for its own transaction. Any session can
-- set a custom setting, so it counts only in the integration test database.
CREATE OR REPLACE FUNCTION public.evtivity_test_cleanup_allowed() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE
    WHEN coalesce(current_setting('evtivity.invoice_test_cleanup', true), '') = 'on'
      AND current_database() = 'evtivity_test'
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'evtivity_test_cleanup')
    THEN pg_catalog.pg_has_role(current_user, 'evtivity_test_cleanup', 'MEMBER')
    ELSE false
  END
$$;
--> statement-breakpoint
-- Whether an invoice's document is final: it exists, is not a draft, and was
-- not inserted by the current transaction (the issue inserts the invoice, its
-- lines and its snapshot together). The integration test cleanup lifts it
-- (evtivity_test_cleanup_allowed); product code never does.
CREATE OR REPLACE FUNCTION public.evtivity_invoice_is_final(p_invoice_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.evtivity_test_cleanup_allowed() THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.invoices i
    WHERE i.id = p_invoice_id
      AND i.status <> 'draft'
      AND i.xmin::text <> (pg_current_xact_id()::xid)::text
  );
END $$;
--> statement-breakpoint
-- Lines of a final invoice: no insert, no delete, and no change of what the
-- document prints (amounts, discount, description, metadata, invoice). A
-- delete that cascades from the invoice row passes: the invoice is gone.
CREATE OR REPLACE FUNCTION public.evtivity_invoice_line_item_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF public.evtivity_invoice_is_final(NEW.invoice_id) THEN
      RAISE EXCEPTION 'lines of an issued invoice cannot be added' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF public.evtivity_invoice_is_final(OLD.invoice_id) THEN
      RAISE EXCEPTION 'lines of an issued invoice cannot be deleted' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.quantity, NEW.unit_price_cents, NEW.total_cents, NEW.tax_cents, NEW.tax_rate,
      NEW.list_net_cents, NEW.list_tax_cents, NEW.discount_cents, NEW.discount_kind,
      NEW.discount_percent, NEW.discount_fixed_cents, NEW.discount_label)
     IS DISTINCT FROM
     (OLD.quantity, OLD.unit_price_cents, OLD.total_cents, OLD.tax_cents, OLD.tax_rate,
      OLD.list_net_cents, OLD.list_tax_cents, OLD.discount_cents, OLD.discount_kind,
      OLD.discount_percent, OLD.discount_fixed_cents, OLD.discount_label) THEN
    RAISE EXCEPTION 'invoice line amounts are frozen' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.description, NEW.metadata, NEW.invoice_id)
       IS DISTINCT FROM (OLD.description, OLD.metadata, OLD.invoice_id)
     AND public.evtivity_invoice_is_final(OLD.invoice_id) THEN
    RAISE EXCEPTION 'lines of an issued invoice are frozen' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_line_items_frozen ON invoice_line_items;
--> statement-breakpoint
CREATE TRIGGER invoice_line_items_frozen BEFORE INSERT OR UPDATE OR DELETE ON invoice_line_items
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_line_item_frozen();
--> statement-breakpoint
-- A snapshot is deleted only with its invoice (the cascade) or for a draft.
CREATE OR REPLACE FUNCTION public.evtivity_invoice_snapshot_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evtivity_invoice_is_final(OLD.invoice_id) THEN
      RAISE EXCEPTION 'invoice snapshots are immutable' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.rendered_pdf_key IS NULL
     AND (to_jsonb(NEW) - 'rendered_pdf_bucket' - 'rendered_pdf_key' - 'rendered_pdf_sha256')
       = (to_jsonb(OLD) - 'rendered_pdf_bucket' - 'rendered_pdf_key' - 'rendered_pdf_sha256') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'invoice snapshots are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_snapshots_immutable ON invoice_snapshots;
--> statement-breakpoint
CREATE TRIGGER invoice_snapshots_immutable BEFORE UPDATE OR DELETE ON invoice_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_snapshot_immutable();
--> statement-breakpoint
-- The header of a final invoice: its number, kind, currency, issue date and
-- totals never change; status, payment and send markers still move.
CREATE OR REPLACE FUNCTION public.evtivity_invoice_header_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (NEW.invoice_number, NEW.kind, NEW.currency, NEW.issued_at,
      NEW.subtotal_cents, NEW.tax_cents, NEW.total_cents)
     IS DISTINCT FROM
     (OLD.invoice_number, OLD.kind, OLD.currency, OLD.issued_at,
      OLD.subtotal_cents, OLD.tax_cents, OLD.total_cents)
     AND OLD.status <> 'draft'
     AND OLD.xmin::text <> (pg_current_xact_id()::xid)::text
     AND NOT public.evtivity_test_cleanup_allowed() THEN
    RAISE EXCEPTION 'the number and amounts of an issued invoice are frozen' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoices_header_frozen ON invoices;
--> statement-breakpoint
CREATE TRIGGER invoices_header_frozen BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_header_frozen();
--> statement-breakpoint
-- Assets stay immutable; a letterhead nothing references may be deleted (the
-- invoice-letterhead-prune cron removes uploads no template revision kept).
CREATE OR REPLACE FUNCTION public.evtivity_invoice_asset_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND OLD.kind = 'letterhead'
     AND NOT EXISTS (SELECT 1 FROM public.invoice_template_revisions r WHERE r.letterhead_sha256 = OLD.sha256)
     AND NOT EXISTS (SELECT 1 FROM public.invoice_snapshots s WHERE s.logo_sha256 = OLD.sha256) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'invoice assets are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
INSERT INTO "cronjobs" ("name", "schedule", "status", "next_run_at")
SELECT 'invoice-letterhead-prune', '41 3 * * *', 'pending', now() + interval '1 hour'
WHERE NOT EXISTS (SELECT 1 FROM "cronjobs" WHERE "name" = 'invoice-letterhead-prune');
-- end of invoice templates block J
--> statement-breakpoint
-- v0.1.53 settings key naming block (Task 9, owner decision 2026-12-03): every key is
-- domain.preference; qr_code_icon becomes company.qrCodeIcon. The value moves, a value
-- already stored under the new key stays, and the audit history follows the new name.
INSERT INTO "settings" ("key", "value", "updated_at")
SELECT 'company.qrCodeIcon', "value", "updated_at" FROM "settings" WHERE "key" = 'qr_code_icon'
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
UPDATE "setting_audit_log"
SET "setting_key" = CASE WHEN "setting_key" = 'qr_code_icon' THEN 'company.qrCodeIcon' ELSE "setting_key" END,
  "setting_key_snapshot" = CASE WHEN "setting_key_snapshot" = 'qr_code_icon' THEN 'company.qrCodeIcon' ELSE "setting_key_snapshot" END
WHERE "setting_key" = 'qr_code_icon' OR "setting_key_snapshot" = 'qr_code_icon';
--> statement-breakpoint
DELETE FROM "settings"
WHERE "key" = 'qr_code_icon'
  AND EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'company.qrCodeIcon');
-- end of settings key naming block
--> statement-breakpoint
-- v0.1.53 unused settings block (owner decision 2026-12-04): nothing reads these five keys.
DELETE FROM "settings" WHERE "key" IN (
  'system.name',
  'notifications.emailEnabled',
  'ocpp.commandRetryMaxAttempts',
  'ocpp.commandRetryBaseDelayMs',
  'ocpp.commandRetryMaxDelayMs'
);
-- end of unused settings block
--> statement-breakpoint
-- v0.1.53 maintenance message block (2026-12-03): migration 0059 stored a default with
-- {{endTime}}, which the server renders as a raw ISO time. Only the untouched default moves
-- to the package default, so an operator's own message stays.
UPDATE "settings"
SET "value" = '"This site is temporarily unavailable for maintenance. {{reason}}"'::jsonb,
    "updated_at" = now()
WHERE "key" = 'maintenance.defaultMessageTemplate'
  AND "value" = '"This site is temporarily unavailable for maintenance until {{endTime}}. {{reason}}"'::jsonb;
-- end of maintenance message block
--> statement-breakpoint
-- v0.1.53 invoice number series, block K (plan 2026-12-04-invoice-template-flexibility, Stage 2):
-- a template numbers its invoices and credit notes from a series (normalized pattern, reset,
-- start number), one counter per series and period. The two default series take today's
-- counter rows, so an install keeps its numbers and sequence, and pods of an earlier build,
-- which update those rows by name, keep numbering under the same row lock.
CREATE TABLE IF NOT EXISTS "invoice_number_series" (
  "id" text PRIMARY KEY NOT NULL,
  "pattern" varchar(100) NOT NULL,
  "reset" varchar(16) NOT NULL,
  "start_at" bigint NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_number_series_reset_check" CHECK ("reset" IN ('never', 'yearly', 'monthly')),
  CONSTRAINT "invoice_number_series_start_at_check" CHECK ("start_at" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoice_number_series_key"
  ON "invoice_number_series" ("pattern", "reset", "start_at");
--> statement-breakpoint
INSERT INTO "invoice_number_series" ("id", "pattern", "reset", "start_at")
VALUES ('ins_000000000001', 'INV-{YYYY}{MM}-{SEQ:4}', 'never', 1),
       ('ins_000000000002', 'CN-{YYYY}{MM}-{SEQ:4}', 'never', 1)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "invoice_number_counters" ADD COLUMN IF NOT EXISTS "series_id" text;
--> statement-breakpoint
ALTER TABLE "invoice_number_counters" ADD COLUMN IF NOT EXISTS "period" varchar(7);
--> statement-breakpoint
UPDATE "invoice_number_counters"
SET "series_id" = CASE "name" WHEN 'invoice' THEN 'ins_000000000001' ELSE 'ins_000000000002' END,
    "period" = ''
WHERE "name" IN ('invoice', 'credit_note') AND "series_id" IS NULL;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "invoice_number_counters" ADD CONSTRAINT "invoice_number_counters_series_id_invoice_number_series_id_fk"
    FOREIGN KEY ("series_id") REFERENCES "invoice_number_series"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "invoice_number_counters" ALTER COLUMN "series_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice_number_counters" ALTER COLUMN "period" SET NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoice_number_counters_series_period"
  ON "invoice_number_counters" ("series_id", "period");
-- end of invoice number series block K
--> statement-breakpoint
-- v0.1.53 e-invoicing, block L (plan 2026-12-04-invoice-template-flexibility, Stage 5a):
-- reverse charge and the e-invoice buyer reference on the fleet billing profile, both
-- frozen on the snapshot, the stored e-invoice files and their daily retry.
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "reverse_charge" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "einvoice_buyer_reference" varchar(100);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fleets" ADD CONSTRAINT "fleets_reverse_charge_vat_id_check"
    CHECK (NOT "reverse_charge" OR length(btrim(coalesce("billing_tax_id", ''))) > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "invoice_snapshots" ADD COLUMN IF NOT EXISTS "reverse_charge" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "invoice_snapshots" ADD COLUMN IF NOT EXISTS "einvoice" jsonb;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoice_einvoices" (
  "invoice_id" text NOT NULL,
  "format" varchar(16) NOT NULL,
  "file_name" varchar(120) NOT NULL,
  "content_type" varchar(64) NOT NULL,
  "byte_size" integer NOT NULL,
  "sha256" varchar(64) NOT NULL,
  "bytes" bytea NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "invoice_einvoices_format_check" CHECK ("format" IN ('zugferd', 'xrechnung_cii', 'xrechnung_ubl'))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "invoice_einvoices" ADD CONSTRAINT "invoice_einvoices_invoice_id_invoices_id_fk"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoice_einvoices_invoice_format"
  ON "invoice_einvoices" ("invoice_id", "format");
--> statement-breakpoint
ALTER TABLE "invoice_einvoices" DROP CONSTRAINT IF EXISTS "invoice_einvoices_format_check";
--> statement-breakpoint
ALTER TABLE "invoice_einvoices" ADD CONSTRAINT "invoice_einvoices_format_check"
  CHECK ("format" IN ('zugferd', 'xrechnung_cii', 'xrechnung_ubl', 'peppol_bis', 'pint_anz', 'pint_sg', 'jp_pint'));
--> statement-breakpoint
-- A stored e-invoice never changes; it is deleted only with its invoice (the cascade) or a draft's.
CREATE OR REPLACE FUNCTION public.evtivity_invoice_einvoice_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT public.evtivity_invoice_is_final(OLD.invoice_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'stored e-invoices are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_einvoices_immutable ON invoice_einvoices;
--> statement-breakpoint
CREATE TRIGGER invoice_einvoices_immutable BEFORE UPDATE OR DELETE ON invoice_einvoices
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_invoice_einvoice_immutable();
--> statement-breakpoint
INSERT INTO "cronjobs" ("name", "schedule", "status", "next_run_at")
SELECT 'einvoice-retry', '23 4 * * *', 'pending', now() + interval '1 hour'
WHERE NOT EXISTS (SELECT 1 FROM "cronjobs" WHERE "name" = 'einvoice-retry');
--> statement-breakpoint
-- The fleet's registered e-invoice endpoint for Peppol BIS and PINT (Stage 5b).
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "einvoice_endpoint_scheme" varchar(4);
--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN IF NOT EXISTS "einvoice_endpoint_id" varchar(100);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fleets" ADD CONSTRAINT "fleets_einvoice_endpoint_check"
    CHECK (("einvoice_endpoint_scheme" IS NULL AND "einvoice_endpoint_id" IS NULL)
      OR ("einvoice_endpoint_scheme" ~ '^[0-9]{4}$' AND length(btrim(coalesce("einvoice_endpoint_id", ''))) > 0));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES
  ('company.einvoiceEndpointScheme', '""'::jsonb),
  ('company.einvoiceEndpointId', '""'::jsonb)
ON CONFLICT ("key") DO NOTHING;
-- end of e-invoicing block L
--> statement-breakpoint
-- Invoice review block M (2026-12-04): refused and incomplete invoice issues
-- for the operator alert (review M4), and the last failure of a decided
-- e-invoice for the daily retry (review L3). Both tables are new and small.
CREATE TABLE IF NOT EXISTS "invoice_issue_alerts" (
  "id" serial PRIMARY KEY NOT NULL,
  "kind" varchar(40) NOT NULL,
  "invoice_number" varchar(100),
  "template_revision_id" text,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice_issue_alerts" DROP CONSTRAINT IF EXISTS "invoice_issue_alerts_kind_check";
--> statement-breakpoint
ALTER TABLE "invoice_issue_alerts" ADD CONSTRAINT "invoice_issue_alerts_kind_check"
  CHECK ("kind" IN ('rules_missing', 'exemption_note_missing', 'number_overlap', 'number_taken', 'numbering_invalid', 'reverse_charge_not_applied'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_invoice_issue_alerts_created_at" ON "invoice_issue_alerts" ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "invoice_einvoice_failures" (
  "invoice_id" text PRIMARY KEY NOT NULL,
  "format" varchar(16) NOT NULL,
  "problems" text[] DEFAULT '{}'::text[] NOT NULL,
  "release" varchar(40) NOT NULL,
  "attempts" integer DEFAULT 1 NOT NULL,
  "last_failed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "invoice_einvoice_failures" ADD CONSTRAINT "invoice_einvoice_failures_invoice_id_invoices_id_fk"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_invoice_einvoice_failures_last_failed_at"
  ON "invoice_einvoice_failures" ("last_failed_at");
-- end of invoice review block M
--> statement-breakpoint
-- Security review AU-M1: the driver email an operator set, so a password reset
-- never goes to an unverified address the driver did not type. Added once with
-- its backfill from the driver audit log (an operator's row naming the email).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'drivers' AND column_name = 'email_set_by_operator'
  ) THEN
    ALTER TABLE "drivers" ADD COLUMN "email_set_by_operator" boolean DEFAULT false NOT NULL;
    UPDATE "drivers" d SET "email_set_by_operator" = true
    WHERE d."email_verified" = false AND d."email" IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "driver_audit_log" a
        WHERE a."driver_id" = d."id" AND a."actor_user_id" IS NOT NULL AND a."after" ? 'email'
      );
  END IF;
END $$;
-- end of security review block N
--> statement-breakpoint
-- Security review PL-L2: row triggers do not fire on TRUNCATE, so each immutable
-- invoice table also refuses a TRUNCATE (also one that a CASCADE reaches).
CREATE OR REPLACE FUNCTION public.evtivity_invoice_no_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.evtivity_test_cleanup_allowed() THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION '% is immutable and cannot be truncated', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_assets_no_truncate ON invoice_assets;
--> statement-breakpoint
CREATE TRIGGER invoice_assets_no_truncate BEFORE TRUNCATE ON invoice_assets
  FOR EACH STATEMENT EXECUTE FUNCTION public.evtivity_invoice_no_truncate();
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_template_revisions_no_truncate ON invoice_template_revisions;
--> statement-breakpoint
CREATE TRIGGER invoice_template_revisions_no_truncate BEFORE TRUNCATE ON invoice_template_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION public.evtivity_invoice_no_truncate();
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_snapshots_no_truncate ON invoice_snapshots;
--> statement-breakpoint
CREATE TRIGGER invoice_snapshots_no_truncate BEFORE TRUNCATE ON invoice_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION public.evtivity_invoice_no_truncate();
--> statement-breakpoint
DROP TRIGGER IF EXISTS invoice_einvoices_no_truncate ON invoice_einvoices;
--> statement-breakpoint
CREATE TRIGGER invoice_einvoices_no_truncate BEFORE TRUNCATE ON invoice_einvoices
  FOR EACH STATEMENT EXECUTE FUNCTION public.evtivity_invoice_no_truncate();
-- end of security review block O
--> statement-breakpoint
-- v0.1.53 legal documents, block P (plan 2026-12-05-driver-legal-acceptance, Stages 1 and 5):
-- legal documents become versioned records: the two system documents (Terms of
-- Service, Privacy Policy) and the documents operators add, each with a stable
-- key; each driver's acceptances are recorded per version. Every table is new and small.
--
-- A database that ran an earlier build of this block holds the documents keyed
-- by their type. Its three tables are set aside under a _pre5 name (their
-- constraints, index and sequence released), the tables are created in their
-- current shape below, and every document, version and answer is copied over
-- with its id, then the old tables are dropped. Rebuilding instead of altering
-- gives the columns the same order as a fresh install.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'legal_documents' AND column_name = 'type'
  ) THEN
    ALTER TABLE "driver_legal_acceptances"
      DROP CONSTRAINT IF EXISTS "driver_legal_acceptances_version_fk",
      DROP CONSTRAINT IF EXISTS "driver_legal_acceptances_driver_id_drivers_id_fk",
      DROP CONSTRAINT IF EXISTS "uq_driver_legal_acceptances_driver_version_kind",
      DROP CONSTRAINT IF EXISTS "uq_driver_legal_acceptances_driver_version",
      DROP CONSTRAINT IF EXISTS "driver_legal_acceptances_pkey";
    DROP INDEX IF EXISTS "idx_driver_legal_acceptances_version";
    ALTER TABLE "legal_document_versions"
      DROP CONSTRAINT IF EXISTS "legal_document_versions_document_type_legal_documents_type_fk",
      DROP CONSTRAINT IF EXISTS "uq_legal_document_versions_number",
      DROP CONSTRAINT IF EXISTS "uq_legal_document_versions_id_type",
      DROP CONSTRAINT IF EXISTS "legal_document_versions_pkey";
    ALTER TABLE "legal_documents" DROP CONSTRAINT IF EXISTS "legal_documents_pkey";
    ALTER SEQUENCE "driver_legal_acceptances_id_seq" RENAME TO "driver_legal_acceptances_pre5_id_seq";
    ALTER TABLE "driver_legal_acceptances" RENAME TO "driver_legal_acceptances_pre5";
    ALTER TABLE "legal_document_versions" RENAME TO "legal_document_versions_pre5";
    ALTER TABLE "legal_documents" RENAME TO "legal_documents_pre5";
    -- The earliest builds of this block had no revision column (review LOW-1).
    ALTER TABLE "legal_documents_pre5" ADD COLUMN IF NOT EXISTS "revision" integer DEFAULT 0 NOT NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "legal_documents" (
  "id" text PRIMARY KEY NOT NULL,
  "key" varchar(48) NOT NULL,
  "names" jsonb NOT NULL,
  "system" boolean DEFAULT false NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "archived_at" timestamp with time zone,
  "requirement" varchar(16) DEFAULT 'none' NOT NULL,
  "draft_text" jsonb,
  "draft_updated_at" timestamp with time zone,
  "draft_updated_by" text,
  "revision" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Raised by every change drivers can see, so a cached reader can tell its copy
-- is stale (review LA-L2).
ALTER TABLE "legal_documents" ADD COLUMN IF NOT EXISTS "revision" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Every document an operator adds starts as Show Only (owner decision OD-12).
ALTER TABLE "legal_documents" ALTER COLUMN "requirement" SET DEFAULT 'none';
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "legal_documents" ADD CONSTRAINT "uq_legal_documents_key" UNIQUE ("key");
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "legal_documents" DROP CONSTRAINT IF EXISTS "legal_documents_key_check";
--> statement-breakpoint
-- The public paths of the system documents are reserved: the content route maps
-- them to the system document, so no other document may take them as its key
-- (security case 690). The system documents keep their own keys.
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_key_check"
  CHECK (char_length("key") BETWEEN 2 AND 48 AND "key" ~ '^[a-z][a-z0-9]*([-_][a-z0-9]+)*$'
    AND "key" NOT IN ('terms-of-service', 'privacy-policy'));
--> statement-breakpoint
ALTER TABLE "legal_documents" DROP CONSTRAINT IF EXISTS "legal_documents_requirement_check";
--> statement-breakpoint
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_requirement_check"
  CHECK ("requirement" IN ('none', 'acknowledge', 'accept'));
--> statement-breakpoint
ALTER TABLE "legal_documents" DROP CONSTRAINT IF EXISTS "legal_documents_system_active_check";
--> statement-breakpoint
-- The two system documents are never archived.
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_system_active_check"
  CHECK (NOT ("system" AND "archived_at" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "legal_documents" DROP CONSTRAINT IF EXISTS "legal_documents_names_check";
--> statement-breakpoint
-- A document always has a name in at least one portal language, any one
-- (owner request 2026-12-05; legalNamesProblems in @evtivity/lib).
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_names_check"
  CHECK (jsonb_typeof("names") = 'object' AND (
    btrim(coalesce("names"->>'en', '')) <> '' OR btrim(coalesce("names"->>'de', '')) <> ''
    OR btrim(coalesce("names"->>'es', '')) <> '' OR btrim(coalesce("names"->>'zh', '')) <> ''
    OR btrim(coalesce("names"->>'zh-TW', '')) <> ''));
--> statement-breakpoint
-- Both system documents start as Show Only (owner decision OD-11): nobody is
-- asked until an operator sets Acknowledge or Accept.
INSERT INTO "legal_documents" ("id", "key", "names", "system", "sort_order", "requirement") VALUES
  ('ldc_000000000001', 'terms_of_service',
   '{"en":"Terms of Service","de":"Nutzungsbedingungen","es":"Términos del servicio","zh":"服务条款","zh-TW":"服務條款"}'::jsonb,
   true, 0, 'none'),
  ('ldc_000000000002', 'privacy_policy',
   '{"en":"Privacy Policy","de":"Datenschutzerklärung","es":"Política de privacidad","zh":"隐私政策","zh-TW":"隱私權政策"}'::jsonb,
   true, 1, 'none')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A document is archived, never deleted, and its id, key and system flag never
-- change, so every record and link that names it stays valid.
CREATE OR REPLACE FUNCTION public.evtivity_legal_document_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.evtivity_test_cleanup_allowed() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legal documents are archived, never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."key" IS DISTINCT FROM OLD."key"
     OR NEW."system" IS DISTINCT FROM OLD."system" THEN
    RAISE EXCEPTION 'the id, key and system flag of a legal document never change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS legal_documents_guard ON legal_documents;
--> statement-breakpoint
CREATE TRIGGER legal_documents_guard BEFORE UPDATE OR DELETE ON legal_documents
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_legal_document_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS legal_documents_no_truncate ON legal_documents;
--> statement-breakpoint
CREATE TRIGGER legal_documents_no_truncate BEFORE TRUNCATE ON legal_documents
  FOR EACH STATEMENT EXECUTE FUNCTION public.evtivity_invoice_no_truncate();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "legal_document_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "document_id" text NOT NULL,
  "number" integer NOT NULL,
  "texts" jsonb NOT NULL,
  "requires_renewal" boolean NOT NULL,
  "change_note" text,
  "published_by_user_id" text,
  "published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "legal_document_versions" ADD CONSTRAINT "uq_legal_document_versions_number"
    UNIQUE ("document_id", "number");
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "legal_document_versions" ADD CONSTRAINT "uq_legal_document_versions_id_document"
    UNIQUE ("id", "document_id");
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "legal_document_versions" ADD CONSTRAINT "legal_document_versions_document_id_legal_documents_id_fk"
    FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
ALTER TABLE "legal_document_versions" DROP CONSTRAINT IF EXISTS "legal_document_versions_number_check";
--> statement-breakpoint
ALTER TABLE "legal_document_versions" ADD CONSTRAINT "legal_document_versions_number_check"
  CHECK ("number" >= 1);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "driver_legal_acceptances" (
  "id" serial PRIMARY KEY NOT NULL,
  "driver_id" text NOT NULL,
  "document_id" text NOT NULL,
  "version_id" text NOT NULL,
  "kind" varchar(16) NOT NULL,
  "channel" varchar(16) NOT NULL,
  "ip_address" varchar(64),
  "user_agent" varchar(255),
  "accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
  "answers_round" integer DEFAULT 0 NOT NULL,
  CONSTRAINT "uq_driver_legal_acceptances_driver_version_kind_round" UNIQUE ("driver_id", "version_id", "kind", "answers_round")
);
--> statement-breakpoint
-- Which round of a driver's legal answers counts. A password reset that takes
-- back an unverified address starts a new round: the answers given before it
-- (by whoever registered with the address) stay as evidence but no longer
-- count, and the owner answers again.
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "legal_answers_round" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "driver_legal_acceptances" ADD COLUMN IF NOT EXISTS "answers_round" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- One answer per driver, version, kind and round: a driver who acknowledged a
-- version agrees to it again with a second row once its requirement becomes
-- Accept (OD-10), and a new round answers a version again.
ALTER TABLE "driver_legal_acceptances" DROP CONSTRAINT IF EXISTS "uq_driver_legal_acceptances_driver_version";
--> statement-breakpoint
ALTER TABLE "driver_legal_acceptances" DROP CONSTRAINT IF EXISTS "uq_driver_legal_acceptances_driver_version_kind";
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "driver_legal_acceptances" ADD CONSTRAINT "uq_driver_legal_acceptances_driver_version_kind_round"
    UNIQUE ("driver_id", "version_id", "kind", "answers_round");
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "driver_legal_acceptances" ADD CONSTRAINT "driver_legal_acceptances_driver_id_drivers_id_fk"
    FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "driver_legal_acceptances" ADD CONSTRAINT "driver_legal_acceptances_version_fk"
    FOREIGN KEY ("version_id", "document_id")
    REFERENCES "legal_document_versions"("id", "document_id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- The rows of a database set aside above: each document's requirement, draft
-- and revision, every version and every answer with its id, time and evidence.
-- The audit rows named the document by its type, which is now its key.
DO $$ BEGIN
  IF to_regclass('public.legal_documents_pre5') IS NOT NULL THEN
    UPDATE "legal_documents" d SET
      "requirement" = o."requirement",
      "draft_text" = o."draft_text",
      "draft_updated_at" = o."draft_updated_at",
      "draft_updated_by" = o."draft_updated_by",
      "revision" = o."revision",
      "created_at" = o."created_at",
      "updated_at" = o."updated_at"
    FROM "legal_documents_pre5" o WHERE d."key" = o."type";
    INSERT INTO "legal_document_versions"
      ("id", "document_id", "number", "texts", "requires_renewal", "change_note", "published_by_user_id", "published_at")
    SELECT o."id", d."id", o."number", o."texts", o."requires_renewal", o."change_note", o."published_by_user_id", o."published_at"
    FROM "legal_document_versions_pre5" o JOIN "legal_documents" d ON d."key" = o."document_type";
    INSERT INTO "driver_legal_acceptances"
      ("id", "driver_id", "document_id", "version_id", "kind", "channel", "ip_address", "user_agent", "accepted_at")
    SELECT o."id", o."driver_id", d."id", o."version_id", o."kind", o."channel", o."ip_address", o."user_agent", o."accepted_at"
    FROM "driver_legal_acceptances_pre5" o JOIN "legal_documents" d ON d."key" = o."document_type";
    PERFORM setval(
      pg_get_serial_sequence('public.driver_legal_acceptances', 'id'),
      greatest((SELECT max("id") FROM "driver_legal_acceptances"), 1),
      (SELECT max("id") FROM "driver_legal_acceptances") IS NOT NULL
    );
    UPDATE "legal_document_audit_log" a SET "legal_document_id" = d."id"
      FROM "legal_documents" d WHERE a."legal_document_id" = d."key";
    DROP TABLE "driver_legal_acceptances_pre5";
    DROP TABLE "legal_document_versions_pre5";
    DROP TABLE "legal_documents_pre5";
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_driver_legal_acceptances_version" ON "driver_legal_acceptances" ("version_id");
--> statement-breakpoint
ALTER TABLE "driver_legal_acceptances" DROP CONSTRAINT IF EXISTS "driver_legal_acceptances_kind_check";
--> statement-breakpoint
ALTER TABLE "driver_legal_acceptances" ADD CONSTRAINT "driver_legal_acceptances_kind_check"
  CHECK ("kind" IN ('accepted', 'acknowledged'));
--> statement-breakpoint
ALTER TABLE "driver_legal_acceptances" DROP CONSTRAINT IF EXISTS "driver_legal_acceptances_channel_check";
--> statement-breakpoint
ALTER TABLE "driver_legal_acceptances" ADD CONSTRAINT "driver_legal_acceptances_channel_check"
  CHECK ("channel" IN ('registration', 'portal', 'app'));
--> statement-breakpoint
-- A published version never changes; a fix is a new version.
CREATE OR REPLACE FUNCTION public.evtivity_legal_version_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.evtivity_test_cleanup_allowed() THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'published legal document versions are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS legal_document_versions_immutable ON legal_document_versions;
--> statement-breakpoint
CREATE TRIGGER legal_document_versions_immutable BEFORE UPDATE OR DELETE ON legal_document_versions
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_legal_version_immutable();
--> statement-breakpoint
DROP TRIGGER IF EXISTS legal_document_versions_no_truncate ON legal_document_versions;
--> statement-breakpoint
CREATE TRIGGER legal_document_versions_no_truncate BEFORE TRUNCATE ON legal_document_versions
  FOR EACH STATEMENT EXECUTE FUNCTION public.evtivity_invoice_no_truncate();
--> statement-breakpoint
-- An acceptance is evidence: never changed or deleted. The driver erasure only
-- clears the IP address and the user agent and keeps everything else.
CREATE OR REPLACE FUNCTION public.evtivity_legal_acceptance_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF public.evtivity_test_cleanup_allowed() THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW."ip_address" IS NULL AND NEW."user_agent" IS NULL
     AND ROW(NEW."id", NEW."driver_id", NEW."document_id", NEW."version_id", NEW."kind", NEW."channel", NEW."accepted_at")
       IS NOT DISTINCT FROM
         ROW(OLD."id", OLD."driver_id", OLD."document_id", OLD."version_id", OLD."kind", OLD."channel", OLD."accepted_at") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'driver legal acceptances are immutable' USING ERRCODE = 'P0001';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS driver_legal_acceptances_immutable ON driver_legal_acceptances;
--> statement-breakpoint
CREATE TRIGGER driver_legal_acceptances_immutable BEFORE UPDATE OR DELETE ON driver_legal_acceptances
  FOR EACH ROW EXECUTE FUNCTION public.evtivity_legal_acceptance_immutable();
--> statement-breakpoint
DROP TRIGGER IF EXISTS driver_legal_acceptances_no_truncate ON driver_legal_acceptances;
--> statement-breakpoint
CREATE TRIGGER driver_legal_acceptances_no_truncate BEFORE TRUNCATE ON driver_legal_acceptances
  FOR EACH STATEMENT EXECUTE FUNCTION public.evtivity_invoice_no_truncate();
--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "legal_document_audit_action" AS ENUM ('version_published', 'requirement_changed', 'draft_saved', 'draft_discarded', 'document_created', 'document_renamed', 'document_reordered', 'document_archived', 'document_unarchived');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- Operators create, rename, reorder, archive and bring back documents (Stage 5).
ALTER TYPE "legal_document_audit_action" ADD VALUE IF NOT EXISTS 'document_created';
--> statement-breakpoint
ALTER TYPE "legal_document_audit_action" ADD VALUE IF NOT EXISTS 'document_renamed';
--> statement-breakpoint
ALTER TYPE "legal_document_audit_action" ADD VALUE IF NOT EXISTS 'document_reordered';
--> statement-breakpoint
ALTER TYPE "legal_document_audit_action" ADD VALUE IF NOT EXISTS 'document_archived';
--> statement-breakpoint
ALTER TYPE "legal_document_audit_action" ADD VALUE IF NOT EXISTS 'document_unarchived';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "legal_document_audit_log" (
  "id" serial PRIMARY KEY NOT NULL,
  "legal_document_id" text,
  "legal_document_id_snapshot" text NOT NULL,
  "action" "legal_document_audit_action" NOT NULL,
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
CREATE INDEX IF NOT EXISTS "idx_legal_document_audit_entity_id" ON "legal_document_audit_log" ("legal_document_id");
--> statement-breakpoint
-- A database that ran an earlier build of this block holds the old defaults
-- (Terms accept, Privacy Policy acknowledge): move a document still at its old
-- default to Show Only unless someone set its requirement (an audit row).
UPDATE "legal_documents" d SET "requirement" = 'none', "revision" = d."revision" + 1
WHERE ((d."key" = 'terms_of_service' AND d."requirement" = 'accept')
    OR (d."key" = 'privacy_policy' AND d."requirement" = 'acknowledge'))
  AND NOT EXISTS (
    SELECT 1 FROM "legal_document_audit_log" a
    WHERE a."legal_document_id_snapshot" = d."key" AND a."action" = 'requirement_changed'
  );
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_legal_document_audit_created_at" ON "legal_document_audit_log" ("created_at");
--> statement-breakpoint
-- The stored content settings of each document become its version 1, published
-- by the system without renewal; no acceptance is written (drivers answer v1 at
-- their next sign-in once an operator sets a requirement). A document with a version already is left alone, and the
-- old keys are removed, so a rerun moves nothing. An install that never saved a
-- text gets no version and keeps showing the built-in template until the
-- operator publishes one.
INSERT INTO "legal_document_versions" ("id", "document_id", "number", "texts", "requires_renewal")
SELECT d."id", d."document_id", 1, t."texts", false
FROM (VALUES
  ('ldv_000000000001', 'ldc_000000000001', 'content.termsOfService.'),
  ('ldv_000000000002', 'ldc_000000000002', 'content.privacyPolicy.')
) AS d("id", "document_id", "prefix")
CROSS JOIN LATERAL (
  SELECT jsonb_object_agg(substr(s."key", length(d."prefix") + 1), s."value") AS "texts"
  FROM "settings" s
  WHERE s."key" IN (d."prefix" || 'en', d."prefix" || 'de', d."prefix" || 'es', d."prefix" || 'zh', d."prefix" || 'zh-TW')
    AND jsonb_typeof(s."value") = 'string'
    AND btrim(s."value" #>> '{}') <> ''
) t
WHERE t."texts" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "legal_document_versions" v WHERE v."document_id" = d."document_id")
ON CONFLICT DO NOTHING;
--> statement-breakpoint
DELETE FROM "settings" WHERE "key" LIKE 'content.termsOfService.%' OR "key" LIKE 'content.privacyPolicy.%';
--> statement-breakpoint
-- The legal documents permission: granted once to the users who edited the
-- content settings before (settings.system:write: read and write), to those who
-- could read them (settings.system:read: read) and to the operator and viewer
-- role users (read, their role default), only while no user holds
-- legalDocuments:read, so a rerun never grants it back. Admin role users get
-- both on every run, as sync-admin-permissions does.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "user_permissions" WHERE "permission" = 'legalDocuments:read') THEN
    INSERT INTO "user_permissions" ("user_id", "permission")
    SELECT up."user_id", p."permission"
    FROM "user_permissions" up
    CROSS JOIN (VALUES ('legalDocuments:read'), ('legalDocuments:write')) AS p("permission")
    WHERE up."permission" = 'settings.system:write'
    ON CONFLICT ("user_id", "permission") DO NOTHING;
    INSERT INTO "user_permissions" ("user_id", "permission")
    SELECT up."user_id", 'legalDocuments:read'
    FROM "user_permissions" up
    WHERE up."permission" = 'settings.system:read'
    ON CONFLICT ("user_id", "permission") DO NOTHING;
    INSERT INTO "user_permissions" ("user_id", "permission")
    SELECT u."id", 'legalDocuments:read'
    FROM "users" u
    JOIN "roles" r ON r."id" = u."role_id" AND r."name" IN ('operator', 'viewer')
    ON CONFLICT ("user_id", "permission") DO NOTHING;
  END IF;
END $$;
--> statement-breakpoint
INSERT INTO "user_permissions" ("user_id", "permission")
SELECT u."id", p."permission"
FROM "users" u
JOIN "roles" r ON r."id" = u."role_id" AND r."name" = 'admin'
CROSS JOIN (VALUES ('legalDocuments:read'), ('legalDocuments:write')) AS p("permission")
ON CONFLICT ("user_id", "permission") DO NOTHING;
--> statement-breakpoint
-- A driver's answer to a legal document version is audited on the driver.
ALTER TYPE "driver_audit_action" ADD VALUE IF NOT EXISTS 'legal_accepted';
--> statement-breakpoint
-- A driver's download of the own data is audited on the driver.
ALTER TYPE "driver_audit_action" ADD VALUE IF NOT EXISTS 'data_exported';
--> statement-breakpoint
-- The legal document versions a guest accepted at checkout, written once with
-- the guest session (Stage 2). Null for a guest session started before this.
ALTER TABLE "guest_sessions" ADD COLUMN IF NOT EXISTS "legal_acceptances" jsonb;
-- end of legal documents block P
--> statement-breakpoint
-- Security review PL-L1: the text masking functions of v0.1.48 resolve names
-- with pg_temp last too, like every evtivity_* function this file defines.
ALTER FUNCTION public.evtivity_mask_url_passwords(text) SET search_path = pg_catalog, public, pg_temp;
--> statement-breakpoint
ALTER FUNCTION public.evtivity_mask_url_passwords_jsonb(jsonb) SET search_path = pg_catalog, public, pg_temp;
--> statement-breakpoint
-- v0.1.53 e-invoicing, block Q (owner decisions 2026-12-05, ED-1 to ED-5): one
-- default e-invoice format for every invoice (empty: none). The fleet format
-- choice and the driver opt-in that earlier builds of this release added go;
-- issued invoices keep the decision frozen on their snapshot.
ALTER TABLE "fleets" DROP CONSTRAINT IF EXISTS "fleets_einvoice_format_check";
--> statement-breakpoint
ALTER TABLE "fleets" DROP COLUMN IF EXISTS "einvoice_format";
--> statement-breakpoint
ALTER TABLE "drivers" DROP COLUMN IF EXISTS "einvoice_opt_in";
--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES ('invoice.einvoiceDefaultFormat', '""'::jsonb)
ON CONFLICT ("key") DO NOTHING;
-- end of e-invoicing block Q
--> statement-breakpoint
-- Security review AZ-L1: a station and local auth list audit row keeps the site
-- the station stood at when the row was written, so a moved station's earlier
-- history stays with its old site. Null on every row written before.
ALTER TABLE "station_audit_log" ADD COLUMN IF NOT EXISTS "audit_site_id" text;
--> statement-breakpoint
ALTER TABLE "local_auth_list_audit_log" ADD COLUMN IF NOT EXISTS "audit_site_id" text;
-- end of station audit site block
--> statement-breakpoint
-- Sessions at once per RFID card (GitHub discussion 77): how many charging
-- sessions one card may run at the same time when the card has no value of
-- its own. 1 keeps one session per card, the behavior before this setting.
INSERT INTO settings ("key", "value") VALUES ('rfid.sessionsAtOncePerCard', '1'::jsonb)
ON CONFLICT ("key") DO NOTHING;
-- end of sessions at once block

--> statement-breakpoint
-- The station screens of a fleet RFID card refused at a station outside its
-- chosen sites (card_charge_scope) and of a session a usage limit stopped
-- (usage_limit), in the five display languages. Only seed.ts wrote them before,
-- so installs that run only the migrations had no row. ON CONFLICT DO NOTHING
-- keeps operator edits.
INSERT INTO "station_message_templates" ("state", "language", "body") VALUES
  ('card_charge_scope', 'en', E'Card not allowed\nat this station.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}'),
  ('card_charge_scope', 'de', E'Karte an dieser Station\nnicht zugelassen.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}'),
  ('card_charge_scope', 'es', E'Tarjeta no permitida\nen esta estación.\n{{#if supportPhone}}Soporte: {{supportPhone}}{{/if}}'),
  ('card_charge_scope', 'zh', E'此卡不能在此充电站使用。\n{{#if supportPhone}}客服：{{supportPhone}}{{/if}}'),
  ('card_charge_scope', 'zh-TW', E'此卡不能在此充電站使用。\n{{#if supportPhone}}客服：{{supportPhone}}{{/if}}'),
  ('usage_limit', 'en', E'Charging limit reached.\nCharging stopped.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}'),
  ('usage_limit', 'de', E'Ladelimit erreicht.\nLaden beendet.\n{{#if supportPhone}}Support: {{supportPhone}}{{/if}}'),
  ('usage_limit', 'es', E'Límite de carga alcanzado.\nCarga detenida.\n{{#if supportPhone}}Soporte: {{supportPhone}}{{/if}}'),
  ('usage_limit', 'zh', E'已达到充电限额。\n充电已停止。\n{{#if supportPhone}}客服：{{supportPhone}}{{/if}}'),
  ('usage_limit', 'zh-TW', E'已達充電限額。\n充電已停止。\n{{#if supportPhone}}客服：{{supportPhone}}{{/if}}')
ON CONFLICT DO NOTHING;
-- end of fleet card station messages block
--> statement-breakpoint
-- When an UpdateFirmware command went unanswered. The worker's offline command
-- cleanup ends such an update as Rejected (CommandTimeout) once no status
-- report arrived within the grace, so its firmware campaign can complete.
ALTER TABLE "firmware_updates" ADD COLUMN IF NOT EXISTS "command_timed_out_at" timestamp with time zone;
--> statement-breakpoint
-- The worker's sweep of those updates (every 5 minutes) reads only the open
-- unanswered ones, so a partial index keeps it off the full table.
CREATE INDEX IF NOT EXISTS "idx_firmware_updates_command_timed_out_open" ON "firmware_updates" ("command_timed_out_at")
  WHERE "command_timed_out_at" IS NOT NULL AND "status" IS NULL;
-- end of firmware command timeout block

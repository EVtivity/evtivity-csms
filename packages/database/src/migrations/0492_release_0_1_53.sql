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

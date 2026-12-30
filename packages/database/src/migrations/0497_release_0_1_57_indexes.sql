-- evtivity:no-transaction
-- v0.1.57 release indexes and the data pass over the sent notifications. Each statement runs on its
-- own, so none of them holds a lock that the release file 0496 took. Every statement can run again.

-- Access log search block: the list and the search of one tab read one category over a time range.
-- The new index serves what the index on the category alone did.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'idx_access_logs_category_created' AND NOT i.indisvalid
  ) THEN
    DROP INDEX "idx_access_logs_category_created";
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_access_logs_category_created"
  ON "access_logs" ("category", "created_at" DESC);
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "idx_access_logs_category";
--> statement-breakpoint

-- Emails without an email server block: an email of an OCPP event on a system without an email
-- server was recorded as sent on the channel log, which no page shows. It never went out: it is a
-- failed email, as every other notification records it. The table can hold millions of rows, so
-- this runs here and not beside the changes of charging_sessions.
UPDATE "notifications" SET "channel" = 'email', "status" = 'failed', "sent_at" = NULL,
  "metadata" = CASE WHEN jsonb_typeof("metadata") = 'object' THEN "metadata" ELSE '{}'::jsonb END
    || '{"failureReason": "smtp_not_configured"}'::jsonb
WHERE "channel" = 'log' AND "recipient" LIKE '%@%';
--> statement-breakpoint

-- Charging profile history block: a clear was stored as "pushed" and told apart by its note only.
UPDATE "smart_charging_template_audit_log" SET "action" = 'cleared'
WHERE "action" = 'pushed' AND "notes" LIKE 'Cleared from % station(s)';

-- v0.1.55 release migration. Idempotent: every statement can run again.

-- v0.1.55 mobile dynamic QR, block A: the app builds that portal links (iOS
-- Universal Links, Android App Links) may open. The API serves the two
-- association files from them. Empty until the operator lists its builds, so
-- every portal link keeps opening the browser. A stored value stays.
INSERT INTO "settings" ("key", "value") VALUES ('mobile.app.iosAppIds', '[]'::jsonb) ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES ('mobile.app.androidAppLinks', '[]'::jsonb) ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
-- v0.1.55 standard Local Controller members: whether the controller runs the
-- EVtivity extension, from its GetVariables reply. NULL is unknown.
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "extension" varchar(16);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "local_controllers" ADD CONSTRAINT "local_controllers_extension_check" CHECK ("extension" IS NULL OR "extension" IN ('evtivity', 'standard'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- v0.1.55 Local Controller station certificate organization (OCPP A00.FR.404
-- in EVtivity mode): the value the CSMS sets and the value the controller
-- reported. NULL or empty is no check, so every controller keeps admitting
-- its members as before.
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "configured_cso_name" varchar(64);
--> statement-breakpoint
ALTER TABLE "local_controllers" ADD COLUMN IF NOT EXISTS "cso_name" varchar(64);

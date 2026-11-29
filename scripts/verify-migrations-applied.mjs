#!/usr/bin/env node
/**
 * Verify every SQL file in packages/database/src/migrations is recorded in
 * drizzle.__drizzle_migrations on the connected database. Self-heals any
 * silently-skipped migrations (drizzle-kit's `when`-comparison bug on
 * preserved-volume upgrades) by applying the file as run-migrations.mjs does
 * (one transaction, or statement by statement for a no-transaction file,
 * under the same advisory lock) and recording the hash. Exits non-zero only on a true failure so docker-
 * compose's `service_completed_successfully` blocks dependent services
 * from starting against a stale schema.
 *
 * Usage (run from packages/database/, where postgres is in node_modules):
 *   node ../../scripts/verify-migrations-applied.mjs           # verify + self-heal
 *   node ../../scripts/verify-migrations-applied.mjs --dry-run # report drift only
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { applyMigrationFile, lockMigrations, migrationHash } from './lib/migration-files.mjs';
import { readBaselineManifest, reconcileBaseline } from './lib/migration-baseline.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const MIGRATIONS_DIR = join(REPO_ROOT, 'packages/database/src/migrations');

const DRY_RUN = process.argv.includes('--dry-run');

// Load .env if it exists so this script behaves like every other dev command
// (drizzle-kit handles it via its own config; this script previously errored
// out with "DATABASE_URL not set" on shells that hadn't `source`d the file).
const ENV_FILE = join(REPO_ROOT, '.env');
if (existsSync(ENV_FILE)) {
  const text = readFileSync(ENV_FILE, 'utf8');
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m == null) continue;
    const key = m[1];
    let value = m[2].trim();
    if (value.startsWith('#')) continue;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

// Fall back to the dev default that matches drizzle.config.ts so a fresh
// clone with neither shell env nor .env entry still verifies.
const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgres://evtivity:evtivity@localhost:5433/evtivity';

const sqlFiles = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();

// Record self-healed files with their journal `when`, like run-migrations.mjs
// does. Date.now() would push the latest created_at past every later journal
// entry and make drizzle-kit's `when` comparison skip them.
const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'));
const whenByTag = new Map((journal.entries ?? []).map((e) => [e.tag, e.when]));

const expected = sqlFiles.map((f) => {
  const body = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
  const tag = f.replace(/\.sql$/, '');
  return {
    tag,
    body,
    hash: migrationHash(body),
    when: whenByTag.get(tag) ?? Date.now(),
  };
});

// Same application_name as connectionName() in @evtivity/lib (plain node
// cannot import the TypeScript source): evtivity@<root package.json version>.
const rootVersion = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version;
const sql = postgres(DATABASE_URL, {
  infer: true,
  max: 1,
  onnotice: () => {},
  connection: { application_name: `evtivity@${rootVersion}` },
});

try {
  const rows = await sql`SELECT hash FROM drizzle.__drizzle_migrations`;
  const applied = new Set(rows.map((r) => r.hash));
  // Preserve file order so trailing migrations apply in the right sequence
  // (later migrations may depend on earlier ones that drizzle also skipped).
  let missing = expected.filter((e) => !applied.has(e.hash));

  if (missing.length > 0) {
    if (DRY_RUN) {
      console.log(
        `verify-migrations-applied: ${missing.length} migration(s) drifted from drizzle:`,
      );
      for (const m of missing) console.log(`  - ${m.tag} (sha256 ${m.hash.slice(0, 12)}...)`);
      console.log(`\n--dry-run: not applying. Re-run without --dry-run to repair.`);
      process.exit(0);
    }
    // The runner's lock, then a fresh read: another migrator may have applied
    // the files while this one waited.
    await lockMigrations(sql);
    const lockedRows = await sql`SELECT hash FROM drizzle.__drizzle_migrations`;
    const lockedApplied = new Set(lockedRows.map((r) => r.hash));
    // The baseline is never self-healed blindly: the runner's decision applies
    // (run on an empty database, record on one at the upgrade release, refuse
    // an older one).
    await reconcileBaseline(sql, readBaselineManifest(MIGRATIONS_DIR), lockedApplied);
    missing = missing.filter((e) => !lockedApplied.has(e.hash));
    console.warn(
      `verify-migrations-applied: ${missing.length} migration(s) drizzle silently skipped, self-healing...`,
    );
    for (const m of missing) {
      console.warn(`  - applying ${m.tag} (sha256 ${m.hash.slice(0, 12)}...)`);
      // Each file commits on its own (one transaction, or each statement of
      // a no-transaction file), so a mid-batch failure keeps the files
      // applied before it.
      await applyMigrationFile(sql, { contents: m.body, hash: m.hash, when: m.when });
    }
    console.warn(`verify-migrations-applied: self-healed ${missing.length} migration(s)`);
  }

  // Re-check after self-heal so docker-compose blocks if a heal failed.
  const recheckRows = await sql`SELECT hash FROM drizzle.__drizzle_migrations`;
  const recheckApplied = new Set(recheckRows.map((r) => r.hash));
  const stillMissing = expected.filter((e) => !recheckApplied.has(e.hash));
  if (stillMissing.length > 0) {
    console.error(
      `verify-migrations-applied: ${stillMissing.length} migration(s) still NOT applied after self-heal:`,
    );
    for (const m of stillMissing) console.error(`  - ${m.tag} (sha256 ${m.hash.slice(0, 12)}...)`);
    process.exit(1);
  }

  console.log(
    `verify-migrations-applied OK: ${expected.length} files all present in __drizzle_migrations`,
  );
} finally {
  await sql.end();
}

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Creates the Docker Compose secrets on the first start (the secrets-setup
// service of docker-compose.yml), so `docker compose up` works without a .env.
//
// Writes one file per secret into SECRETS_DIR/store (the `secrets` volume),
// mode 0400, directory mode 0700: the value set in the environment (.env or
// the shell, passed in under the variable's name) when there is one, so that
// deleting .env later changes nothing; otherwise 32 random bytes as 64
// hexadecimal characters. Then copies to SECRETS_DIR/grants/<service> only
// the files that service uses (GRANTS); each service mounts only its own
// grants directory.
// A new file is written under a temporary name and published with link(),
// which fails when the name exists, so two runs at once keep one value and
// nobody reads a partial file. A store file that exists is kept, except that
// a set and valid environment value of a REPLACEABLE secret that differs
// from it replaces it (temporary file plus rename):
// .env is the value of record while it is set, so removing a rotated value
// from .env later never brings back the earlier, possibly leaked one. The
// settings key is never replaced: the stored credentials are encrypted with
// it, and load.sh refuses a different one. The MinIO client gets a file
// derived from the store (DERIVED).
//
// The database password (postgres_password) is a second exception: Postgres
// takes it only when it creates the database, and what this volume shows of
// the database can be wrong (an own data folder, a restored backup). So the
// stored password is the best guess, and every other value it could be is kept
// beside it (postgres_password_others) until the database accepted one:
// database-url.mjs tries them. Without data in the volume it works as the
// others; with data and no stored password the fixed password of earlier
// versions is stored (LEGACY_DATABASE_PASSWORD). `setup.mjs database-password`
// is the part of scripts/compose-secrets-env.sh that writes the store.
//
// Refuses to start the stack (exit 1) when:
// - a store file is empty or holds anything but printable ASCII without
//   spaces (corrupted): it is never replaced;
// - the settings key file is missing, no SETTINGS_ENCRYPTION_KEY is set and
//   the Postgres volume (PGDATA_DIR) is not empty: a database written with
//   another key may be there, and a new key would make its stored
//   credentials unreadable.
//
// Prints secret names only, never a value.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SECRET_FILES = [
  'jwt_secret',
  'settings_encryption_key',
  'redis_admin_password',
  'redis_api_password',
  'redis_ocpp_password',
  'redis_ocpi_password',
  'redis_worker_password',
  'redis_css_password',
  'minio_root_password',
  'postgres_password',
];

// The secrets a set .env value replaces in the store (PL-L3): every one but
// the settings key and the database password (storeDatabasePassword).
export const REPLACEABLE = SECRET_FILES.filter(
  (name) => name !== 'settings_encryption_key' && name !== 'postgres_password',
);

/** The fixed password of every database made before it was generated. */
export const LEGACY_DATABASE_PASSWORD = 'evtivity';

// Other passwords the database may have, granted to every service that opens
// it: the new one while a password change is not finished, and one per line
// every POSTGRES_PASSWORD or replaced value that may still be the right one.
export const NEXT_DATABASE_PASSWORD = 'postgres_password_next';
export const OTHER_DATABASE_PASSWORDS = 'postgres_password_others';
const DATABASE_PASSWORDS = ['postgres_password', NEXT_DATABASE_PASSWORD, OTHER_DATABASE_PASSWORDS];

/** The MinIO root user of the tools profile (its password is minio_root_password). */
export const MINIO_ROOT_USER = 'evtivity';

// The secrets each Compose service may read (least privilege). Redis needs
// every Redis password to load its ACL users.
export const GRANTS = {
  api: ['jwt_secret', 'settings_encryption_key', 'redis_api_password', ...DATABASE_PASSWORDS],
  ocpp: ['settings_encryption_key', 'redis_ocpp_password', ...DATABASE_PASSWORDS],
  ocpi: ['settings_encryption_key', 'redis_ocpi_password', ...DATABASE_PASSWORDS],
  worker: ['settings_encryption_key', 'redis_worker_password', ...DATABASE_PASSWORDS],
  simulator: ['redis_css_password', ...DATABASE_PASSWORDS],
  migrate: ['settings_encryption_key', ...DATABASE_PASSWORDS],
  redis: [
    'redis_admin_password',
    'redis_api_password',
    'redis_ocpp_password',
    'redis_ocpi_password',
    'redis_worker_password',
    'redis_css_password',
  ],
  // The tools profile's MinIO reads its root password from the file
  // (MINIO_ROOT_PASSWORD_FILE), never a fixed value.
  minio: ['minio_root_password'],
  // The MinIO client gets a derived configuration file only (DERIVED).
  'minio-setup': [],
};

// Files derived from the store for a service that cannot read a secret file
// itself: the MinIO client (no shell in its image) reads its alias with the
// root password from config.json in its --config-dir, which also needs the
// certs/CAs directories it would otherwise create (the mount is read-only).
export const DERIVED_DIRS = { 'minio-setup': ['certs/CAs', 'share'] };

// The grants of services whose image runs as a non-root user: their
// directory and files belong to that user (the Chainguard nonroot uid), still
// mode 0700 and 0400, so no other uid reads them. The Node services and Redis
// run as root and keep root-owned grants.
export const GRANT_OWNERS = { minio: 65532, 'minio-setup': 65532 };
export const DERIVED = {
  'minio-setup': {
    'config.json': (read) =>
      `${JSON.stringify({
        version: '10',
        aliases: {
          local: {
            url: 'http://minio:9000',
            accessKey: MINIO_ROOT_USER,
            secretKey: read('minio_root_password'),
            api: 's3v4',
            path: 'auto',
          },
        },
      })}\n`,
  },
};

// A stored value: printable ASCII without spaces or line breaks. Generated
// values are 64 hexadecimal characters; a copied .env value may be any such
// string. load.sh and docker/redis/start.sh apply the same check.
const VALID = /^[\x21-\x7e]+$/;

/** The environment variable a store file holds (jwt_secret: JWT_SECRET). */
export const envName = (file) => file.toUpperCase();

/** True when the Postgres volume holds anything (any layout, any version). */
export const volumeHasData = (dir) => fs.existsSync(dir) && fs.readdirSync(dir).length > 0;

function publish(dir, name, value) {
  const target = path.join(dir, name);
  const tmp = path.join(dir, `.tmp-${name}-${process.pid}-${randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(tmp, 'wx', 0o400);
  try {
    fs.writeSync(fd, value);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.linkSync(tmp, target);
    return 'created';
  } catch (err) {
    if (err.code === 'EEXIST') return 'kept';
    throw err;
  } finally {
    fs.unlinkSync(tmp);
  }
}

// Copies the store files of each grant into grants/<service>, the only
// directory that service mounts (a volume subpath), so a service reads only
// the secrets it uses. The copies are derived: rewritten from the store on
// every run (temporary file plus rename), and a file outside the grant is
// removed.
function writeFileAtomic(dir, name, content) {
  const tmp = path.join(dir, `.tmp-${name}-${process.pid}-${randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(tmp, 'wx', 0o400);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, path.join(dir, name));
  // The new name survives a power cut too.
  const dirFd = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(dirFd);
  } finally {
    fs.closeSync(dirFd);
  }
}

/** Gives a grant directory and everything in it to `uid` (only root may). */
function chownTree(dir, uid) {
  fs.chownSync(dir, uid, uid);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) chownTree(p, uid);
    else fs.chownSync(p, uid, uid);
  }
}

function writeGrants(dir, store) {
  const read = (name) => fs.readFileSync(path.join(store, name), 'utf8');
  for (const [service, names] of Object.entries(GRANTS)) {
    const grantDir = path.join(dir, 'grants', service);
    const derived = DERIVED[service] ?? {};
    const derivedDirs = DERIVED_DIRS[service] ?? [];
    fs.mkdirSync(grantDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(grantDir, 0o700);
    // Written before anything is removed: a starting service always finds the right password.
    for (const name of names) {
      const source = path.join(store, name);
      if (!fs.existsSync(source)) continue;
      writeFileAtomic(grantDir, name, fs.readFileSync(source));
    }
    for (const entry of fs.readdirSync(grantDir)) {
      // Another run's temporary file: it renames it itself.
      if (entry.startsWith('.tmp-')) continue;
      if (entry in derived || derivedDirs.some((d) => d.split('/')[0] === entry)) continue;
      if (!names.includes(entry) || !fs.existsSync(path.join(store, entry))) {
        fs.rmSync(path.join(grantDir, entry), { force: true, recursive: true });
      }
    }
    for (const d of derivedDirs)
      fs.mkdirSync(path.join(grantDir, d), { recursive: true, mode: 0o700 });
    for (const [name, build] of Object.entries(derived))
      writeFileAtomic(grantDir, name, build(read));
    const owner = GRANT_OWNERS[service];
    if (owner !== undefined && process.getuid?.() === 0) chownTree(grantDir, owner);
  }
}

/** Adds a password the database may have to the list the services try. */
function addOther(store, value) {
  const file = path.join(store, OTHER_DATABASE_PASSWORDS);
  const lines = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    : [];
  if (!lines.includes(value)) {
    writeFileAtomic(store, OTHER_DATABASE_PASSWORDS, `${[...lines, value].join('\n')}\n`);
  }
}

// Decides the stored database password and names what it did, or returns null
// for a POSTGRES_PASSWORD that cannot be one. Never drops a value: only the
// database can tell which one is right (`database-password store` below).
function storeDatabasePassword(store, databaseExists) {
  const name = 'postgres_password';
  const file = path.join(store, name);
  const fromEnv = process.env.POSTGRES_PASSWORD ?? '';
  if (!databaseExists && fromEnv !== '' && !VALID.test(fromEnv)) return null;
  let outcome = 'kept';
  if (!fs.existsSync(file)) {
    const [value, how] = databaseExists
      ? [LEGACY_DATABASE_PASSWORD, 'kept the password of the existing database as']
      : fromEnv !== ''
        ? [fromEnv, 'copied from POSTGRES_PASSWORD']
        : [randomBytes(32).toString('hex'), 'generated'];
    outcome = publish(store, name, value);
    if (outcome === 'created') outcome = how;
  }
  const stored = fs.readFileSync(file, 'utf8');
  if (fromEnv === '' || fromEnv === stored) return outcome;
  if (!databaseExists) {
    // Postgres takes this one when it creates the database. The volume may
    // also be unused (an own data folder): the earlier value stays a candidate.
    addOther(store, stored);
    writeFileAtomic(store, name, fromEnv);
    return 'replaced from POSTGRES_PASSWORD';
  }
  if (VALID.test(fromEnv)) addOther(store, fromEnv);
  console.error(
    'secrets-setup: POSTGRES_PASSWORD differs from the stored database password. It does not change the ' +
      'password of an existing database: remove it from .env, or change the password with ' +
      'scripts/compose-secrets-env.sh --new-database-password.',
  );
  return outcome;
}

// Postgres reads its password from a volume of its own. That one exists, empty,
// also when a container starts before secrets-setup ran; a volume subpath that
// does not exist would keep an existing database from starting.
function writePostgresCopy(store) {
  const dir = process.env.DATABASE_SECRET_DIR || '/database-secret';
  if (!fs.existsSync(dir)) return;
  fs.chmodSync(dir, 0o700);
  writeFileAtomic(dir, 'postgres_password', fs.readFileSync(path.join(store, 'postgres_password')));
}

/**
 * `setup.mjs database-password begin`: stores a new password (stdin, else a
 * random one) beside the current one and grants both, before the database is
 * changed. `setup.mjs database-password store`: makes the password on stdin,
 * which the database just accepted, the stored one and drops the others.
 */
function databasePassword(dir, store, action) {
  const fail = (message) => {
    console.error(`secrets-setup: ${message}`);
    process.exit(1);
  };
  const given = fs.readFileSync(0, 'utf8');
  if (given !== '' && !VALID.test(given)) {
    fail('the password holds spaces, line breaks or other unprintable characters.');
  }
  if (action === 'begin') {
    writeFileAtomic(store, NEXT_DATABASE_PASSWORD, given || randomBytes(32).toString('hex'));
  } else if (action === 'store' && given !== '') {
    writeFileAtomic(store, 'postgres_password', given);
    for (const name of [NEXT_DATABASE_PASSWORD, OTHER_DATABASE_PASSWORDS]) {
      fs.rmSync(path.join(store, name), { force: true });
    }
  } else {
    fail(`unknown action or empty password: ${action}`);
  }
  writeGrants(dir, store);
  writePostgresCopy(store);
}

function main() {
  const dir = process.env.SECRETS_DIR || '/secrets';
  const pgdata = process.env.PGDATA_DIR || '/pgdata';
  const databaseExists = volumeHasData(pgdata);
  const store = path.join(dir, 'store');

  const [command, action] = process.argv.slice(2);
  if (command === 'database-password') {
    databasePassword(dir, store, action);
    return;
  }

  for (const d of [dir, store]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    fs.chmodSync(d, 0o700);
  }

  const problems = [];
  for (const name of SECRET_FILES) {
    const file = path.join(store, name);
    const fromEnv = process.env[envName(name)] ?? '';
    let outcome;
    if (name === 'postgres_password') {
      outcome = storeDatabasePassword(store, databaseExists);
      if (outcome == null) {
        problems.push(
          'POSTGRES_PASSWORD holds spaces, line breaks or other unprintable characters.',
        );
        continue;
      }
    } else if (fs.existsSync(file)) {
      outcome = 'kept';
      if (fromEnv !== '' && REPLACEABLE.includes(name)) {
        if (!VALID.test(fromEnv)) {
          problems.push(
            `${envName(name)} holds spaces, line breaks or other unprintable characters.`,
          );
          continue;
        }
        if (fs.readFileSync(file, 'utf8') !== fromEnv) {
          writeFileAtomic(store, name, fromEnv);
          outcome = `replaced from ${envName(name)}`;
        }
      }
    } else if (fromEnv !== '') {
      if (!VALID.test(fromEnv)) {
        problems.push(
          `${envName(name)} holds spaces, line breaks or other unprintable characters.`,
        );
        continue;
      }
      outcome = publish(store, name, fromEnv);
      if (outcome === 'created') outcome = `copied from ${envName(name)}`;
    } else if (name === 'settings_encryption_key' && databaseExists) {
      problems.push(
        `${name} is missing and the database volume already holds data encrypted with another key. ` +
          'Set SETTINGS_ENCRYPTION_KEY in .env to that key, restore the secrets volume, ' +
          'or remove the database with `docker compose down -v` (its data is lost).',
      );
      continue;
    } else {
      outcome = publish(store, name, randomBytes(32).toString('hex'));
      if (outcome === 'created') outcome = 'generated';
    }
    const value = fs.readFileSync(file, 'utf8');
    if (!VALID.test(value)) {
      problems.push(
        `${name} is corrupted (empty, or holds spaces or unprintable characters). It is never replaced: ` +
          'restore it from a backup, or remove it to get a new value.',
      );
      continue;
    }
    fs.chmodSync(file, 0o400);
    console.log(`secrets-setup: ${outcome} ${name}`);
  }

  if (problems.length > 0) {
    for (const p of problems) console.error(`secrets-setup: ${p}`);
    process.exit(1);
  }
  writeGrants(dir, store);
  writePostgresCopy(store);
}

// Runs only as a script; the tests import GRANTS.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

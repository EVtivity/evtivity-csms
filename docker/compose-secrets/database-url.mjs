// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Prints the DATABASE_URL of a Docker Compose service (load.sh calls it).
//
// Tries the passwords in the service's grant and prints the URL with the first
// one the database accepts: the stored one, the new one of a password change
// that is not finished, the others the store keeps (a POSTGRES_PASSWORD that
// differs), then the fixed password of databases made before it was generated.
// So a service starts in every state in which one of them is right, also when
// secrets-setup did not run yet and nothing is stored. No password is used
// that the database did not accept: while it does not answer, this waits and
// says so once a minute; when it refuses all of them, it exits 1 and names the
// command that sets a new one. COMPOSE_DATABASE_WAIT_SECONDS ends the wait
// (migrate: `docker compose up` waits for it).
//
// load.sh passes a DATABASE_URL that names this container (localhost): it is
// used only when a database answers there (host networking), since a
// docker-compose.override.yml with `env_file: .env` brings the URL for
// processes on the host along.
//
// Prints no password but the one in the URL on stdout.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  LEGACY_DATABASE_PASSWORD,
  NEXT_DATABASE_PASSWORD,
  OTHER_DATABASE_PASSWORDS,
} from './setup.mjs';

const dir = process.env.COMPOSE_SECRETS_DIR || '/run/evtivity-secrets';
const host = process.env.COMPOSE_DATABASE_HOST || 'postgres';
const say = (message) => console.error(`load.sh: ${message}`);

function read(name) {
  try {
    return fs.readFileSync(path.join(dir, name), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Read again on every try: a password change may finish in between. */
function candidates() {
  const stored = read('postgres_password');
  if (stored != null && !/^[\x21-\x7e]+$/.test(stored)) {
    say(`${path.join(dir, 'postgres_password')} is corrupted`);
    process.exit(1);
  }
  const others = (read(OTHER_DATABASE_PASSWORDS) ?? '').split('\n');
  return [
    { password: stored },
    {
      password: read(NEXT_DATABASE_PASSWORD),
      note:
        'a change of the database password is running, and the database has the new one already. ' +
        'Only if the change was interrupted: run scripts/compose-secrets-env.sh to finish it.',
    },
    ...others.map((password) => ({
      password,
      note:
        'the database has another password than the stored one: ' +
        'run scripts/compose-secrets-env.sh to store it.',
    })),
    {
      password: LEGACY_DATABASE_PASSWORD,
      note:
        'the database has the earlier fixed password: ' +
        'run scripts/compose-secrets-env.sh to store it.',
    },
  ].filter((c) => c.password);
}

function printUrl(password) {
  process.stdout.write(`postgres://evtivity:${encodeURIComponent(password)}@${host}:5432/evtivity`);
}

// The driver of the services, from the image's own packages (/app).
let postgres;
try {
  const module = createRequire(path.join(process.cwd(), 'package.json'))('postgres');
  postgres = module.default ?? module;
} catch {
  // Images without the package cannot check: the first one counts.
  printUrl(candidates()[0].password);
  process.exit(0);
}

/** True when the database accepts the password, false when it refuses it, else throws. */
async function opens(url, target) {
  const sql = postgres(url, {
    max: 1,
    connect_timeout: 5,
    connection: { application_name: 'evtivity-secrets' },
    ...target,
  });
  try {
    await sql`select 1`;
    return true;
  } catch (err) {
    if (err.code === '28P01') return false;
    // The password was accepted, the database is missing: the service says so.
    if (err.code === '3D000') return true;
    throw err;
  } finally {
    await sql.end({ timeout: 1 });
  }
}

/** The error of the localhost URL, for the waiting line. */
let hostUrlError = '';

/** Whether the localhost URL of the environment reaches a database, with its own options. */
async function hostUrlOpens(url) {
  try {
    if (await opens(url)) return true;
    hostUrlError = 'password refused';
  } catch (err) {
    hostUrlError = err.code ?? 'no code';
  }
  return false;
}

async function firstThatOpens() {
  const target = { host, port: 5432, user: 'evtivity', database: 'evtivity' };
  for (const c of candidates()) if (await opens('', { ...target, password: c.password })) return c;
  return null;
}

const hostUrl = process.env.DATABASE_URL;
let found = null;
let refused = 0;
let saidAt = 0;
const startedAt = Date.now();
const waitSeconds = Number(process.env.COMPOSE_DATABASE_WAIT_SECONDS || 0);
while (found == null) {
  if (hostUrl && (await hostUrlOpens(hostUrl))) {
    process.stdout.write(hostUrl);
    process.exit(0);
  }
  try {
    found = await firstThatOpens();
    // Twice: a change of the password can end between two reads.
    if (found == null && ++refused > 1) break;
  } catch (err) {
    // Host and port only: the URL holds a password.
    const own = hostUrl ? `, nor at ${hostUrl.replace(/^.*@|[/?].*$/g, '')} (${hostUrlError})` : '';
    const where = `at ${host} (${err.code ?? 'no code'})${own}`;
    if (waitSeconds > 0 && Date.now() - startedAt >= waitSeconds * 1000) {
      say(
        `no database answered ${where} for ${waitSeconds} seconds: see docker compose logs postgres, ` +
          'then run docker compose up -d again.',
      );
      process.exit(1);
    }
    if (Date.now() - saidAt >= 60_000) {
      saidAt = Date.now();
      say(`waiting for the database: none answers ${where}`);
    }
  }
  if (found == null) await sleep(1000);
}

if (found == null) {
  say(
    'the stored password does not open the database: run scripts/compose-secrets-env.sh ' +
      '--new-database-password to give it a new one (the data stays), then docker compose up -d.',
  );
  process.exit(1);
}
if (hostUrl) {
  say('DATABASE_URL names localhost and is for processes on the host: not used here.');
}
const stored = read('postgres_password');
if (stored != null && stored !== found.password) {
  say(found.note);
}
if (found.password === LEGACY_DATABASE_PASSWORD) {
  say(
    'warning: the database password is a published value; anyone can use it. Change it with ' +
      'scripts/compose-secrets-env.sh --new-database-password.',
  );
}
printUrl(found.password);

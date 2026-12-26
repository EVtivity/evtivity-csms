#!/usr/bin/env node
// Applies the settings of deployment values to the database: the Helm seed
// settings job and the CDK settings job run it from the migrate image.
// Only deployment settings are written (secrets, storage, the mobile app, the
// webhook allowed hosts, the guest rate limits and the update check); every
// other key is a CSMS Settings value and is reported as ignored by name.
// --ignored (or SETTINGS_IGNORED_JSON) names the settings the values set that the
// chart or the CDK left out of the input: a JSON list of names, never values.
//
// Usage:
//   node scripts/apply-config-settings.mjs --settings <file> [--sensitive <file>] [--ignored <file>]
//   SETTINGS_JSON='{"s3.bucket":"b"}' SETTINGS_IGNORED_JSON='["company.name"]' node scripts/apply-config-settings.mjs
// Env: DATABASE_URL, SETTINGS_ENCRYPTION_KEY (needed when an *Enc value is set).
// Exit: 0 applied, 1 a database or encryption failure, 2 unusable input.

import fs from 'node:fs';
import postgres from 'postgres';
import {
  ApplyConfigSettingsError,
  applyConfigSettings,
  checkIgnoredSettingNames,
  ignoredSettingsMessage,
} from './lib/apply-config-settings.mjs';

// The error code (ENOENT, ECONNREFUSED, a SQLSTATE), never a message: messages can quote input.
function errorCode(err) {
  const code = err != null && typeof err === 'object' && 'code' in err ? err.code : null;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : 'unknown error';
}

function usage(message) {
  console.error(`apply-config-settings: ${message}`);
  console.error(
    'Usage: node scripts/apply-config-settings.mjs --settings <file> [--sensitive <file>] [--ignored <file>] (or SETTINGS_JSON, SETTINGS_IGNORED_JSON)',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!['--settings', '--sensitive', '--ignored'].includes(flag)) {
      usage(`unknown argument ${flag}`);
    }
    const value = argv[i + 1];
    if (value == null || value.startsWith('--')) usage(`${flag} needs a file`);
    args[flag.slice(2)] = value;
    i += 1;
  }
  return args;
}

function readObject(text, source) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A JSON parse error quotes part of the input, which may be a secret: name the source only.
    usage(`${source} is not valid JSON`);
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    usage(`${source} must be a JSON object of settings`);
  }
  return parsed;
}

function readNames(text, source) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    usage(`${source} is not valid JSON`);
  }
  try {
    return checkIgnoredSettingNames(parsed);
  } catch (err) {
    if (err instanceof ApplyConfigSettingsError) usage(`${source}: ${err.message}`);
    throw err;
  }
}

function readFile(path) {
  try {
    return fs.readFileSync(path, 'utf8');
  } catch (err) {
    usage(`cannot read ${path} (${errorCode(err)})`);
  }
}

const args = parseArgs(process.argv.slice(2));
const envJson = process.env['SETTINGS_JSON'];
if (args.settings == null && (envJson == null || envJson === '')) {
  usage('give --settings <file> or SETTINGS_JSON');
}
const settings =
  args.settings != null
    ? readObject(readFile(args.settings), args.settings)
    : readObject(envJson, 'SETTINGS_JSON');
if (args.sensitive != null) {
  Object.assign(settings, readObject(readFile(args.sensitive), args.sensitive));
}
const envIgnored = process.env['SETTINGS_IGNORED_JSON'];
let ignoredNames = [];
if (args.ignored != null) ignoredNames = readNames(readFile(args.ignored), args.ignored);
else if (envIgnored != null && envIgnored !== '') {
  ignoredNames = readNames(envIgnored, 'SETTINGS_IGNORED_JSON');
}

const databaseUrl =
  process.env['DATABASE_URL'] ?? 'postgres://evtivity:evtivity@localhost:5433/evtivity';
// Same application_name as connectionName() in @evtivity/lib.
const rootPackage = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
const sql = postgres(databaseUrl, {
  infer: true,
  max: 1,
  onnotice: () => {},
  connection: { application_name: `evtivity@${rootPackage.version}` },
});

let exitCode = 0;
try {
  const result = await applyConfigSettings(sql, {
    settings,
    ignoredNames,
    encryptionKey: process.env['SETTINGS_ENCRYPTION_KEY'],
  });
  console.log(
    `Applied ${String(result.appliedKeys.length)} deployment settings (${String(result.changed)} changed).`,
  );
  if (result.recaptchaSwitchedOff) {
    console.warn(
      'reCAPTCHA is switched off: the deployment values brought another Secret Key, which nobody has checked. Switch it on again in the CSMS under Settings > Security > reCAPTCHA.',
    );
  }
  if (result.ignoredKeys.length > 0) console.warn(ignoredSettingsMessage(result.ignoredKeys));
} catch (err) {
  if (err instanceof ApplyConfigSettingsError) {
    console.error(`apply-config-settings: ${err.message}`);
    exitCode = 2;
  } else {
    // A database error can quote the value it refused: log its code only.
    console.error(
      `apply-config-settings: writing the settings failed, nothing was saved (${errorCode(err)})`,
    );
    exitCode = 1;
  }
} finally {
  await sql.end({ timeout: 5 });
}
process.exit(exitCode);

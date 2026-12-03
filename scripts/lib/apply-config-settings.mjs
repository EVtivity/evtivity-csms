// Writes the settings of deployment values (Helm appSettings, CDK appSettings)
// into the settings table. Only deployment settings are written (setting-ownership.mjs);
// every other key is a CSMS Settings value, which deployment values no longer set:
// it is reported as ignored by name, never with its value. An empty value
// (empty string, null) is skipped, as the chart renders every key. An *Enc value
// is stored encrypted with SETTINGS_ENCRYPTION_KEY.
//
// Every write runs in one transaction, so a failure writes nothing. A rerun with
// the same values changes no row: a plain value is written only when it differs,
// an *Enc value only when the stored one does not decrypt to it.

import { DEPLOYMENT_VALUES_SETTING_KEY, isDeploymentSetting } from './setting-ownership.mjs';
import { decryptSettingValue, encryptSettingValue } from './setting-encryption.mjs';

export class ApplyConfigSettingsError extends Error {}

function isEmpty(value) {
  return value === '' || value === null || value === undefined;
}

/** Splits deployment values into the keys to write and the keys to ignore. */
export function classifyConfigSettings(settings) {
  const apply = [];
  const ignored = [];
  for (const [key, value] of Object.entries(settings)) {
    if (isEmpty(value)) continue;
    // The apply result is the script's own record, never a value to take over.
    if (isDeploymentSetting(key) && key !== DEPLOYMENT_VALUES_SETTING_KEY) apply.push([key, value]);
    else ignored.push(key);
  }
  apply.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  ignored.sort();
  return { apply, ignored };
}

// A setting name: letters, digits, dots, dashes and underscores. Anything else is refused
// without quoting it, since a value pasted in its place could be a secret.
const SETTING_NAME = /^[A-Za-z0-9_.-]{1,200}$/;

/**
 * Checks the names of settings the deployment values set that never reached the job input
 * (the Helm chart and the CDK leave them out): a list of setting names, never values.
 */
export function checkIgnoredSettingNames(names) {
  if (!Array.isArray(names) || !names.every((n) => typeof n === 'string' && SETTING_NAME.test(n))) {
    throw new ApplyConfigSettingsError('The ignored settings must be a JSON list of setting names');
  }
  return names;
}

/** The warning for keys deployment values set that the CSMS Settings own. */
export function ignoredSettingsMessage(keys) {
  return (
    `Ignored ${String(keys.length)} settings set in deployment values: ${keys.join(', ')}. ` +
    'Set them in the CSMS Settings; deployment values stop accepting them in v0.2.0.'
  );
}

function storedDecrypts(stored, plaintext, encryptionKey) {
  if (typeof stored !== 'string' || stored === '') return false;
  try {
    return decryptSettingValue(stored, encryptionKey) === plaintext;
  } catch {
    // fail-open: a value another key encrypted, or no ciphertext, is replaced.
    return false;
  }
}

/**
 * Applies deployment values and records the run in system.deploymentValues. `ignoredNames` adds the
 * names of settings the values set that the caller left out of `settings`. Returns the keys written
 * or already current (`appliedKeys`), the keys left alone (`ignoredKeys`) and how many rows changed.
 */
export async function applyConfigSettings(
  sql,
  { settings, ignoredNames = [], encryptionKey, now = new Date() },
) {
  if (settings == null || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new ApplyConfigSettingsError('Deployment values must be a JSON object of settings');
  }
  checkIgnoredSettingNames(ignoredNames);
  const classified = classifyConfigSettings(settings);
  const { apply } = classified;
  const applied = new Set(apply.map(([key]) => key));
  const ignored = [
    ...new Set([...classified.ignored, ...ignoredNames.filter((name) => !applied.has(name))]),
  ].sort();
  for (const [key, value] of apply) {
    if (!key.endsWith('Enc')) continue;
    if (typeof value !== 'string') {
      throw new ApplyConfigSettingsError(`${key} must be a string`);
    }
    if (encryptionKey == null || encryptionKey === '') {
      throw new ApplyConfigSettingsError(
        `${key} is set but SETTINGS_ENCRYPTION_KEY is not: secrets are never stored in plain text`,
      );
    }
  }

  let changed = 0;
  await sql.begin(async (tx) => {
    for (const [key, value] of apply) {
      let stored = value;
      if (key.endsWith('Enc')) {
        const [row] = await tx`SELECT value FROM settings WHERE key = ${key}`;
        if (storedDecrypts(row?.value, value, encryptionKey)) continue;
        stored = encryptSettingValue(value, encryptionKey);
      }
      const rows = await tx`
        INSERT INTO settings (key, value)
        VALUES (${key}, ${tx.json(stored)})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
        WHERE settings.value IS DISTINCT FROM EXCLUDED.value
        RETURNING key
      `;
      changed += rows.length;
    }
    // Key names only, never a value: the System Information dialog shows it.
    const record = {
      appliedAt: now.toISOString(),
      appliedKeys: apply.map(([key]) => key),
      ignoredKeys: ignored,
    };
    await tx`
      INSERT INTO settings (key, value)
      VALUES (${DEPLOYMENT_VALUES_SETTING_KEY}, ${tx.json(record)})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    `;
  });

  return { appliedKeys: apply.map(([key]) => key), ignoredKeys: ignored, changed };
}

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

// The deployment settings the CSMS reads as a boolean, a number or a list (the plain settings of
// setting-value-types.ts in @evtivity/lib; apply-config-settings.test.ts compares both).
const TYPED_DEPLOYMENT_SETTINGS = Object.freeze({
  'guest.declinesPerIpPerHour': 'number',
  'guest.startsPerIpPerHour': 'number',
  'mobile.app.androidAppLinks': 'list',
  'mobile.app.androidPackageNames': 'list',
  'mobile.app.iosAppIds': 'list',
  'mobile.app.urlSchemes': 'list',
  'mobile.attestation.enabled': 'boolean',
  'notifications.webhookAllowedPrivateHosts': 'list',
  's3.allowedPrivateHosts': 'list',
  's3.forcePathStyle': 'boolean',
  'system.updateCheckEnabled': 'boolean',
});

export function typedDeploymentSettingKeys() {
  return Object.entries(TYPED_DEPLOYMENT_SETTINGS);
}

/** `helm --set-string` and quoted values arrive as text: "true" is stored as true, "30" as 30. */
function typedValue(key, value) {
  const type = TYPED_DEPLOYMENT_SETTINGS[key];
  // Every other deployment setting is text: an unquoted 12345 is stored as its text.
  if (type === undefined && typeof value === 'number') return String(value);
  if (type === undefined || typeof value !== 'string') return value;
  try {
    const parsed = JSON.parse(value);
    return (type === 'list' ? Array.isArray(parsed) : typeof parsed === type) ? parsed : value;
  } catch {
    // fail-open: a text that spells no value is stored as given, its reader takes the default.
    return value;
  }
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
 * or already current (`appliedKeys`), the keys left alone (`ignoredKeys`), how many rows changed, and
 * whether a new reCAPTCHA Secret Key switched reCAPTCHA off (`recaptchaSwitchedOff`).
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
  let recaptchaSwitchedOff = false;
  await sql.begin(async (tx) => {
    // The same lock as a save of the settings page, which checks its keys with Google first.
    if (apply.some(([key]) => key.startsWith('security.recaptcha.'))) {
      await tx`SELECT pg_advisory_xact_lock(hashtext('security.recaptcha'))`;
    }
    // The saves of the mail server and the file storage check the stored credentials with the
    // address they are sent to (checked-settings.ts of the API). No other group of that kind has
    // deployment values. Always in this order.
    for (const group of ['s3.', 'smtp.']) {
      if (!apply.some(([key]) => key.startsWith(group))) continue;
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`evtivity:settings:${group}`}))`;
    }
    for (const [key, value] of apply) {
      let stored = typedValue(key, value);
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
      // Nobody checked the new Secret Key: a wrong one would refuse every sign-in.
      if (key === 'security.recaptcha.secretKeyEnc' && rows.length > 0) {
        const off = await tx`
          UPDATE settings SET value = 'false'::jsonb, updated_at = now()
          WHERE key = 'security.recaptcha.enabled' AND value = 'true'::jsonb
          RETURNING key
        `;
        recaptchaSwitchedOff = off.length > 0;
        if (recaptchaSwitchedOff) {
          await tx`
            INSERT INTO setting_audit_log
              (setting_key, setting_key_snapshot, action, actor, before, after, notes)
            VALUES (
              'security.recaptcha.enabled', 'security.recaptcha.enabled', 'updated', 'system',
              ${tx.json({ key: 'security.recaptcha.enabled', value: true })},
              ${tx.json({ key: 'security.recaptcha.enabled', value: false })},
              'Switched off by the deployment values: they brought another Secret Key, which nobody has checked'
            )
          `;
        }
      }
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

  return {
    appliedKeys: apply.map(([key]) => key),
    ignoredKeys: ignored,
    changed,
    recaptchaSwitchedOff,
  };
}

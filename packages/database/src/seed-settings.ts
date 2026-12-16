// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  AI_PROVIDER_IDS,
  DATA_RETENTION_SETTINGS,
  REMOVED_AI_SETTING_KEYS,
  isAllowedRetentionDays,
  isDataRetentionSettingKey,
  aiProviderApiKeySettingKey,
  encryptString,
} from '@evtivity/lib';
import type { DataRetentionDefinition } from '@evtivity/lib';

// seed.config.json uses plaintext key names (no Enc suffix) for secrets. The
// seed maps each to its `Enc` settings key and encrypts the value, so a
// secret is never stored as a plaintext row (design principle P12).

/** `ai.<provider>.apiKey` (seed.config.json name) for every AI provider. */
function aiProviderApiKeyInputs(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const provider of AI_PROVIDER_IDS) {
    map[`ai.${provider}.apiKey`] = aiProviderApiKeySettingKey(provider);
  }
  return map;
}

/** seed.config.json secret name -> encrypted settings key. */
export const SEED_ENCRYPTED_KEY_MAP: Readonly<Record<string, string>> = {
  's3.accessKeyId': 's3.accessKeyIdEnc',
  's3.secretAccessKey': 's3.secretAccessKeyEnc',
  'stripe.secretKey': 'stripe.secretKeyEnc',
  'stripe.webhookSecret': 'stripe.webhookSecretEnc',
  'stripe.connectWebhookSecret': 'stripe.connectWebhookSecretEnc',
  'adyen.apiKey': 'adyen.apiKeyEnc',
  'adyen.hmacKey': 'adyen.hmacKeyEnc',
  'adyen.hmacKeyPrevious': 'adyen.hmacKeyPreviousEnc',
  'adyen.webhookPassword': 'adyen.webhookPasswordEnc',
  'security.recaptcha.secretKey': 'security.recaptcha.secretKeyEnc',
  'pnc.hubject.clientSecret': 'pnc.hubject.clientSecretEnc',
  'pnc.local.ca': 'pnc.local.caEnc',
  'localController.operatorCa': 'localController.operatorCaEnc',
  ...aiProviderApiKeyInputs(),
  'sso.cert': 'sso.certEnc',
  'smtp.password': 'smtp.passwordEnc',
  'twilio.authToken': 'twilio.authTokenEnc',
  'ftp.password': 'ftp.passwordEnc',
  'googleMaps.apiKey': 'googleMaps.apiKeyEnc',
  'mobile.attestation.android.serviceAccount': 'mobile.attestation.android.serviceAccountEnc',
  'sim.hologram.apiKey': 'sim.hologram.apiKeyEnc',
  'sim.1nce.clientSecret': 'sim.1nce.clientSecretEnc',
  'paymentTerminals.idtech.apiKey': 'paymentTerminals.idtech.apiKeyEnc',
  'paymentTerminals.idtech.apiSecret': 'paymentTerminals.idtech.apiSecretEnc',
  'paymentTerminals.idtech.webhookSecret': 'paymentTerminals.idtech.webhookSecretEnc',
  'notifications.webhookSigningSecret': 'notifications.webhookSigningSecretEnc',
};

/**
 * Keys removed from the settings, with their replacement (JSON input names
 * included: the plaintext names map to the removed per-surface Enc keys).
 */
export const REMOVED_SEED_SETTING_KEYS: Readonly<Record<string, string>> = {
  ...REMOVED_AI_SETTING_KEYS,
  'chatbotAi.apiKey': 'ai.<provider>.apiKey',
  'supportAi.apiKey': 'ai.<provider>.apiKey',
  // v0.1.53: the QR code icon follows the domain.preference naming, and the seller tax ID
  // became a VAT ID or a tax number, each with its label.
  qr_code_icon: 'company.qrCodeIcon',
  'company.taxId': 'company.vatId or company.taxNumber',
  'company.taxIdLabel': 'company.vatIdLabel or company.taxNumberLabel',
};

/** Settings removed in v0.1.53 because nothing read them; no replacement. */
export const REMOVED_UNUSED_SEED_SETTING_KEYS: ReadonlySet<string> = new Set([
  'system.name',
  'notifications.emailEnabled',
  'ocpp.commandRetryMaxAttempts',
  'ocpp.commandRetryBaseDelayMs',
  'ocpp.commandRetryMaxDelayMs',
]);

// The last segment of a key that names a credential. Publishable values
// (`stripe.publishableKey`, `adyen.clientKey`, `security.recaptcha.siteKey`)
// and names that only contain a word (`tokenUrl`, `userDailyTokens`) do not
// match.
const SECRET_SEGMENT =
  /(?:api[-_]?key|secret|secret[-_]?key|access[-_]?key(?:[-_]?id)?|password|passphrase|token|private[-_]?key|hmac[-_]?key(?:[-_]?previous)?|cert|certificate|credentials?|service[-_]?account)$/i;

/**
 * True for a settings key that holds a credential but is not an `Enc` key:
 * stored under that name, its value would be a plaintext secret.
 */
export function isPlaintextSecretSettingKey(key: string): boolean {
  if (key.endsWith('Enc')) return false;
  const segment = key.slice(key.lastIndexOf('.') + 1);
  return segment === 'ca' || SECRET_SEGMENT.test(segment);
}

export interface MappedSeedSettings {
  /** Settings keyed by their database name. */
  settings: Record<string, unknown>;
  /** One line per seed.config.json key that was not written. */
  warnings: string[];
}

/**
 * Maps seed.config.json settings to their database keys. A secret name goes
 * to its `Enc` key. A removed key, and a secret-looking key with no `Enc`
 * mapping, is skipped with a warning and never written.
 */
export function mapSeedSettings(overrides: Record<string, unknown>): MappedSeedSettings {
  const settings: Record<string, unknown> = {};
  const warnings: string[] = [];
  for (const [key, value] of Object.entries(overrides)) {
    const dbKey = SEED_ENCRYPTED_KEY_MAP[key] ?? key;
    const replacement = REMOVED_SEED_SETTING_KEYS[key] ?? REMOVED_SEED_SETTING_KEYS[dbKey];
    if (replacement !== undefined) {
      warnings.push(`seed.config.json: ${key} was removed, use ${replacement}. Skipped.`);
      continue;
    }
    if (REMOVED_UNUSED_SEED_SETTING_KEYS.has(key)) {
      warnings.push(`seed.config.json: ${key} was removed in v0.1.53: nothing read it. Skipped.`);
      continue;
    }
    if (isPlaintextSecretSettingKey(dbKey)) {
      warnings.push(
        `seed.config.json: ${key} looks like a secret but has no encrypted settings key. Skipped, so it is never stored in plaintext.`,
      );
      continue;
    }
    settings[dbKey] = value;
  }
  return { settings, warnings };
}

/**
 * Settings rows to insert. A non-empty string under an `Enc` key is encrypted
 * with `encryptionKey`; without the key the seed fails rather than store the
 * secret in plaintext. A plaintext secret key never becomes a row.
 */
export function seedSettingRows(
  settings: Record<string, unknown>,
  encryptionKey: string,
): { key: string; value: unknown }[] {
  const rows: { key: string; value: unknown }[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (isPlaintextSecretSettingKey(key)) {
      throw new Error(`Refusing to seed ${key}: a secret setting must use its Enc key.`);
    }
    if (isDataRetentionSettingKey(key)) {
      const def: DataRetentionDefinition = DATA_RETENTION_SETTINGS[key];
      if (typeof value !== 'number' || !isAllowedRetentionDays(key, value)) {
        const range =
          def.keptMin != null
            ? `0 (keep forever) or ${String(def.keptMin)} to ${String(def.max)}`
            : `${String(def.min)} to ${String(def.max)}`;
        throw new Error(`Refusing to seed ${key}: use a whole number of days, ${range}.`);
      }
    }
    if (key.endsWith('Enc') && typeof value === 'string' && value !== '') {
      if (encryptionKey === '') {
        throw new Error(
          `Cannot seed ${key} with a non-empty value when SETTINGS_ENCRYPTION_KEY is missing. ` +
            `Set the env var or clear ${key} in seed.config.json.`,
        );
      }
      rows.push({ key, value: encryptString(value, encryptionKey) });
      continue;
    }
    rows.push({ key, value });
  }
  return rows;
}

/** The settings key the seed writes through the station units setting writer. */
export const SEED_STATION_UNITS_KEY = 'stationUnits.enabled';

export type SeedStationUnitsWrite = (
  value: boolean,
) => Promise<
  | { ok: true }
  | { ok: false; reason: 'in_use'; stationCount: number }
  | { ok: false; reason: 'not_found' }
>;

/**
 * Applies `stationUnits.enabled` from seed.config.json or a deploy (Helm and
 * CDK appSettings run the seed with --apply-config) through the locked writer,
 * so off is refused while a station uses units and the stored value stays,
 * as the settings route refuses it. A value that is not a boolean is refused.
 * Returns the line the seed prints.
 */
export async function applySeedStationUnitsSetting(
  value: unknown,
  write: SeedStationUnitsWrite,
): Promise<string> {
  if (typeof value !== 'boolean') {
    throw new Error(`Refusing to seed ${SEED_STATION_UNITS_KEY}: use true or false.`);
  }
  const result = await write(value);
  if (result.ok) return `  ${SEED_STATION_UNITS_KEY} set to ${String(value)}.`;
  if (result.reason === 'in_use') {
    return `  ${SEED_STATION_UNITS_KEY} kept on: ${String(result.stationCount)} stations use units (delete their units and turn off Uses Station Units first).`;
  }
  return `  ${SEED_STATION_UNITS_KEY} not written.`;
}

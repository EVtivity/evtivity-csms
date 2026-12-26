// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AI_PROVIDER_IDS, decryptString } from '@evtivity/lib';
import {
  SEED_ENCRYPTED_KEY_MAP,
  applySeedStationUnitsSetting,
  isPlaintextSecretSettingKey,
  mapSeedSettings,
  seedSettingRows,
} from '../seed-settings.js';

const KEY = 'a'.repeat(64);

describe('SEED_ENCRYPTED_KEY_MAP', () => {
  it('maps the API key of every AI provider to its Enc key', () => {
    for (const provider of AI_PROVIDER_IDS) {
      expect(SEED_ENCRYPTED_KEY_MAP[`ai.${provider}.apiKey`]).toBe(`ai.${provider}.apiKeyEnc`);
    }
  });

  it('maps every key to its own name plus Enc', () => {
    for (const [input, dbKey] of Object.entries(SEED_ENCRYPTED_KEY_MAP)) {
      expect(dbKey).toBe(`${input}Enc`);
    }
  });

  it('covers every secret name in seed.config.default.json', () => {
    const file = resolve(import.meta.dirname, '../../seed.config.default.json');
    const { settings } = JSON.parse(readFileSync(file, 'utf-8')) as {
      settings: Record<string, unknown>;
    };
    const unmapped = Object.keys(settings).filter(
      (key) => SEED_ENCRYPTED_KEY_MAP[key] === undefined && isPlaintextSecretSettingKey(key),
    );
    expect(unmapped).toEqual([]);
  });
});

describe('isPlaintextSecretSettingKey', () => {
  it.each([
    'ai.deepseek.apiKey',
    'ai.mistral.apiKey',
    'ai.openai.organizationSecret',
    'smtp.password',
    'twilio.authToken',
    's3.secretAccessKey',
    'adyen.hmacKeyPrevious',
    'pnc.local.ca',
    'sso.cert',
    'mobile.attestation.android.serviceAccount',
  ])('flags %s', (key) => {
    expect(isPlaintextSecretSettingKey(key)).toBe(true);
  });

  it.each([
    'ai.deepseek.apiKeyEnc',
    'ai.deepseek.baseUrl',
    'ai.budget.userDailyTokens',
    'pnc.hubject.tokenUrl',
    'refreshTokens.retentionDays',
    'stripe.publishableKey',
    'adyen.clientKey',
    'security.recaptcha.siteKey',
    'chatbotAi.provider',
  ])('accepts %s', (key) => {
    expect(isPlaintextSecretSettingKey(key)).toBe(false);
  });
});

describe('mapSeedSettings', () => {
  it('maps plaintext AI provider key names to their Enc keys', () => {
    const { settings, warnings } = mapSeedSettings({
      'ai.deepseek.apiKey': 'sk-deepseek',
      'ai.openai.apiKey': 'sk-openai',
      'ai.deepseek.baseUrl': '',
      'chatbotAi.provider': 'deepseek',
    });
    expect(settings).toEqual({
      'ai.deepseek.apiKeyEnc': 'sk-deepseek',
      'ai.openai.apiKeyEnc': 'sk-openai',
      'ai.deepseek.baseUrl': '',
      'chatbotAi.provider': 'deepseek',
    });
    expect(warnings).toEqual([]);
  });

  it('skips a secret-looking key it cannot map, with a warning', () => {
    const { settings, warnings } = mapSeedSettings({
      'ai.mistral.apiKey': 'sk-mistral',
      'custom.webhookSecret': 'whsec',
      'company.name': 'Acme',
    });
    expect(settings).toEqual({ 'company.name': 'Acme' });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('ai.mistral.apiKey');
    expect(warnings[0]).not.toContain('sk-mistral');
  });

  it('skips removed keys, including the per-surface AI key names', () => {
    const { settings, warnings } = mapSeedSettings({
      'chatbotAi.apiKey': 'sk-old',
      'supportAi.apiKeyEnc': 'sk-old',
      'chatbotAi.temperature': 0.5,
    });
    expect(settings).toEqual({});
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('ai.<provider>.apiKey');
  });

  it('skips the settings removed in v0.1.53, naming the key and never the value', () => {
    const { settings, warnings } = mapSeedSettings({
      'system.name': 'Old Name Value',
      'notifications.emailEnabled': true,
      'ocpp.commandRetryMaxAttempts': 3,
      'ocpp.commandRetryBaseDelayMs': 1000,
      'ocpp.commandRetryMaxDelayMs': 30000,
      qr_code_icon: '<svg id="old-icon"/>',
      'company.taxId': 'DE123456789',
      'company.taxIdLabel': 'USt-IdNr.',
      'company.name': 'Acme',
    });
    expect(settings).toEqual({ 'company.name': 'Acme' });
    expect(warnings).toEqual([
      'seed.config.json: system.name was removed in v0.1.53: nothing read it. Skipped.',
      'seed.config.json: notifications.emailEnabled was removed in v0.1.53: nothing read it. Skipped.',
      'seed.config.json: ocpp.commandRetryMaxAttempts was removed in v0.1.53: nothing read it. Skipped.',
      'seed.config.json: ocpp.commandRetryBaseDelayMs was removed in v0.1.53: nothing read it. Skipped.',
      'seed.config.json: ocpp.commandRetryMaxDelayMs was removed in v0.1.53: nothing read it. Skipped.',
      'seed.config.json: qr_code_icon was removed, use company.qrCodeIcon. Skipped.',
      'seed.config.json: company.taxId was removed, use company.vatId or company.taxNumber. Skipped.',
      'seed.config.json: company.taxIdLabel was removed, use company.vatIdLabel or company.taxNumberLabel. Skipped.',
    ]);
    for (const value of ['Old Name Value', 'old-icon', 'DE123456789', 'USt-IdNr.']) {
      expect(warnings.join('\n')).not.toContain(value);
    }
  });

  it('skips the settings removed in v0.1.57, naming the release', () => {
    const { settings, warnings } = mapSeedSettings({
      'ocpp.connectionTimeout': 120,
      'ocpp.resetRetries': 3,
      'ocpp.offlineCommandTtlHours': 24,
    });
    expect(settings).toEqual({ 'ocpp.offlineCommandTtlHours': 24 });
    expect(warnings).toEqual([
      'seed.config.json: ocpp.connectionTimeout was removed in v0.1.57: nothing read it. Skipped.',
      'seed.config.json: ocpp.resetRetries was removed in v0.1.57: nothing read it. Skipped.',
    ]);
  });

  it('keeps an Enc key given by its database name', () => {
    expect(mapSeedSettings({ 'ai.gemini.apiKeyEnc': 'g-key' }).settings).toEqual({
      'ai.gemini.apiKeyEnc': 'g-key',
    });
  });
});

describe('seedSettingRows', () => {
  it('encrypts a non-empty Enc value with the settings key', () => {
    const rows = seedSettingRows(
      { 'ai.deepseek.apiKeyEnc': 'sk-deepseek', 'ai.openai.apiKeyEnc': '', 'company.name': 'A' },
      KEY,
    );
    const deepseek = rows.find((r) => r.key === 'ai.deepseek.apiKeyEnc');
    expect(deepseek?.value).not.toBe('sk-deepseek');
    expect(decryptString(deepseek?.value as string, KEY)).toBe('sk-deepseek');
    expect(rows.find((r) => r.key === 'ai.openai.apiKeyEnc')?.value).toBe('');
    expect(rows.find((r) => r.key === 'company.name')?.value).toBe('A');
  });

  it('fails without SETTINGS_ENCRYPTION_KEY instead of storing plaintext', () => {
    expect(() => seedSettingRows({ 'ai.deepseek.apiKeyEnc': 'sk-deepseek' }, '')).toThrow(
      /SETTINGS_ENCRYPTION_KEY/,
    );
  });

  it('never returns a plaintext secret row', () => {
    expect(() => seedSettingRows({ 'ai.deepseek.apiKey': 'sk-deepseek' }, KEY)).toThrow(/Enc key/);
  });

  it('refuses a data retention value outside its range', () => {
    expect(seedSettingRows({ 'logs.meterValues.retentionDays': 0 }, KEY)).toEqual([
      { key: 'logs.meterValues.retentionDays', value: 0 },
    ]);
    expect(() => seedSettingRows({ 'aiInsights.retentionDays': 0 }, KEY)).toThrow(/1 to 3650/);
    expect(() => seedSettingRows({ 'sim.sessions.retentionDays': 731 }, KEY)).toThrow(/7 to 730/);
    // The security history: 0 or 30 to 3650 days.
    expect(() => seedSettingRows({ 'audit.retentionDays': 29 }, KEY)).toThrow(
      /0 \(keep forever\) or 30 to 3650/,
    );
    expect(seedSettingRows({ 'logs.loginAudit.retentionDays': 0 }, KEY)).toEqual([
      { key: 'logs.loginAudit.retentionDays', value: 0 },
    ]);
    expect(seedSettingRows({ 'logs.securityEvents.retentionDays': 30 }, KEY)).toEqual([
      { key: 'logs.securityEvents.retentionDays', value: 30 },
    ]);
    expect(() => seedSettingRows({ 'audit.retentionDays': '1095' }, KEY)).toThrow(/whole number/);
    expect(seedSettingRows({ 'logs.departures.retentionDays': 365 }, KEY)).toEqual([
      { key: 'logs.departures.retentionDays', value: 365 },
    ]);
    expect(() => seedSettingRows({ 'logs.departures.retentionDays': 3651 }, KEY)).toThrow(
      /0 to 3650/,
    );
  });

  it('writes every mapped seed config secret only under its Enc key', () => {
    const input = Object.fromEntries(
      Object.keys(SEED_ENCRYPTED_KEY_MAP).map((key) => [key, `plain-${key}`]),
    );
    const rows = seedSettingRows(mapSeedSettings(input).settings, KEY);
    expect(rows).toHaveLength(Object.keys(SEED_ENCRYPTED_KEY_MAP).length);
    for (const row of rows) {
      expect(row.key.endsWith('Enc')).toBe(true);
      expect(String(row.value)).not.toContain('plain-');
    }
  });
});

describe('applySeedStationUnitsSetting', () => {
  it('writes the value through the writer', async () => {
    const write = vi.fn(() => Promise.resolve({ ok: true as const }));
    expect(await applySeedStationUnitsSetting(true, write)).toContain('set to true');
    expect(write).toHaveBeenCalledWith(true);
  });

  it('keeps the setting on while stations use units', async () => {
    const write = vi.fn(() =>
      Promise.resolve({ ok: false as const, reason: 'in_use' as const, stationCount: 2 }),
    );
    expect(await applySeedStationUnitsSetting(false, write)).toContain(
      'kept on: 2 stations use units',
    );
  });

  it('refuses a value that is not a boolean, writing nothing', async () => {
    const write = vi.fn(() => Promise.resolve({ ok: true as const }));
    await expect(applySeedStationUnitsSetting('false', write)).rejects.toThrow('use true or false');
    expect(write).not.toHaveBeenCalled();
  });
});

describe('seeded values the settings page would refuse', () => {
  it('never switches reCAPTCHA on, keeps its keys and says where to do it', () => {
    const { settings, warnings } = mapSeedSettings({
      'security.recaptcha.enabled': true,
      'security.recaptcha.siteKey': 'site',
    });
    expect(settings).toEqual({ 'security.recaptcha.siteKey': 'site' });
    expect(warnings.join()).toContain('Settings > Security > reCAPTCHA');
    expect(mapSeedSettings({ 'security.recaptcha.enabled': false }).settings).toEqual({
      'security.recaptcha.enabled': false,
    });
  });

  it('refuses a number outside its range', () => {
    expect(() => seedSettingRows({ 'smtp.port': 99999 }, KEY)).toThrow('Refusing to seed');
    expect(() => seedSettingRows({ 'smtp.port': 587 }, KEY)).not.toThrow();
  });
});

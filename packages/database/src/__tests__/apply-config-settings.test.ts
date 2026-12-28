// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  BOOLEAN_SETTING_KEYS,
  LIST_SETTING_KEYS,
  NUMBER_SETTING_KEYS,
  decryptString,
  encryptString,
} from '@evtivity/lib';
import {
  decryptSettingValue,
  encryptSettingValue,
} from '../../../../scripts/lib/setting-encryption.mjs';
import {
  ApplyConfigSettingsError,
  applyConfigSettings,
  checkIgnoredSettingNames,
  classifyConfigSettings,
  ignoredSettingsMessage,
  typedDeploymentSettingKeys,
} from '../../../../scripts/lib/apply-config-settings.mjs';
import { isDeploymentSetting } from '../../../../scripts/lib/setting-ownership.mjs';
import type { ApplyConfigSettingsSql } from '../../../../scripts/lib/apply-config-settings.mjs';

/** A tagged-template sql that answers every query with one row and keeps the JSON values sent. */
function fakeSql(): { sql: ApplyConfigSettingsSql; json: unknown[] } {
  const json: unknown[] = [];
  const query = (() => Promise.resolve([{ key: 'k' }])) as unknown as ApplyConfigSettingsSql;
  const sql = Object.assign(query, {
    begin: (fn: (tx: ApplyConfigSettingsSql) => Promise<unknown>) => fn(sql),
    json: (value: unknown) => {
      json.push(value);
      return value;
    },
  });
  return { sql, json };
}

describe('setting encryption of the plain node scripts', () => {
  it('writes what @evtivity/lib decrypts and reads what it encrypts', () => {
    const key = 'test-encryption-key-0123456789';
    expect(decryptString(encryptSettingValue('sk_test_1', key), key)).toBe('sk_test_1');
    expect(decryptSettingValue(encryptString('whsec_2', key), key)).toBe('whsec_2');
  });

  it('refuses a ciphertext under another key', () => {
    expect(() =>
      decryptSettingValue(encryptSettingValue('x', 'key-a-123456'), 'key-b-123456'),
    ).toThrow();
  });
});

describe('locks of the settings pages', () => {
  it('takes the lock of the file storage and of the mail server before it writes them', async () => {
    const { sql } = fakeSql();
    const locks: unknown[] = [];
    const tx = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join('').includes('pg_advisory_xact_lock')) locks.push(...values);
        return Promise.resolve([{ key: 'k' }]);
      },
      { json: (value: unknown) => value },
    ) as unknown as ApplyConfigSettingsSql;
    const run = (settings: Record<string, unknown>) =>
      applyConfigSettings(
        Object.assign(sql, { begin: (fn: (t: typeof tx) => unknown) => fn(tx) }),
        {
          settings,
          encryptionKey: 'key',
        },
      );
    await run({ 's3.bucket': 'files', 'smtp.passwordEnc': 'pw' });
    expect(locks).toEqual(['evtivity:settings:s3.', 'evtivity:settings:smtp.']);
    locks.length = 0;
    await run({ 'guest.startsPerIpPerHour': 5 });
    expect(locks).toEqual([]);
  });
});

describe('deployment values classification', () => {
  it('applies deployment keys, ignores the rest and skips empty values', () => {
    const { apply, ignored } = classifyConfigSettings({
      'company.name': 'Acme',
      's3.bucket': 'files',
      'security.mfa.required': 'all',
      'stripe.secretKeyEnc': 'sk',
      'company.street': '',
      's3.region': null,
      'ocpp.heartbeatInterval': 900,
    });
    expect(apply).toEqual([
      ['s3.bucket', 'files'],
      ['stripe.secretKeyEnc', 'sk'],
    ]);
    expect(ignored).toEqual(['company.name', 'ocpp.heartbeatInterval', 'security.mfa.required']);
  });

  // An SSO certificate or a server managed secret in
  // deployment values would skip the fresh proof, the notice and the audit.
  it('ignores sso.certEnc, server managed and unlisted secrets', () => {
    const { apply, ignored } = classifyConfigSettings({
      'sso.certEnc': 'attacker cert',
      'pnc.local.caEnc': 'ca',
      'notifications.webhookSigningSecretEnc': 'secret',
      'smtp.passwordEnc': 'pw',
    });
    expect(apply).toEqual([['smtp.passwordEnc', 'pw']]);
    expect(ignored).toEqual([
      'notifications.webhookSigningSecretEnc',
      'pnc.local.caEnc',
      'sso.certEnc',
    ]);
  });

  it('names the ignored keys and never a value', () => {
    const message = ignoredSettingsMessage(['company.name', 'ocpp.heartbeatInterval']);
    expect(message).toBe(
      'Ignored 2 settings set in deployment values: company.name, ocpp.heartbeatInterval. ' +
        'Set them in the CSMS Settings; deployment values stop accepting them in v0.2.0.',
    );
  });
});

describe('ignored setting names from the chart or the CDK', () => {
  it('accepts a list of setting names', () => {
    expect(checkIgnoredSettingNames(['company.name', 'sensitive.twilioAccountSid'])).toEqual([
      'company.name',
      'sensitive.twilioAccountSid',
    ]);
    expect(checkIgnoredSettingNames([])).toEqual([]);
  });

  it('refuses anything but a list of names, without quoting the input', () => {
    for (const input of [
      { 'company.name': 'Acme' },
      'company.name',
      [42],
      ['company.name=Secret Co'],
      ['sk_live abc'],
      [''],
    ]) {
      expect(() => checkIgnoredSettingNames(input)).toThrow(ApplyConfigSettingsError);
    }
    expect(() => checkIgnoredSettingNames(['x=Secret Co'])).toThrow(
      'The ignored settings must be a JSON list of setting names',
    );
  });

  it('records the given names with the classified ones, sorted, once each, never an applied key', async () => {
    const { sql, json } = fakeSql();
    const result = await applyConfigSettings(sql, {
      settings: { 's3.bucket': 'files', 'security.mfa.required': 'all' },
      ignoredNames: ['company.name', 'security.mfa.required', 's3.bucket'],
      encryptionKey: undefined,
      now: new Date('2026-12-04T10:00:00.000Z'),
    });
    expect(result.appliedKeys).toEqual(['s3.bucket']);
    expect(result.ignoredKeys).toEqual(['company.name', 'security.mfa.required']);
    expect(json.at(-1)).toEqual({
      appliedAt: '2026-12-04T10:00:00.000Z',
      appliedKeys: ['s3.bucket'],
      ignoredKeys: ['company.name', 'security.mfa.required'],
    });
  });

  it('refuses names that are not a list before writing anything', async () => {
    const { sql, json } = fakeSql();
    await expect(
      applyConfigSettings(sql, {
        settings: { 's3.bucket': 'files' },
        ignoredNames: ['company.name=Acme'],
        encryptionKey: undefined,
      }),
    ).rejects.toThrow(ApplyConfigSettingsError);
    expect(json).toEqual([]);
  });
});

describe('typed deployment settings', () => {
  it('know every deployment setting that is no text', () => {
    const typed = [
      ...[...BOOLEAN_SETTING_KEYS].map((key) => [key, 'boolean']),
      ...[...NUMBER_SETTING_KEYS].map((key) => [key, 'number']),
      ...[...LIST_SETTING_KEYS].map((key) => [key, 'list']),
    ].filter(([key]) => isDeploymentSetting(key ?? ''));
    expect(Object.fromEntries(typedDeploymentSettingKeys())).toEqual(Object.fromEntries(typed));
  });

  it('are stored as text when an unquoted number is given for a text setting', async () => {
    const { sql, json } = fakeSql();
    await applyConfigSettings(sql, {
      settings: { 's3.bucket': 2024 },
      encryptionKey: undefined,
    });
    expect(json.slice(0, -1)).toEqual(['2024']);
  });

  it('are stored in their type when the values pass them as text', async () => {
    const { sql, json } = fakeSql();
    await applyConfigSettings(sql, {
      settings: {
        's3.forcePathStyle': 'true',
        'guest.startsPerIpPerHour': '20',
        'mobile.app.urlSchemes': '["acme"]',
        's3.bucket': '2024',
        'system.updateCheckEnabled': 'no',
      },
      encryptionKey: undefined,
    });
    expect(json.slice(0, -1)).toEqual([20, ['acme'], '2024', true, 'no']);
  });
});

describe('a new reCAPTCHA Secret Key from deployment values', () => {
  /** A database whose stored secret is `stored` and where reCAPTCHA is on. */
  function recaptchaSql(stored: string): { sql: ApplyConfigSettingsSql; statements: string[] } {
    const statements: string[] = [];
    const query = ((strings: TemplateStringsArray) => {
      const text = strings.join('?').replace(/\s+/g, ' ').trim();
      statements.push(text);
      return Promise.resolve(
        text.startsWith('SELECT value') ? [{ value: stored }] : [{ key: 'k' }],
      );
    }) as unknown as ApplyConfigSettingsSql;
    const sql = Object.assign(query, {
      begin: (fn: (tx: ApplyConfigSettingsSql) => Promise<unknown>) => fn(sql),
      json: (value: unknown) => value,
    });
    return { sql, statements };
  }
  const KEY = 'test-encryption-key-0123456789';
  const settings = { 'security.recaptcha.secretKeyEnc': 'new-secret' };

  it('switches reCAPTCHA off, since nobody checked the pair', async () => {
    const { sql, statements } = recaptchaSql(encryptString('old-secret', KEY));
    const result = await applyConfigSettings(sql, { settings, encryptionKey: KEY });
    expect(result.recaptchaSwitchedOff).toBe(true);
    expect(statements.some((s) => s.includes("'security.recaptcha.enabled'"))).toBe(true);
  });

  it('leaves it alone when the same key comes again', async () => {
    const { sql } = recaptchaSql(encryptString('new-secret', KEY));
    const result = await applyConfigSettings(sql, { settings, encryptionKey: KEY });
    expect(result.recaptchaSwitchedOff).toBe(false);
  });
});

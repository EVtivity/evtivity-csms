// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Security case 267: a setting with a dedicated route (its own permission,
// proof and range checks) is never read or written through the generic
// /v1/settings routes, or the dedicated route's guards are bypassed.

import { describe, expect, it } from 'vitest';
import { PAYMENT_TERMINAL_SETTING_KEY_LIST, SIM_SETTING_KEY_LIST } from '@evtivity/lib';
import { isDedicatedRouteSetting, isStorageSettingKey } from '../routes/settings.js';

/** Every key prefix that has a dedicated route, with that route. */
const DEDICATED_PREFIXES: Readonly<Record<string, string>> = {
  'sso.': '/v1/sso/settings',
  'security.': '/v1/security/*',
  'sim.': '/v1/settings/sim-providers',
  'paymentTerminals.': '/v1/settings/payment-terminals',
};

describe('dedicated-route settings', () => {
  it('refuses every key of every prefix that has its own route, secrets included', () => {
    const keys = [
      ...PAYMENT_TERMINAL_SETTING_KEY_LIST,
      ...SIM_SETTING_KEY_LIST,
      'sso.certEnc',
      'security.recaptcha.secretKeyEnc',
    ];
    for (const key of keys) {
      const prefix = Object.keys(DEDICATED_PREFIXES).find((p) => key.startsWith(p));
      expect(prefix, key).toBeDefined();
      expect(isDedicatedRouteSetting(key), key).toBe(true);
    }
  });

  it('refuses every payment terminal account key, an unknown one included', () => {
    for (const key of PAYMENT_TERMINAL_SETTING_KEY_LIST) {
      expect(isDedicatedRouteSetting(key)).toBe(true);
    }
    expect(isDedicatedRouteSetting('paymentTerminals.idtech.baseUrl')).toBe(true);
    expect(PAYMENT_TERMINAL_SETTING_KEY_LIST.filter((k) => k.endsWith('Enc'))).toHaveLength(3);
  });

  it('refuses the removed legal content keys: the texts are published through /v1/legal-documents', () => {
    for (const key of [
      'content.termsOfService.en',
      'content.privacyPolicy.zh-TW',
      'content.anyOther',
    ]) {
      expect(isDedicatedRouteSetting(key), key).toBe(true);
    }
  });

  it('keeps general settings on the generic routes', () => {
    expect(isDedicatedRouteSetting('company.name')).toBe(false);
    expect(isDedicatedRouteSetting('payments.provider')).toBe(false);
    expect(isStorageSettingKey('company.name')).toBe(false);
  });

  it('keeps every storage key off the generic key routes (AZ50-L1, AZ50-I3)', () => {
    for (const key of [
      's3.provider',
      's3.endpoint',
      's3.forcePathStyle',
      's3.allowedPrivateHosts',
      's3.bucket',
      's3.region',
      's3.accessKeyIdEnc',
      's3.secretAccessKeyEnc',
      's3.anyFutureKey',
    ]) {
      expect(isStorageSettingKey(key), key).toBe(true);
    }
  });
});

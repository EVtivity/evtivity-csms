// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { isWellFormedSettingKey } from '@evtivity/lib';
import {
  migrationSettingKeys,
  seedConfigDefaultKeys,
  seedDefaultSettingKeys,
} from './helpers/migration-setting-keys.js';

describe('settings key names', () => {
  it('accepts domain.preference keys and refuses the others', () => {
    for (const key of [
      'company.name',
      'ocpp.cellular.dc.meterValueInterval',
      'sim.1nce.clientId',
      'stripe.secretKeyEnc',
      'company.qrCodeIcon',
    ]) {
      expect(isWellFormedSettingKey(key), key).toBe(true);
    }
    for (const key of [
      'qr_code_icon',
      'ocpp.heartbeat_interval',
      'company',
      'Company.name',
      'a.b.c.d.e',
      'content.privacyPolicy.zh-TW',
    ]) {
      expect(isWellFormedSettingKey(key), key).toBe(false);
    }
  });

  it('every key the migrations keep is well formed', () => {
    const { inserted, removed } = migrationSettingKeys();
    // The scan finds the keys of the shipped files, DO blocks included.
    expect(inserted.get('company.name')).toBe('0001_seed_defaults.sql');
    expect(inserted.has('stationUnits.enabled')).toBe(true);
    expect(removed.has('ocpp.heartbeat_interval')).toBe(true);
    const bad = [...inserted]
      .filter(([key]) => !removed.has(key) && !isWellFormedSettingKey(key))
      .map(([key, file]) => `${key} (${file})`);
    expect(bad).toEqual([]);
  });

  it('every seed default key is well formed', () => {
    const keys = [...seedDefaultSettingKeys(), ...seedConfigDefaultKeys()];
    expect(keys.length).toBeGreaterThan(200);
    expect(keys.filter((key) => !isWellFormedSettingKey(key))).toEqual([]);
  });
});

// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  isOperationalSettingKey,
  normalizeOperationalSetting,
  operationalSettingError,
} from '../lib/operational-settings.js';

describe('operational settings', () => {
  it('names only its five keys', () => {
    for (const key of [
      'ocpp.offlineCommandTtlHours',
      'maintenance.defaultMessageTemplate',
      'portal.registrationEnabled',
      'smartCharging.iso15118Enabled',
      'smartCharging.defaultMaxPowerW',
    ]) {
      expect(isOperationalSettingKey(key), key).toBe(true);
    }
    expect(isOperationalSettingKey('ocpp.connectionTimeout')).toBe(false);
    expect(isOperationalSettingKey('constructor')).toBe(false);
  });

  it('stores a boolean switch only as a boolean', () => {
    expect(normalizeOperationalSetting('portal.registrationEnabled', false)).toEqual({
      value: false,
    });
    expect(normalizeOperationalSetting('smartCharging.iso15118Enabled', 'true')).toBeNull();
    expect(operationalSettingError('portal.registrationEnabled')).toBe(
      'portal.registrationEnabled must be true or false',
    );
  });

  it('stores whole numbers within their range', () => {
    const key = 'ocpp.offlineCommandTtlHours';
    expect(normalizeOperationalSetting(key, 1)).toEqual({ value: 1 });
    expect(normalizeOperationalSetting(key, 8760)).toEqual({ value: 8760 });
    expect(normalizeOperationalSetting(key, 0)).toBeNull();
    expect(normalizeOperationalSetting(key, 8761)).toBeNull();
    expect(normalizeOperationalSetting(key, 2.5)).toBeNull();
    expect(normalizeOperationalSetting('smartCharging.defaultMaxPowerW', 10_000_001)).toBeNull();
    expect(operationalSettingError(key)).toBe(`${key} must be a whole number from 1 to 8760`);
  });

  it.each([
    'system.listPageSize.desktop',
    'system.listPageSize.tablet',
    'system.listPageSize.mobile',
  ])('stores the list page size %s as a whole number from 5 to 100', (key) => {
    expect(isOperationalSettingKey(key)).toBe(true);
    expect(normalizeOperationalSetting(key, 5)).toEqual({ value: 5 });
    expect(normalizeOperationalSetting(key, 100)).toEqual({ value: 100 });
    expect(normalizeOperationalSetting(key, 4)).toBeNull();
    expect(normalizeOperationalSetting(key, 101)).toBeNull();
    expect(normalizeOperationalSetting(key, 12.5)).toBeNull();
    expect(normalizeOperationalSetting(key, '20')).toBeNull();
    expect(operationalSettingError(key)).toBe(`${key} must be a whole number from 5 to 100`);
  });

  it('stores a maintenance message template with plain placeholders only', () => {
    const key = 'maintenance.defaultMessageTemplate';
    const ok = 'Closed until {{endTime}}. {{#if reason}}{{reason}}{{/if}}';
    expect(normalizeOperationalSetting(key, ok)).toEqual({ value: ok });
    expect(normalizeOperationalSetting(key, '')).toBeNull();
    expect(normalizeOperationalSetting(key, '   ')).toBeNull();
    expect(normalizeOperationalSetting(key, '{{#each items}}x{{/each}}')).toBeNull();
    expect(normalizeOperationalSetting(key, '{{unclosed')).toBeNull();
    expect(normalizeOperationalSetting(key, 'x'.repeat(2001))).toBeNull();
    expect(normalizeOperationalSetting(key, 5)).toBeNull();
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NUMBER_SETTING_KEYS } from '../setting-value-types.js';
import {
  numberProblem,
  numberSettingError,
  numberSettingRule,
  parseNumberText,
  readNumberSetting,
  requireNumberSettingRule,
} from '../number-settings.js';
import { checkedTextSetting } from '../text-settings.js';

const seeded = (
  JSON.parse(
    readFileSync(new URL('../../../database/seed.config.default.json', import.meta.url), 'utf8'),
  ) as { settings: Record<string, unknown> }
).settings;
const TEXT_NUMBERS = Object.keys(seeded).filter((key) =>
  /^(sustainability\.|googleMaps\.default)/.test(key),
);

describe('number settings', () => {
  it('has a rule for every number setting, and its default and seeded value pass it', () => {
    const keys = [...NUMBER_SETTING_KEYS, ...TEXT_NUMBERS];
    expect(TEXT_NUMBERS).toHaveLength(7);
    expect(keys.filter((key) => numberSettingRule(key) == null)).toEqual([]);
    for (const key of keys) {
      const rule = requireNumberSettingRule(key);
      if (rule.default != null) expect(numberProblem(rule, rule.default), key).toBeNull();
      const value = seeded[key];
      if (value === '') continue;
      expect(numberProblem(rule, parseNumberText(String(value))), key).toBeNull();
    }
  });

  it('has none for another key', () => {
    expect(numberSettingRule('company.zip')).toBeNull();
    expect(numberSettingRule('ocpp.sampledMeasurands')).toBeNull();
    expect(numberSettingRule('security.session.toString')).toBeNull();
    expect(() => requireNumberSettingRule('company.zip')).toThrow('company.zip');
  });

  it('names what is wrong and never changes a value', () => {
    const guest = requireNumberSettingRule('guest.startsPerIpPerHour');
    expect(numberProblem(guest, 0)).toBeNull();
    expect(numberProblem(guest, parseNumberText(''))).toBe('number');
    expect(numberProblem(guest, null)).toBe('number');
    expect(numberProblem(guest, 0.5)).toBe('whole');
    expect(numberProblem(guest, -1)).toBe('min');
    expect(numberProblem(guest, 10_001)).toBe('max');
    expect(numberProblem(requireNumberSettingRule('googleMaps.defaultLat'), 200)).toBe('max');
    expect(numberProblem(requireNumberSettingRule('security.recaptcha.threshold'), 7)).toBe('max');
  });

  it('takes 0 beside the range where it means off', () => {
    const history = requireNumberSettingRule('logs.securityEvents.retentionDays');
    expect(numberProblem(history, 0)).toBeNull();
    expect(numberProblem(history, 5)).toBe('min');
    expect(numberSettingError('logs.securityEvents.retentionDays', history)).toBe(
      'logs.securityEvents.retentionDays must be 0 or a whole number from 30 to 3650',
    );
    expect(numberProblem(requireNumberSettingRule('ocpp.clockAlignedInterval'), 0)).toBeNull();
    expect(numberProblem(requireNumberSettingRule('ocpp.heartbeatInterval'), 0)).toBe('min');
  });

  it('reads a stored number or its text, and the default for anything else', () => {
    const key = 'sustainability.gridEmissionFactor';
    expect(readNumberSetting(key, 0)).toBe(0);
    expect(readNumberSetting(key, '0.25')).toBe(0.25);
    for (const bad of [undefined, '', 'x', -5, 99_999_999_999]) {
      expect(readNumberSetting(key, bad)).toBe(0.386);
    }
  });
});

describe('text settings with a form', () => {
  it('takes a Google Analytics measurement ID or nothing', () => {
    const { valid } = checkedTextSetting('marketing.gtagPortal') ?? { valid: () => false };
    for (const good of ['', 'G-ABC123DEF4']) {
      expect(valid(good), good).toBe(true);
    }
    // IDs of other Google products are refused too (security case 899).
    for (const bad of ['hello', 'G-', '"><script>', 'g-abc123', 'AW-123456789', 'UA-12345-1']) {
      expect(valid(bad), bad).toBe(false);
    }
  });

  it('takes a Sentry DSN or nothing', () => {
    const { valid } = checkedTextSetting('sentry.dsn') ?? { valid: () => false };
    expect(valid('')).toBe(true);
    expect(valid('https://abc123@o1.ingest.sentry.io/42')).toBe(true);
    expect(valid('https://sentry.example.com/42')).toBe(false);
    expect(valid('nonsense')).toBe(false);
  });

  it('knows no other key', () => {
    expect(checkedTextSetting('company.name')).toBeNull();
  });
});

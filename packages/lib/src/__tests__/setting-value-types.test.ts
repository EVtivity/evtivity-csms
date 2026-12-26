// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BOOLEAN_SETTING_KEYS,
  LIST_SETTING_KEYS,
  NUMBER_SETTING_KEYS,
  TEXT_SETTING_KEYS,
  settingText,
  typedSettingValue,
} from '../setting-value-types.js';

const defaults = (
  JSON.parse(
    readFileSync(new URL('../../../database/seed.config.default.json', import.meta.url), 'utf8'),
  ) as { settings: Record<string, unknown> }
).settings;

/** Number settings whose default is empty text (off). */
const OFF_BY_DEFAULT = ['sim.signal.alertBelowDbm'];

/** Their readers take a text or a number. */
const TEXT_OR_NUMBER = /^(sustainability\.|googleMaps\.default)/;

const keysOf = (match: (value: unknown) => boolean): string[] =>
  Object.keys(defaults)
    .filter((key) => match(defaults[key]))
    .sort();

describe('setting value types', () => {
  it('lists the type of every default setting', () => {
    expect([...BOOLEAN_SETTING_KEYS].sort()).toEqual(keysOf((v) => typeof v === 'boolean'));
    expect([...NUMBER_SETTING_KEYS].sort()).toEqual(
      [...keysOf((v) => typeof v === 'number'), ...OFF_BY_DEFAULT].sort(),
    );
    expect([...LIST_SETTING_KEYS].sort()).toEqual(keysOf((v) => Array.isArray(v)));
    expect([...TEXT_SETTING_KEYS].sort()).toEqual(
      keysOf((v) => typeof v === 'string').filter(
        (key) => !OFF_BY_DEFAULT.includes(key) && !TEXT_OR_NUMBER.test(key),
      ),
    );
  });

  it('keeps every default setting as it is', () => {
    for (const [key, value] of Object.entries(defaults)) {
      expect(typedSettingValue(key, value), key).toBe(value);
    }
  });

  it('turns text into the value a switch, number or list setting holds', () => {
    expect(typedSettingValue('reservation.enabled', 'false')).toBe(false);
    expect(typedSettingValue('reservation.enabled', ' true ')).toBe(true);
    expect(typedSettingValue('smtp.port', '587')).toBe(587);
    expect(typedSettingValue('sim.signal.goodDbm', '-65')).toBe(-65);
    expect(typedSettingValue('simulated.randomFailureRate', '0.2')).toBe(0.2);
    expect(typedSettingValue('mobile.app.urlSchemes', '["evtivity"]')).toEqual(['evtivity']);
  });

  it('leaves text that spells no value of the type', () => {
    expect(typedSettingValue('reservation.enabled', 'yes')).toBe('yes');
    expect(typedSettingValue('smtp.port', '')).toBe('');
    expect(typedSettingValue('smtp.port', '0587')).toBe('0587');
    expect(typedSettingValue('mobile.app.urlSchemes', '{"a":1}')).toBe('{"a":1}');
    expect(typedSettingValue('mobile.app.urlSchemes', '[')).toBe('[');
  });

  it('never touches a text setting', () => {
    for (const text of ['20212345678', '01067', '80331', 'true', 'null', '1e5', '"x"', '[]']) {
      expect(typedSettingValue('company.taxNumber', text)).toBe(text);
      expect(typedSettingValue('company.zip', text)).toBe(text);
    }
    expect(typedSettingValue('sustainability.avgMpg', '25.4')).toBe('25.4');
  });

  it('stores a number of a text setting as its text, and reads both', () => {
    expect(typedSettingValue('company.zip', 94105)).toBe('94105');
    expect(typedSettingValue('company.name', 1890)).toBe('1890');
    expect(typedSettingValue('sustainability.avgMpg', 25.4)).toBe(25.4);
    expect(typedSettingValue('some.otherKey', 42)).toBe(42);
    expect([94105, '01067', true, null].map(settingText)).toEqual(['94105', '01067', null, null]);
  });
});

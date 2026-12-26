// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { formatSettingValue, hasSettingLabel, settingLabel } from '../setting-labels';

const t = ((key: string) => `label of ${key}`) as never;

describe('settingLabel', () => {
  it('names a setting as its page does, and keeps the key of one without a label', () => {
    expect(settingLabel('company.supportPhone', t)).toBe('label of settings.companySupportPhone');
    expect(settingLabel('s3.forcePathStyle', t)).toBe('label of settings.storage.pathStyle');
    expect(settingLabel('ai.maxToolCallsPerTurn', t)).toBe('ai.maxToolCallsPerTurn');
    expect(hasSettingLabel('ai.maxToolCallsPerTurn')).toBe(false);
  });
});

describe('formatSettingValue', () => {
  it('shows an amount of money as money, and other values as they are stored', () => {
    expect(formatSettingValue(700, 'USD')).toBe('$7.00');
    expect(formatSettingValue(700, null)).toBe('700');
    expect(formatSettingValue(null, 'USD')).toBe('∅');
    expect(formatSettingValue('x', null)).toBe('x');
  });
});

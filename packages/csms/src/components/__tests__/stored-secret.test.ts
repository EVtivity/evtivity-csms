// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  isHiddenSecret,
  secretChange,
  secretField,
  settingSecret,
} from '../settings/stored-secret';

const SHOWN = { value: 'stored', configured: true };
const HIDDEN = { value: null, configured: true };
const UNSET = { value: null, configured: false };

describe('isHiddenSecret', () => {
  it('is true only for a stored value the GET did not return', () => {
    expect(isHiddenSecret(HIDDEN)).toBe(true);
    expect(isHiddenSecret(SHOWN)).toBe(false);
    expect(isHiddenSecret(UNSET)).toBe(false);
  });
});

describe('secretChange', () => {
  it('sends a shown secret only when it changed, and an emptied one as a clear', () => {
    expect(secretChange('stored', SHOWN, false, 'stored')).toBeUndefined();
    expect(secretChange(' new ', SHOWN, false, 'stored')).toBe('new');
    expect(secretChange('', SHOWN, false, 'stored')).toBe('');
  });

  it('never sends a shown secret the user did not edit, after another user rotated it', () => {
    const rotated = { value: 'rotated', configured: true };
    expect(secretChange('stored', rotated, false, 'stored')).toBeUndefined();
    expect(secretChange('typed', rotated, false, 'stored')).toBe('typed');
  });

  it('keeps a hidden secret when the field is empty, unless it is removed', () => {
    expect(secretChange('', HIDDEN, false, '')).toBeUndefined();
    expect(secretChange('  ', HIDDEN, false, '')).toBeUndefined();
    expect(secretChange('', HIDDEN, true, '')).toBe('');
    expect(secretChange('new', HIDDEN, false, '')).toBe('new');
  });

  it('sends a value typed for an unset secret', () => {
    expect(secretChange('', UNSET, false, '')).toBeUndefined();
    expect(secretChange('new', UNSET, false, '')).toBe('new');
  });
});

// Security case 759: the settings GET returns `<key>Enc: null` and `<key>Configured`.
describe('settingSecret', () => {
  it('reads the Configured flag of an *Enc key, never its value', () => {
    expect(
      settingSecret(
        { 'smtp.passwordEnc': 'leaked', 'smtp.passwordConfigured': true },
        'smtp.passwordEnc',
      ),
    ).toEqual({ value: null, configured: true });
    expect(settingSecret({ 'smtp.passwordEnc': 'leaked' }, 'smtp.passwordEnc')).toEqual({
      value: null,
      configured: false,
    });
    expect(settingSecret(undefined, 'ftp.passwordEnc')).toEqual({
      value: null,
      configured: false,
    });
  });
});

describe('secretField', () => {
  it('adds the field only when there is a value to send', () => {
    expect(secretField('password', 'new')).toEqual({ password: 'new' });
    expect(secretField('password', '')).toEqual({ password: '' });
    expect(secretField('password', undefined)).toEqual({});
  });
});

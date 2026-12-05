// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  canonicalPhone,
  formatPhoneAsTyped,
  formatPhoneForField,
  phoneForCountry,
} from '../phone.js';

describe('canonicalPhone', () => {
  it('gives every spelling of one number the same E.164 form', () => {
    for (const input of [
      '+1 201 555 0123',
      '+1 (201) 555-0123',
      '+12015550123',
      '2015550123',
      '1-201-555-0123',
      ' (201) 555.0123 ',
    ]) {
      expect(canonicalPhone(input)).toBe('+12015550123');
    }
    expect(canonicalPhone('+49 151 23456789')).toBe('+4915123456789');
  });

  it('refuses what is not a valid number', () => {
    for (const input of [
      '',
      '   ',
      '(555) 0100',
      '555-0100',
      '+1 555 0100',
      'call me',
      '+999 123',
    ]) {
      expect(canonicalPhone(input)).toBeNull();
    }
  });
});

describe('phoneForCountry', () => {
  it('gives a national number the company country code', () => {
    expect(phoneForCountry('(201) 555-0123', 'US')).toBe('+12015550123');
    expect(phoneForCountry('030 1234567', 'DE')).toBe('+49301234567');
    expect(phoneForCountry('0151 23456789', 'de')).toBe('+4915123456789');
    expect(phoneForCountry('020 7946 0958', 'GB')).toBe('+442079460958');
  });

  it('keeps a number that carries its country code', () => {
    expect(phoneForCountry('+44 20 7946 0958', 'DE')).toBe('+442079460958');
    expect(phoneForCountry('0044 20 7946 0958', 'US')).toBe('+442079460958');
  });

  it('reads a national number as North American without a company country', () => {
    expect(phoneForCountry('201 555 0123', null)).toBe('+12015550123');
    expect(phoneForCountry('201 555 0123', 'Narnia')).toBe('+12015550123');
  });

  it('refuses an invalid number', () => {
    expect(phoneForCountry('123-123-1231', 'US')).toBeNull();
    expect(phoneForCountry('12', 'DE')).toBeNull();
    expect(phoneForCountry('  ', 'DE')).toBeNull();
  });
});

describe('phone field formatting', () => {
  it('groups a national number the way the company country writes it while typing', () => {
    expect(formatPhoneAsTyped('2015550123', 'US')).toBe('(201) 555-0123');
    expect(formatPhoneAsTyped('015123456789', 'DE')).toBe('01512 3456789');
    expect(formatPhoneAsTyped('02079460958', 'GB')).toBe('020 7946 0958');
    expect(formatPhoneAsTyped('+442079460958', 'US')).toBe('+44 20 7946 0958');
  });

  it('shows a valid number with its country code once the field is left', () => {
    expect(formatPhoneForField('2015550123', 'US')).toBe('+1 201 555 0123');
    expect(formatPhoneForField('030 1234567', 'DE')).toBe('+49 30 1234567');
    expect(formatPhoneForField('020 7946 0958', 'GB')).toBe('+44 20 7946 0958');
    expect(formatPhoneForField('+49 30 1234567', 'GB')).toBe('+49 30 1234567');
    // An invalid number stays as typed, so its field error names it.
    expect(formatPhoneForField('123-123-1231', 'US')).toBe('123-123-1231');
  });
});

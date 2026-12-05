// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { isValidAbn, vatIdFormatProblem } from '../vat-id-format.js';

describe('VAT ID format per country (OD-20, review I2)', () => {
  it.each([
    ['DE123456789', 'Germany'],
    ['de 123 456 789', null],
    ['ATU12345678', null],
    ['FR40303265045', 'FR'],
    ['NL123456789B01', null],
    ['EL123456789', 'Greece'],
    ['ESX1234567X', null],
    ['IE1234567WA', null],
    ['SE123456789001', null],
    ['GB123456789', 'United Kingdom'],
    ['XI123456789', null],
    ['51 824 753 556', 'Australia'],
    ['CHE-123.456.789 MWST', 'Switzerland'],
    ['12-3456789', 'US'],
  ])('accepts %j (billing country %j)', (value, country) => {
    expect(vatIdFormatProblem(value, country)).toBeNull();
  });

  it.each([
    ['DE12345678', null, 'DE'],
    ['DE1234567890', null, 'DE'],
    ['ATU1234567', null, 'AT'],
    ['FR4030326504', null, 'FR'],
    ['NL123456789A01', null, 'NL'],
    ['GB12345', null, 'GB'],
    ['51 824 753 557', 'Australia', 'AU'],
    ['1234', 'AU', 'AU'],
  ])('refuses %j (billing country %j) for %s', (value, country, expected) => {
    expect(vatIdFormatProblem(value, country)).toEqual({ country: expected });
  });

  // Security review PP-L1: the prefix names the country the VAT ID belongs to.
  it.each([
    ['FR40303265045', 'DE', 'FR', 'DE'],
    ['DE123456789', 'France', 'DE', 'FR'],
    ['EL123456789', 'DE', 'EL', 'DE'],
    ['GB123456789', 'IE', 'GB', 'IE'],
  ])(
    'refuses %j with billing country %j (prefix of another country)',
    (value, country, prefix, billing) => {
      expect(vatIdFormatProblem(value, country)).toEqual({
        country: prefix,
        billingCountry: billing,
      });
    },
  );

  it.each([
    ['EL123456789', 'GR'],
    ['XI123456789', 'GB'],
    ['GB123456789', 'GBR'],
    ['DE123456789', 'DEU'],
    ['DE123456789', 'Atlantis'],
  ])('accepts %j with billing country %j (prefix matches or country unknown)', (value, country) => {
    expect(vatIdFormatProblem(value, country)).toBeNull();
  });

  it('checks the ABN checksum', () => {
    expect(isValidAbn('51824753556')).toBe(true);
    expect(isValidAbn('AU51824753556')).toBe(true);
    expect(isValidAbn('51824753557')).toBe(false);
  });
});

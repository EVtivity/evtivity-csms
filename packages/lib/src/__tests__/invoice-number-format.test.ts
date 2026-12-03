// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  formatInvoiceAmount,
  formatInvoiceNumber,
  formatInvoiceNumberUpTo,
} from '../invoice-number-format.js';

const NBSP = ' ';

describe('invoice number format', () => {
  it('keeps the language format', () => {
    expect(formatInvoiceAmount(123456, 'EUR', 'en', 'language')).toBe('€1,234.56');
    expect(formatInvoiceAmount(123456, 'EUR', 'de', 'language')).toBe(`1.234,56${NBSP}€`);
    expect(formatInvoiceAmount(123456, 'USD', 'en', 'language')).toBe('$1,234.56');
  });

  it.each([
    ['dotComma', '1.234,56'],
    ['commaDot', '1,234.56'],
    ['spaceComma', `1${NBSP}234,56`],
    ['apostropheDot', "1'234.56"],
  ] as const)('%s replaces only the group and decimal characters', (format, number) => {
    expect(formatInvoiceAmount(123456, 'EUR', 'en', format)).toBe(`€${number}`);
    expect(formatInvoiceAmount(123456, 'EUR', 'de', format)).toBe(`${number}${NBSP}€`);
    expect(formatInvoiceAmount(123456, 'USD', 'en', format)).toBe(`$${number}`);
  });

  it('formats negative amounts and zero', () => {
    expect(formatInvoiceAmount(-123456, 'EUR', 'de', 'commaDot')).toBe(`-1,234.56${NBSP}€`);
    expect(formatInvoiceAmount(-5, 'EUR', 'en', 'language')).toBe('-€0.05');
    expect(formatInvoiceAmount(0, 'EUR', 'en', 'dotComma')).toBe('€0,00');
  });

  it('uses the currency fraction digits (0 for JPY, 3 for KWD)', () => {
    expect(formatInvoiceAmount(123400, 'JPY', 'en', 'dotComma')).toBe('¥1.234');
    expect(formatInvoiceAmount(123456, 'KWD', 'en', 'commaDot')).toMatch(/1,234\.560$/);
  });

  it('falls back to the plain code for a currency that is not ISO 4217', () => {
    expect(formatInvoiceAmount(123456, 'xx1', 'en', 'dotComma')).toBe('XX1 1.234,56');
  });

  it('formats kWh, quantities and tax rates with the same punctuation', () => {
    expect(formatInvoiceNumber(12345.678, 2, 'en', 'dotComma')).toBe('12.345,68');
    expect(formatInvoiceNumber(12345.678, 2, 'de', 'commaDot')).toBe('12,345.68');
    expect(formatInvoiceNumber(5, 0, 'en', 'spaceComma')).toBe('5');
    expect(formatInvoiceNumberUpTo(7.7, 2, 'en', 'dotComma')).toBe('7,7');
    expect(formatInvoiceNumberUpTo(19, 2, 'de', 'language')).toBe('19');
  });

  it('never prints U+202F, which Helvetica cannot draw', () => {
    for (const format of ['language', 'spaceComma'] as const) {
      expect(formatInvoiceAmount(123456789, 'EUR', 'es', format)).not.toContain(' ');
    }
  });
});

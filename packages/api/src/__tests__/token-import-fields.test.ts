// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { importedValue, parseImportExpiry, parseImportStatus } from '../lib/token-import-fields.js';

const at = (value: string, zone = 'America/Los_Angeles') =>
  parseImportExpiry(value, zone)?.toISOString() ?? null;

describe('parseImportExpiry', () => {
  it('keeps an RFID card valid until the end of a day in the company time zone', () => {
    const end = parseImportExpiry('2027-12-31', 'America/Los_Angeles')?.getTime() ?? 0;
    // Midnight after the day in Los Angeles is 08:00 UTC.
    const midnight = Date.parse('2028-01-01T08:00:00Z');
    expect(end).toBeGreaterThan(midnight - 60_000);
    expect(end).toBeLessThanOrEqual(midnight);
  });

  it('reads a time without an offset in the company time zone', () => {
    expect(at('2027-12-31T18:00')).toBe('2028-01-01T02:00:00.000Z');
    expect(at('2027-12-31 18:00:30')).toBe('2028-01-01T02:00:30.000Z');
  });

  it('keeps a time with an offset, as the export writes it', () => {
    expect(at('2027-06-01T00:00:00.000Z')).toBe('2027-06-01T00:00:00.000Z');
    expect(at('2027-06-01T00:00:00+02:00')).toBe('2027-05-31T22:00:00.000Z');
  });

  it.each(['2027-02-30', '2027-02-30T10:00Z', '31.12.2027', '12/31/2027', '2027', 'never', '-1'])(
    'refuses %s',
    (value) => {
      expect(at(value)).toBeNull();
    },
  );
});

describe('parseImportStatus', () => {
  it.each([
    ['true', true],
    [' TRUE ', true],
    ['', true],
    [undefined, true],
    [true, true],
    ['False', false],
    [false, false],
  ])('reads %s', (value, expected) => {
    expect(parseImportStatus(value)).toBe(expected);
  });

  it.each(['no', 'inactive', 'blocked', '0', '-1'])('refuses %s', (value) => {
    expect(parseImportStatus(value)).toBeNull();
  });
});

describe('importedValue', () => {
  it('shortens a long value', () => {
    expect(importedValue(' x ')).toBe('"x"');
    expect(importedValue('y'.repeat(500)).length).toBeLessThan(70);
  });
});

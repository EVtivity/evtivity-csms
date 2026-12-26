// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Against the Postgres the app ships with: 247-time-zone-names (api).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OLD_TIMEZONE_NAMES, currentTimezone } from '../timezone-names.js';
import { zoneOffsetMs } from '../timezone.js';

describe('currentTimezone', () => {
  it('gives the current name of an old one, whatever its letter case', () => {
    expect(currentTimezone('Asia/Calcutta')).toBe('Asia/Kolkata');
    expect(currentTimezone('europe/kiev')).toBe('Europe/Kyiv');
    expect(currentTimezone('US/Pacific')).toBe('America/Los_Angeles');
    expect(currentTimezone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(currentTimezone('UTC')).toBe('UTC');
  });

  it('refuses what is no zone, and an offset Postgres reads with the other sign', () => {
    for (const name of ['', 'Mars/Phobos', '+05:30', '-08:00']) {
      expect(currentTimezone(name), name).toBeNull();
    }
  });

  it('names a zone with the same clock, that is no old name itself', () => {
    for (const [old, current] of Object.entries(OLD_TIMEZONE_NAMES)) {
      expect(currentTimezone(current), old).toBe(current);
      for (const day of ['2026-01-15T12:00:00Z', '2026-07-15T12:00:00Z']) {
        expect(zoneOffsetMs(new Date(day), old), old).toBe(zoneOffsetMs(new Date(day), current));
      }
    }
  });

  it.each(['csms/src/lib/timezone-options.ts', 'portal/src/lib/timezone.ts'])(
    'the choices of %s are current names',
    (file) => {
      const source = readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
      const values = [...source.matchAll(/value: '([^']+)'/g)].map((m) => m[1] ?? '');
      expect(values.length).toBeGreaterThan(50);
      for (const value of values) expect(currentTimezone(value), value).toBe(value);
    },
  );
});

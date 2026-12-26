// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The month a monthly limit counts a session for (`countsForMonth`). What it selects against real
// rows, over midnight: 246-limit-while-charging (api).

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPastMonth } from '../lib/limit-month.js';

const LIB = join(import.meta.dirname, '../lib');
const source = (file: string): string => readFileSync(join(LIB, file), 'utf8');

describe('the month of a monthly limit', () => {
  it('is worked out in one place', () => {
    // A notice names its month as a date (`period_start`), which counts no session.
    const notice = "date_trunc('month', now() AT TIME ZONE ${timezone})::date";
    const own = readdirSync(LIB).filter(
      (file) =>
        file.endsWith('.ts') && /date_trunc\(\s*'month'/.test(source(file).replaceAll(notice, '')),
    );
    expect(own).toEqual(['limit-month.ts']);
    for (const file of [
      'card-monthly-limit.ts',
      'fleet-usage-limits.ts',
      'running-session-limits.ts',
    ]) {
      expect(source(file), file).toContain('countsForMonth(');
      // The daily limit is the only one that goes by the start.
      const byStart = source(file).match(/started_at\s*(>=|<|>|BETWEEN)[^\n]*/g) ?? [];
      expect(
        byStart.filter((text) => !text.includes('${today}')),
        file,
      ).toEqual([]);
    }
  });

  it('is past only before the current one, in the system timezone', () => {
    const now = new Date('2026-12-01T05:30:00Z'); // 00:30 on December 1 in New York
    const zone = 'America/New_York';
    expect(isPastMonth(new Date('2026-12-01T04:59:59Z'), zone, now)).toBe(true);
    expect(isPastMonth(new Date('2026-12-01T05:00:00Z'), zone, now)).toBe(false);
    expect(isPastMonth(new Date('2027-01-05T00:00:00Z'), zone, now)).toBe(false);
    expect(isPastMonth(new Date('2025-12-15T00:00:00Z'), zone, now)).toBe(true);
    expect(isPastMonth(new Date('2026-12-01T04:59:59Z'), 'UTC', now)).toBe(false);
  });
});

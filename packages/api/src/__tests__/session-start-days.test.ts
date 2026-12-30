// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { parseStartDays, sessionExportRange, startedOnDays } from '../lib/session-start-days.js';

describe('the start days of a session list', () => {
  it('reads them, with UTC for a session without a site', () => {
    expect(parseStartDays({})).toBeNull();
    expect(parseStartDays({ from: '2026-03-05T00:00:00Z' })).toBeNull();
    expect(startedOnDays(null)).toBeUndefined();
    expect(parseStartDays({ toDay: '2026-03-05' })).toEqual({
      fromDay: null,
      toDay: '2026-03-05',
      timeZone: 'UTC',
    });
  });

  it.each([
    [{ fromDay: '2026-02-30' }],
    [{ fromDay: '2026-03-06', toDay: '2026-03-05' }],
    [{ fromDay: '2026-03-05', timeZone: 'Mars/Base' }],
    // PostgreSQL reads an offset with the opposite sign.
    [{ fromDay: '2026-03-05', timeZone: '+05:00' }],
    [{ fromDay: '2026-03-05', timeZone: '-0800' }],
    [{ fromDay: '2026-03-05', to: '2026-03-06T00:00:00Z' }],
  ])('refuses %j', (query) => {
    expect(() => parseStartDays(query)).toThrow();
  });

  it('exports at most 366 days, whatever the time zones are', () => {
    const range = sessionExportRange({ fromDay: '2025-03-05', toDay: '2026-03-05' });
    expect(range.from.toISOString()).toBe('2025-03-04T10:00:00.000Z');
    expect(range.to.toISOString()).toBe('2026-03-06T12:00:00.000Z');
    expect(range.defaultFrom).toBe(false);
    const tooLong = expect.objectContaining({
      statusCode: 400,
      code: 'SESSION_EXPORT_RANGE_TOO_LONG',
    }) as Error;
    expect(() => sessionExportRange({ fromDay: '2025-03-04', toDay: '2026-03-05' })).toThrow(
      tooLong,
    );
    expect(() =>
      sessionExportRange({ from: '2025-03-04T00:00:00Z', to: '2026-03-06T00:00:00Z' }),
    ).toThrow(tooLong);
  });

  it('starts a range without a first day 366 days before its end', () => {
    const range = sessionExportRange({ toDay: '2026-03-05' });
    expect(range.from.toISOString()).toBe('2025-03-05T00:00:00.000Z');
    expect(range.defaultFrom).toBe(true);
  });
});

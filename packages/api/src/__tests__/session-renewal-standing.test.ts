// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a stored refresh token still allows. The renewal against a real database:
// __integration__/245-session-renewal.integration.test.ts.

import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@evtivity/database', () => ({}));
vi.mock('../lib/operator-session.js', () => ({}));
vi.mock('../lib/auth-audit.js', () => ({}));
vi.mock('../services/refresh-token.service.js', () => ({}));

import {
  RENEWAL_GRACE_MS,
  repeatWindowMs,
  tokenStanding,
  type StoredToken,
} from '../services/session-renewal.service.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const ago = (ms: number): Date => new Date(NOW - ms);
const later = new Date(NOW + 60_000);
const HOUR = 3_600_000;
const REPEAT = 6 * HOUR;
const live = { revokedAt: null };
const used = { revokedAt: ago(HOUR) };
const FAMILY = '11111111-1111-4111-8111-111111111111';

describe('tokenStanding', () => {
  type Row = [string, Partial<StoredToken['row']>, Partial<StoredToken>, string];
  const over = { signInLive: false };
  it.each<Row>([
    ['a live token', {}, {}, 'live'],
    ['a token that never expires', { expiresAt: null }, {}, 'live'],
    ['an expired token', { expiresAt: ago(1) }, {}, 'expired'],
    // Hours later too: the phone was away in between.
    ['a lost answer', { revokedAt: ago(5 * HOUR) }, { successor: live }, 'repeat'],
    ['the last moment', { revokedAt: ago(REPEAT) }, { successor: live }, 'repeat'],
    ['a moment too late', { revokedAt: ago(REPEAT + 1) }, { successor: live }, 'late'],
    // The repeat never outlives the token itself.
    [
      'a lost answer, expired',
      { revokedAt: ago(HOUR), expiresAt: ago(1) },
      { successor: live },
      'expired',
    ],
    ['a used successor', { revokedAt: ago(2 * HOUR) }, { successor: used }, 'reused'],
    // What is left to the real client after the repeat of a thief.
    ['no successor in a live sign-in', { revokedAt: ago(2 * HOUR) }, {}, 'reused'],
    ['a used successor, just now', { revokedAt: ago(1) }, { successor: used }, 'ended'],
    ['the end of the grace window', { revokedAt: ago(RENEWAL_GRACE_MS) }, {}, 'ended'],
    ['after the grace window', { revokedAt: ago(RENEWAL_GRACE_MS + 1) }, {}, 'reused'],
    ['a sign-in that is over', { revokedAt: ago(HOUR) }, over, 'ended'],
    [
      'a sign-in that is over, with a used successor',
      { revokedAt: ago(2 * HOUR) },
      { ...over, successor: used },
      'ended',
    ],
    ['a token without a sign-in', { revokedAt: ago(HOUR), familyId: null }, over, 'reused'],
    ['a token without a sign-in, just now', { revokedAt: ago(1), familyId: null }, over, 'ended'],
  ])('%s', (_name, row, rest, standing) => {
    const stored: StoredToken = {
      row: { revokedAt: null, expiresAt: later, familyId: FAMILY, ...row },
      successor: null,
      signInLive: true,
      ...rest,
    };
    expect(tokenStanding(stored, NOW, REPEAT)).toBe(standing);
  });
});

describe('repeatWindowMs', () => {
  it('is a day for a driver and the access token plus five minutes for an operator', () => {
    const lifetimes = { operatorAccessMinutes: 15 };
    expect(repeatWindowMs('driver', lifetimes)).toBe(24 * HOUR);
    expect(repeatWindowMs('operator', lifetimes)).toBe(20 * 60_000);
  });
});

describe('the state of a sign-in', () => {
  const SRC = path.resolve(import.meta.dirname, '..');
  const PACKAGES = path.resolve(SRC, '../..');
  const files = globSync('*/src/**/*.ts', { cwd: PACKAGES }).filter((f) => !/__\w+__/.test(f));
  const naming = (words: RegExp): string[] =>
    files.filter((f) => words.test(readFileSync(path.join(PACKAGES, f), 'utf8'))).sort();
  const RENEWAL = 'api/src/services/session-renewal.service.ts';
  const TOKENS = 'api/src/services/refresh-token.service.ts';
  const SCHEMA = 'database/src/schema/identity.ts';

  it('is read and written by the renewal and the token service only', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(naming(/\breplacedById\b/)).toEqual([RENEWAL, SCHEMA]);
    expect(naming(/\bfamilyId\b/)).toEqual([TOKENS, RENEWAL, SCHEMA]);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { isTokenBlocked, isTokenExpired, isTokenUsable } from '../token-usable.js';

const now = new Date('2026-12-27T12:00:00Z');
const good = { isActive: true, revokedAt: null, expiresAt: null, driverIsActive: true };

it.each([
  ['a good token', {}, true, false, false],
  ['a token without a driver', { driverIsActive: null }, true, false, false],
  ['an inactive token', { isActive: false }, false, true, false],
  ['a revoked token', { revokedAt: now }, false, true, false],
  ['a token of a deactivated driver', { driverIsActive: false }, false, true, false],
  ['a token that expires now', { expiresAt: now }, false, false, true],
  ['a token that expires later', { expiresAt: new Date(now.getTime() + 1) }, true, false, false],
])('%s', (_name, over, usable, blocked, expired) => {
  const token = { ...good, ...over };
  expect(isTokenUsable(token, now)).toBe(usable);
  expect(isTokenBlocked(token)).toBe(blocked);
  expect(isTokenExpired(token, now)).toBe(expired);
});

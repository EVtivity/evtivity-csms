// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { STATION_IDENTITY } from '../station-identity.js';

it.each([
  ['A', true],
  ['x'.repeat(128), true],
  ['x'.repeat(129), false],
  ['QA*-_=:+|@.1', true],
  ['', false],
  ['CS 1', false],
  ['CS/1', false],
  ['Süd-1', false],
])('station ID %j: %s', (text, ok) => {
  expect(STATION_IDENTITY.test(text)).toBe(ok);
});

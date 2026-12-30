// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { isLateCancel, reservationStart } from '../reservation-window.js';

const start = '2026-12-27T12:00:00.000Z';

it('costs the fee once less than the window is left, in whole minutes', () => {
  expect(isLateCancel(start, 15, new Date('2026-12-27T11:45:00.000Z'))).toBe(false);
  expect(isLateCancel(start, 15, new Date('2026-12-27T11:45:00.001Z'))).toBe(true);
  expect(isLateCancel(new Date(start), 15, new Date('2026-12-27T12:10:00.000Z'))).toBe(true);
});

it('never costs it without a window', () => {
  expect(isLateCancel(start, 0, new Date('2026-12-27T11:59:59.000Z'))).toBe(false);
});

it('starts a reservation without a start time when it is made', () => {
  const createdAt = '2026-12-27T11:00:00.000Z';
  expect(reservationStart({ startsAt: null, createdAt })).toBe(createdAt);
  expect(reservationStart({ startsAt: start, createdAt })).toBe(start);
});

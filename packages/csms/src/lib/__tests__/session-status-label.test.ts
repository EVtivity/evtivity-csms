// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { expect, it } from 'vitest';
import { reservationStatusLabel } from '../reservation-status-label';
import { operatorSessionLabel } from '../session-status-label';

const t = ((key: string) => key) as unknown as TFunction;

// A session the charger paused was shown green as Active, while the driver read who paused it.
it.each([
  [{ status: 'active' }, 'status.active'],
  [{ status: 'active', idleStartedAt: '2026-12-27T00:00:00Z' }, 'status.idle'],
  [{ status: 'active', pausedBy: 'charger' as const }, 'status.suspended_evse'],
  [{ status: 'completed', idleStartedAt: '2026-12-27T00:00:00Z' }, 'status.completed'],
])('names %j', (session, key) => {
  expect(operatorSessionLabel(t, session)).toBe(key);
});

it('names a reservation status, an unknown one as it is stored', () => {
  const known = ((key: string, o: { defaultValue: string }) =>
    key === 'reservations.in_use' ? 'In Use' : o.defaultValue) as unknown as TFunction;
  expect(reservationStatusLabel('in_use', known)).toBe('In Use');
  expect(reservationStatusLabel('new_one', known)).toBe('new_one');
});

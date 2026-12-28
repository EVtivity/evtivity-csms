// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { expect, it } from 'vitest';
import { sessionListRefetch, sessionState } from '../session-state';

const t = ((key: string) => key) as unknown as TFunction;

// The list said Active or Completed where the page of the session said Idle, and where the app
// said that a fault ended the charge.
it.each([
  [{ status: 'active' }, 'sessionDetail.charging', 'success'],
  [{ status: 'active', pausedBy: 'vehicle' as const }, 'sessionDetail.idle', 'warning'],
  [{ status: 'active', pausedBy: 'charger' as const }, 'status.suspended_evse', 'warning'],
  [{ status: 'completed', stoppedReason: 'Local' }, 'sessionStatus.completed', 'info'],
  [
    { status: 'completed', stoppedReason: 'GroundFault' },
    'sessionDetail.endedByFault',
    'destructive',
  ],
  [{ status: 'failed', stoppedReason: null }, 'sessionStatus.failed', 'destructive'],
])('%j: %s in %s', (session, label, tone) => {
  expect(sessionState(t, session)).toMatchObject({ label, tone });
});

it('asks again only while a session runs', () => {
  expect(sessionListRefetch([{ status: 'completed' }, { status: 'active' }])).toBe(10_000);
  expect(sessionListRefetch([{ status: 'completed' }])).toBe(false);
  expect(sessionListRefetch(undefined)).toBe(false);
});

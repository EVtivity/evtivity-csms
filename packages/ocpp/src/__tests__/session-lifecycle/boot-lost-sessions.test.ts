// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { BOOT_TRANSACTION_RUNNING_STATUSES, isStatusIn } from '@evtivity/lib/charger-status';
import { describe, it, expect } from 'vitest';
import {
  BOOT_LOST_END_REASON,
  BOOT_LOST_GRACE_SECONDS,
  bootElapsedSeconds,
} from '../../server/session-lifecycle/boot-lost-sessions.js';

// The database statements of this module are tested against the real test
// database with real stations: integration ocpp v21/145 and v16/59.

describe('bootElapsedSeconds', () => {
  const now = Date.parse('2026-12-02T10:00:00Z');

  it('is the time since the handler received the boot, on the one process clock', () => {
    expect(bootElapsedSeconds(new Date(now - 2500), now)).toBe(2.5);
  });

  it('is 0 for a boot time ahead of now, so the mark is never after the database now', () => {
    expect(bootElapsedSeconds(new Date(now + 5000), now)).toBe(0);
  });

  it('is 0 without a receive time or with an invalid one', () => {
    expect(bootElapsedSeconds(undefined, now)).toBe(0);
    expect(bootElapsedSeconds(new Date(Number.NaN), now)).toBe(0);
  });
});

describe('boot check rules', () => {
  it('only 1.6 running-transaction statuses say the transaction goes on', () => {
    expect([...BOOT_TRANSACTION_RUNNING_STATUSES].sort()).toEqual([
      'charging',
      'suspended_ev',
      'suspended_evse',
    ]);
    // No transaction (Preparing, Finishing) or nothing said about one (2.x Occupied).
    for (const status of ['preparing', 'finishing', 'occupied', 'available', 'reserved']) {
      expect(isStatusIn(BOOT_TRANSACTION_RUNNING_STATUSES, status)).toBe(false);
    }
  });

  it('waits two minutes and ends as PowerLoss', () => {
    expect(BOOT_LOST_GRACE_SECONDS).toBe(120);
    expect(BOOT_LOST_END_REASON).toBe('PowerLoss');
  });
});

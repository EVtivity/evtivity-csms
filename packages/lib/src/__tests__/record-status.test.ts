// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  COLLECTED_PAYMENT_STATUSES,
  driverSessionState,
  driverSessionTone,
  driverTone,
  isCollectedPayment,
  isOpenReservation,
  isRefundablePayment,
  LIVE_RESERVATION_STATUSES,
  OPEN_RESERVATION_STATUSES,
  operatorSessionTone,
  operatorTone,
  REFUNDABLE_PAYMENT_STATUSES,
  sessionPausedBy,
  STARTED_RESERVATION_STATUSES,
  statusesOf,
  statusGroupSql,
} from '../record-status.js';

describe('groups', () => {
  it('uses only statuses of the tables', () => {
    expect(statusesOf('reservation')).toEqual(
      expect.arrayContaining([...LIVE_RESERVATION_STATUSES, ...STARTED_RESERVATION_STATUSES]),
    );
    expect(statusesOf('payment')).toEqual(
      expect.arrayContaining([...COLLECTED_PAYMENT_STATUSES, ...REFUNDABLE_PAYMENT_STATUSES]),
    );
  });

  it('answers for one status', () => {
    expect(statusesOf('reservation').filter(isOpenReservation)).toEqual(['scheduled', 'active']);
    expect(statusesOf('payment').filter(isCollectedPayment)).toEqual([
      'captured',
      'partially_refunded',
      'refunded',
    ]);
    expect(statusesOf('payment').filter(isRefundablePayment)).toEqual([
      'captured',
      'partially_refunded',
    ]);
    expect(statusGroupSql(OPEN_RESERVATION_STATUSES)).toBe("'active', 'scheduled'");
  });
});

describe('colors', () => {
  it('shows the case that waits for the driver to the driver', () => {
    expect(
      statusesOf('supportCase').filter((s) => driverTone('supportCase', s) === 'warning'),
    ).toEqual(['waiting_on_driver']);
  });

  it('shows what went wrong in red to both', () => {
    for (const status of ['faulted', 'failed']) {
      expect(operatorTone('session', status)).toBe('destructive');
      expect(driverTone('session', status)).toBe('destructive');
    }
  });

  it('has a plain color for a status it does not know', () => {
    expect(operatorTone('payment', 'new_one')).toBe('outline');
    expect(driverTone('payment', 'toString')).toBe('secondary');
  });
});

describe('a session', () => {
  const idleStartedAt = '2026-12-27T00:00:00Z';

  it.each([
    [{ status: 'active' }, null],
    [{ status: 'active', idleStartedAt }, 'vehicle'],
    [{ status: 'active', pausedBy: 'charger' as const, idleStartedAt: null }, 'charger'],
    [{ status: 'completed', idleStartedAt }, null],
  ])('%j is paused by %s', (session, by) => {
    expect(sessionPausedBy(session)).toBe(by);
    if (by != null) expect(operatorSessionTone(session)).toBe('warning');
  });

  it.each([
    [{ status: 'active' }, false, 'charging', 'success'],
    [{ status: 'active', idleStartedAt }, false, 'paused_by_vehicle', 'warning'],
    [{ status: 'completed' }, false, 'completed', 'info'],
    [{ status: 'completed' }, true, 'ended_by_fault', 'destructive'],
    [{ status: 'failed' }, true, 'failed', 'destructive'],
  ])('%j, ended by a fault %s: a driver reads %s', (session, fault, state, tone) => {
    expect(driverSessionState(session, fault)).toBe(state);
    expect(driverSessionTone(state)).toBe(tone);
  });
});

// Every group and color is in this one file. A list written by hand elsewhere drifts.
describe('one place', () => {
  const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), '../../..');
  const COPIES = [
    // The groups of payments, in code and in SQL, in any order.
    /'captured',\s*'partially_refunded'\s*(?:,\s*'refunded'\s*)?,?\s*[\])]/,
    /status (?:===|!==) 'captured' (?:\|\||&&)\s*[\w.]*status (?:===|!==) 'partially_refunded'/,
    // The groups of reservations. Maintenance windows have the words active and scheduled too.
    /reservations\.status,\s*\[\s*'(?:active|scheduled)',/,
    /reservation\.status (?:===|!==) '(?:active|scheduled)' (?:\|\||&&)\s*[\w.]*status /,
    /'(?:active|scheduled)',\s*'(?:active|scheduled)',\s*'in_use'\s*,?\s*[\])]/,
  ];
  // The index of the reservations table: a migration holds the same text.
  const ALLOWED = ['database/src/schema/reservations.ts'];

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        return /^(?:__tests__|__integration__|dist|generated|node_modules)$/.test(entry.name)
          ? []
          : sources(path);
      }
      return /\.tsx?$/.test(entry.name) && !/^seed.*\.ts$|\.test\.tsx?$/.test(entry.name)
        ? [path]
        : [];
    });
  }

  it('finds no other file with a group of its own', () => {
    const files = readdirSync(PACKAGES)
      .filter((name) => existsSync(join(PACKAGES, name, 'src')))
      .flatMap((name) => sources(join(PACKAGES, name, 'src')));
    expect(files.length).toBeGreaterThan(1000);
    const found = files
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return COPIES.some((copy) => copy.test(text));
      })
      .map((path) => relative(PACKAGES, path));
    expect(found.filter((f) => f !== 'lib/src/record-status.ts')).toEqual(ALLOWED);
  });
});

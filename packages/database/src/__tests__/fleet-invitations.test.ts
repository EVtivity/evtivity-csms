// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import type postgres from 'postgres';
import {
  FLEET_INVITATION_TTL_DAYS,
  effectiveInvitationStatus,
  expireFleetInvitations,
  fleetInvitationExpiry,
  invitationIsOpen,
} from '../lib/fleet-invitations.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');

describe('fleetInvitationExpiry', () => {
  it('expires seven days after sending', () => {
    expect(FLEET_INVITATION_TTL_DAYS).toBe(7);
    expect(fleetInvitationExpiry(NOW).toISOString()).toBe('2026-12-08T12:00:00.000Z');
  });
});

describe('invitationIsOpen', () => {
  it('is open only while pending and before its expiry', () => {
    const future = new Date(NOW.getTime() + 1);
    expect(invitationIsOpen({ status: 'pending', expiresAt: future }, NOW)).toBe(true);
    expect(invitationIsOpen({ status: 'pending', expiresAt: future.toISOString() }, NOW)).toBe(
      true,
    );
    expect(invitationIsOpen({ status: 'pending', expiresAt: NOW }, NOW)).toBe(false);
    expect(
      invitationIsOpen({ status: 'pending', expiresAt: new Date(NOW.getTime() - 1) }, NOW),
    ).toBe(false);
    for (const status of ['accepted', 'declined', 'revoked', 'expired']) {
      expect(invitationIsOpen({ status, expiresAt: future }, NOW)).toBe(false);
    }
  });
});

describe('effectiveInvitationStatus', () => {
  it('reads a pending row past its expiry as expired and keeps every other status', () => {
    const past = new Date(NOW.getTime() - 1);
    const future = new Date(NOW.getTime() + 1);
    expect(effectiveInvitationStatus({ status: 'pending', expiresAt: past }, NOW)).toBe('expired');
    expect(effectiveInvitationStatus({ status: 'pending', expiresAt: future }, NOW)).toBe(
      'pending',
    );
    expect(effectiveInvitationStatus({ status: 'accepted', expiresAt: past }, NOW)).toBe(
      'accepted',
    );
    expect(effectiveInvitationStatus({ status: 'revoked', expiresAt: past }, NOW)).toBe('revoked');
  });
});

describe('expireFleetInvitations', () => {
  function makeSql(rows: Record<string, unknown>[]): {
    sql: postgres.Sql;
    calls: Array<{ text: string; values: unknown[] }>;
  } {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    const fn = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
      calls.push({ text: strings.join('?').replace(/\s+/g, ' '), values });
      return Promise.resolve(rows);
    };
    return { sql: fn as unknown as postgres.Sql, calls };
  }

  it('moves only pending rows past their expiry, skipping locked ones, in one guarded UPDATE', async () => {
    const { sql, calls } = makeSql([]);
    await expireFleetInvitations(sql, 25);
    expect(calls).toHaveLength(1);
    const { text, values } = calls[0]!;
    expect(text).toContain("WHERE status = 'pending' AND expires_at <= now()");
    expect(text).toContain('FOR UPDATE SKIP LOCKED');
    expect(text).toContain("SET status = 'expired', responded_at = now()");
    // The UPDATE checks pending again, so a row two runs both picked moves once.
    expect(text).toContain("fi.id = due.id AND f.id = fi.fleet_id AND fi.status = 'pending'");
    expect(values).toEqual([25]);
  });

  it('bounds a run at 500 rows by default and maps the returned rows', async () => {
    const { sql, calls } = makeSql([
      {
        id: 'fiv_000000000001',
        fleet_id: 'flt_000000000001',
        fleet_name: 'Northwind',
        email: 'ana@example.com',
        invited_by_user_id: null,
      },
    ]);
    await expect(expireFleetInvitations(sql)).resolves.toEqual([
      {
        id: 'fiv_000000000001',
        fleetId: 'flt_000000000001',
        fleetName: 'Northwind',
        email: 'ana@example.com',
        invitedByUserId: null,
      },
    ]);
    expect(calls[0]?.values).toEqual([500]);
  });
});

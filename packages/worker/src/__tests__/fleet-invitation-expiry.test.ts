// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';

const { state, expireMock, writeAuditMock, notifyMock } = vi.hoisted(() => ({
  state: {
    rows: [] as Array<{
      id: string;
      fleetId: string;
      fleetName: string;
      email: string;
      invitedByUserId: string | null;
      status: string;
      expiresAt: number;
    }>,
    now: 0,
  },
  expireMock: vi.fn(),
  writeAuditMock: vi.fn(),
  notifyMock: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  client: { name: 'client' },
  db: { name: 'db' },
  fleetAuditLog: { name: 'fleet_audit_log' },
  expireFleetInvitations: expireMock,
  writeAudit: writeAuditMock,
}));
vi.mock('@evtivity/services/fleet-invitation-notice', () => ({
  notifyFleetInvitationInviter: notifyMock,
}));

import { fleetInvitationExpiryHandler } from '../handlers/fleet-invitation-expiry.js';

const log = pino({ level: 'silent' });

/** The guarded UPDATE: moves each pending row past its expiry once and returns it. */
function guardedExpire(): Promise<unknown[]> {
  const due = state.rows.filter((r) => r.status === 'pending' && r.expiresAt <= state.now);
  for (const r of due) r.status = 'expired';
  return Promise.resolve(
    due.map(({ id, fleetId, fleetName, email, invitedByUserId }) => ({
      id,
      fleetId,
      fleetName,
      email,
      invitedByUserId,
    })),
  );
}

function row(id: string, expiresAt: number, status = 'pending') {
  return {
    id,
    fleetId: 'flt_000000000001',
    fleetName: 'Northwind',
    email: `${id}@example.com`,
    invitedByUserId: 'usr_000000000001',
    status,
    expiresAt,
  };
}

beforeEach(() => {
  state.now = 1000;
  state.rows = [
    row('fiv_a', 900),
    row('fiv_b', 1000),
    row('fiv_c', 1100),
    row('fiv_d', 1, 'accepted'),
  ];
  expireMock.mockReset().mockImplementation(guardedExpire);
  writeAuditMock.mockReset().mockResolvedValue(undefined);
  notifyMock.mockReset().mockResolvedValue(undefined);
});

describe('fleetInvitationExpiryHandler', () => {
  it('expires through the guarded writer, audits each row and tells its sender', async () => {
    await fleetInvitationExpiryHandler(log);
    expect(expireMock).toHaveBeenCalledWith({ name: 'client' });
    expect(notifyMock.mock.calls.map((c) => [c[0], (c[1] as { id: string }).id])).toEqual([
      ['fleet.InvitationExpired', 'fiv_a'],
      ['fleet.InvitationExpired', 'fiv_b'],
    ]);
    expect(writeAuditMock).toHaveBeenCalledTimes(2);
    expect(writeAuditMock).toHaveBeenCalledWith(
      { table: { name: 'fleet_audit_log' }, idColumn: 'fleet_id' },
      expect.objectContaining({
        entityId: 'flt_000000000001',
        action: 'invitation_expired',
        actor: 'system',
        after: { invitationId: 'fiv_a', email: 'fiv_a@example.com' },
      }),
      { name: 'db' },
      log,
    );
  });

  it('never notifies a row twice across runs', async () => {
    await fleetInvitationExpiryHandler(log);
    await fleetInvitationExpiryHandler(log);
    state.now = 1200;
    await fleetInvitationExpiryHandler(log);
    const notified = notifyMock.mock.calls.map((c) => (c[1] as { id: string }).id);
    expect(notified).toEqual(['fiv_a', 'fiv_b', 'fiv_c']);
  });

  it('does nothing when no invitation is due', async () => {
    state.rows = [];
    await fleetInvitationExpiryHandler(log);
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

interface MockState {
  rows: Record<string, unknown[]>;
  selectError: Error | null;
  reads: string[];
}

const { state, dispatchMock, fleetEnabledMock } = vi.hoisted(() => {
  const mockState: MockState = { rows: {}, selectError: null, reads: [] };
  return { state: mockState, dispatchMock: vi.fn(), fleetEnabledMock: vi.fn() };
});

vi.mock('drizzle-orm', () => ({
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  and: (...parts: unknown[]) => ({ and: parts }),
  sql: () => ({ sql: true }),
}));
vi.mock('@evtivity/database', () => {
  const table = (name: string): Record<string, string> =>
    new Proxy(
      { __name: name },
      { get: (t, k) => (k === '__name' ? name : `${name}.${String(k)}`) },
    );
  return {
    client: { name: 'client' },
    users: table('users'),
    drivers: table('drivers'),
    fleets: table('fleets'),
    userFleetAssignments: table('userFleetAssignments'),
    userPermissions: table('userPermissions'),
    isFleetEnabled: fleetEnabledMock,
    db: {
      select: () => ({
        from: (t: { __name: string }) => {
          const read = (): Promise<unknown[]> => {
            state.reads.push(t.__name);
            return state.selectError != null
              ? Promise.reject(state.selectError)
              : Promise.resolve(state.rows[t.__name] ?? []);
          };
          return {
            where: () => {
              const p = read();
              return Object.assign(p, { limit: () => p });
            },
          };
        },
      }),
    },
  };
});
vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchSystemNotification: dispatchMock,
}));
vi.mock('../template-dirs.js', () => ({ ALL_TEMPLATES_DIRS: ['templates'] }));

import { notifyFleetInvitationInviter } from '../fleet-invitation-notice.js';

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const invitation = {
  id: 'fiv_000000000001',
  fleetId: 'flt_000000000001',
  invitedByUserId: 'usr_000000000001',
  email: 'ana@example.com',
  fleetName: 'Northwind',
};
const inviter = {
  id: 'usr_000000000001',
  email: 'olga@example.com',
  firstName: 'Olga',
  lastName: null,
  language: 'de',
  isActive: true,
  accessScope: 'fleets',
  hasAllSiteAccess: false,
};

beforeEach(() => {
  state.rows = {
    users: [inviter],
    userFleetAssignments: [{ id: 1 }],
    userPermissions: [{ id: inviter.id }],
    fleets: [{ restricted: false }],
  };
  state.selectError = null;
  state.reads = [];
  fleetEnabledMock.mockReset().mockResolvedValue(true);
  dispatchMock.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
});

describe('notifyFleetInvitationInviter', () => {
  it('sends the outcome to the sender in its language', async () => {
    await notifyFleetInvitationInviter(
      'fleet.InvitationAccepted',
      { ...invitation, driverName: 'Ana Lee', driverId: 'drv_1' },
      log,
    );
    expect(fleetEnabledMock).toHaveBeenCalledWith({ failClosed: true });
    expect(dispatchMock).toHaveBeenCalledWith(
      { name: 'client' },
      'fleet.InvitationAccepted',
      {
        email: 'olga@example.com',
        firstName: 'Olga',
        lastName: undefined,
        language: 'de',
        userId: 'usr_000000000001',
        aboutDriverId: 'drv_1',
      },
      {
        firstName: 'Olga',
        lastName: '',
        fleetName: 'Northwind',
        inviteeEmail: 'ana@example.com',
        driverName: 'Ana Lee',
      },
      ['templates'],
    );
  });

  it('links a notice nobody answered to the driver who confirmed the address, if any', async () => {
    state.rows['drivers'] = [{ id: 'drv_2' }];
    await notifyFleetInvitationInviter('fleet.InvitationExpired', invitation, log);
    expect(dispatchMock.mock.calls[0]?.[2]).toMatchObject({ aboutDriverId: 'drv_2' });
    state.rows['drivers'] = [];
    await notifyFleetInvitationInviter('fleet.InvitationExpired', invitation, log);
    expect((dispatchMock.mock.calls[1]?.[2] as Record<string, unknown>)['aboutDriverId']).toBe(
      undefined,
    );
  });

  it('sends nothing for a deleted, unknown or inactive sender', async () => {
    await notifyFleetInvitationInviter(
      'fleet.InvitationExpired',
      { ...invitation, invitedByUserId: null },
      log,
    );
    expect(state.reads).toHaveLength(0);
    state.rows['users'] = [];
    await notifyFleetInvitationInviter('fleet.InvitationExpired', invitation, log);
    state.rows['users'] = [{ ...inviter, isActive: false }];
    await notifyFleetInvitationInviter('fleet.InvitationDeclined', invitation, log);
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('sends nothing while Fleets is off, or when the setting cannot be read (L-F3)', async () => {
    fleetEnabledMock.mockResolvedValue(false);
    await notifyFleetInvitationInviter('fleet.InvitationExpired', invitation, log);
    await notifyFleetInvitationInviter('fleet.InvitationDeclined', invitation, log);
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(state.reads).toHaveLength(0);
  });

  it('sends nothing to a fleet user no longer assigned to the fleet (I5)', async () => {
    state.rows['userFleetAssignments'] = [];
    await notifyFleetInvitationInviter('fleet.InvitationExpired', invitation, log);
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('sends nothing to a sender that lost the member permission of its scope (I5)', async () => {
    state.rows['userPermissions'] = [];
    await notifyFleetInvitationInviter('fleet.InvitationDeclined', invitation, log);
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('sends nothing to a site-restricted operator for a priced or billed fleet (I5)', async () => {
    state.rows['users'] = [{ ...inviter, accessScope: 'sites', hasAllSiteAccess: false }];
    state.rows['fleets'] = [{ restricted: true }];
    await notifyFleetInvitationInviter('fleet.InvitationDeclined', invitation, log);
    expect(dispatchMock).not.toHaveBeenCalled();
    state.rows['fleets'] = [{ restricted: false }];
    await notifyFleetInvitationInviter('fleet.InvitationDeclined', invitation, log);
    expect(dispatchMock).toHaveBeenCalledTimes(1);
  });

  it('fails open: a read or send failure is logged, never thrown', async () => {
    dispatchMock.mockRejectedValueOnce(new Error('smtp down'));
    await expect(
      notifyFleetInvitationInviter('fleet.InvitationDeclined', invitation, log),
    ).resolves.toBeUndefined();
    state.selectError = new Error('db down');
    await expect(
      notifyFleetInvitationInviter('fleet.InvitationExpired', invitation, log),
    ).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ invitationId: invitation.id, event: 'fleet.InvitationExpired' }),
      'Fleet invitation notice not sent',
    );
  });
});

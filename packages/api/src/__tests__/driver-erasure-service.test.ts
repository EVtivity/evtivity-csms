// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Each awaited query takes the next queued result.
let dbResults: unknown[] = [];
let dbCallIndex = 0;
type Chain = Record<string, ReturnType<typeof vi.fn>> & { then: unknown };
const chains: { kind: string; chain: Chain }[] = [];
function makeChain(kind: string): Chain {
  const chain = {} as Chain;
  for (const m of ['from', 'where', 'set', 'returning', 'limit', 'innerJoin', 'for'])
    chain[m] = vi.fn(() => chain);
  chain.then = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    const r = dbResults[dbCallIndex] ?? [];
    dbCallIndex++;
    return Promise.resolve(r).then(resolve, reject);
  };
  chains.push({ kind, chain });
  return chain;
}

vi.mock('@evtivity/database', () => {
  const builders = {
    select: vi.fn(() => makeChain('select')),
    update: vi.fn(() => makeChain('update')),
    delete: vi.fn(() => makeChain('delete')),
  };
  return {
    db: {
      ...builders,
      transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(builders)),
    },
    drivers: { name: 'drivers' },
    vehicles: { name: 'vehicles' },
    chargingSessions: { name: 'charging_sessions' },
    chargingStations: { name: 'charging_stations', stationId: 'station_id', siteId: 'site_id' },
    reservations: { name: 'reservations', status: 'status', driverId: 'driver_id' },
    deleteDriverNotificationPreferences: vi.fn().mockResolvedValue(undefined),
    driverPushTokens: { name: 'driver_push_tokens' },
    mfaChallenges: { name: 'mfa_challenges' },
    userTokens: { name: 'user_tokens' },
    driverAuditLog: { name: 'driver_audit_log' },
    scrubDriverLegalAcceptanceEvidence: vi.fn().mockResolvedValue(0),
    writeAudit: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('drizzle-orm', () => ({
  and: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
  isNotNull: vi.fn(),
}));

const {
  eraseMethodsMock,
  deactivateMock,
  deleteCodesMock,
  deleteCredentialsMock,
  clearAvatarMock,
  purgeAvatarMock,
  clearLabelsMock,
  releaseCardsMock,
  cardsAfterCommitMock,
  cancelReservationMock,
} = vi.hoisted(() => ({
  cancelReservationMock: vi.fn(),
  eraseMethodsMock: vi.fn(),
  deactivateMock: vi.fn(),
  deleteCodesMock: vi.fn(),
  deleteCredentialsMock: vi.fn(),
  clearAvatarMock: vi.fn(),
  purgeAvatarMock: vi.fn(),
  clearLabelsMock: vi.fn(),
  releaseCardsMock: vi.fn(),
  cardsAfterCommitMock: vi.fn(),
}));
vi.mock('../services/token.service.js', () => ({
  clearDriverTokenLabels: clearLabelsMock,
  releaseMemberFleetCards: releaseCardsMock,
  tokenActorOf: (a: { actorUserId: string | null }) =>
    a.actorUserId != null ? { type: 'operator', userId: a.actorUserId } : { type: 'system' },
}));
vi.mock('../services/driver-avatar.service.js', () => ({
  clearAvatarInErasure: clearAvatarMock,
  purgeDriverAvatarStorage: purgeAvatarMock,
}));
vi.mock('../services/mfa-factor.service.js', () => ({
  deleteRecoveryCodes: deleteCodesMock,
  deleteWebauthnCredentials: deleteCredentialsMock,
}));
vi.mock('@evtivity/payments', () => ({ eraseDriverMethods: eraseMethodsMock }));
vi.mock('@evtivity/services/reservation.service', () => ({
  cancelReservationWithStation: cancelReservationMock,
}));
vi.mock('../lib/payments.js', () => ({ paymentContext: vi.fn(() => ({ ctx: true })) }));
vi.mock('../services/driver-status.service.js', () => ({
  applyDriverDeactivation: deactivateMock,
}));

const { clearTracesMock, TRACES } = vi.hoisted(() => ({
  clearTracesMock: vi.fn(async () => undefined),
  TRACES: { recipients: ['a@test.com'], fullNames: ['A B'], emails: ['a@test.com'] },
}));
// Runs against the database in 212-driver-account-data.
vi.mock('../services/driver-erasure-traces.js', () => ({
  readDriverTraces: vi.fn(async () => TRACES),
  clearDriverTraces: clearTracesMock,
}));
vi.mock(
  '../services/driver-email.service.js',
  async () => (await import('./helpers/driver-email-mock.js')).driverEmailMock,
);

import { driverEmailMock } from './helpers/driver-email-mock.js';
import { writeAudit } from '@evtivity/database';
import { eraseDriver } from '../services/driver-erasure.service.js';
import type { AuditActorInfo } from '../lib/audit-actor.js';

const DRIVER_ID = 'drv_000000000001';
const actor: AuditActorInfo = {
  actor: 'operator',
  actorUserId: 'usr_000000000001',
  actorDriverId: null,
  actorApiKeyId: null,
  actorLabel: null,
};
const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };

function setFor(_table: string): unknown {
  const update = chains.find((c) => c.kind === 'update')?.chain;
  return update?.['set']?.mock.calls[0]?.[0];
}

describe('eraseDriver', () => {
  beforeEach(() => {
    dbResults = [];
    dbCallIndex = 0;
    chains.length = 0;
    eraseMethodsMock.mockResolvedValue({ removed: 2 });
    deactivateMock.mockResolvedValue({ tokensDeactivated: 3 });
    clearAvatarMock.mockReset().mockResolvedValue({ removed: false, object: null });
    purgeAvatarMock.mockReset().mockResolvedValue(undefined);
    clearLabelsMock.mockReset().mockResolvedValue(2);
    cardsAfterCommitMock.mockReset().mockResolvedValue(undefined);
    cancelReservationMock.mockReset().mockResolvedValue({ cancelled: true });
    releaseCardsMock
      .mockReset()
      .mockResolvedValue({ released: 0, afterCommit: cardsAfterCommitMock });
  });

  it('anonymizes the row, removes personal data, then methods and tokens, and audits counts only', async () => {
    // 1 driver, 2 active check, 3 row lock, 4 active check under the lock, 5 anonymize, 6 vehicles, 7-10 other deletes
    dbResults = [
      [{ id: DRIVER_ID, erasedAt: null }],
      [],
      [],
      [],
      [{ id: DRIVER_ID }],
      [{ id: 'veh_1' }],
      [],
      [],
      [],
      [],
    ];
    const result = await eraseDriver(DRIVER_ID, { actor, log });
    expect(result).toEqual({
      erasedAt: expect.any(Date),
      paymentMethodsRemoved: 2,
      vehiclesRemoved: 1,
      tokensDeactivated: 3,
      tokenLabelsCleared: 2,
      fleetCardsReleased: 0,
      avatarRemoved: false,
      reservationsCancelled: 0,
    });
    expect(setFor('drivers')).toMatchObject({
      firstName: '',
      lastName: '',
      phone: null,
      passwordHash: null,
      totpSecretEnc: null,
      mfaEnabled: false,
      mfaMethod: null,
      isActive: false,
      billingName: null,
      billingStreet: null,
      billingCountry: null,
      erasedAt: expect.any(Date),
    });
    expect(driverEmailMock.writeDriverEmail).toHaveBeenCalledWith(expect.anything(), DRIVER_ID, {
      email: null,
      verified: false,
      setByOperator: false,
    });
    expect(clearTracesMock).toHaveBeenCalledWith(
      expect.anything(),
      DRIVER_ID,
      TRACES,
      result.erasedAt,
    );
    expect(chains.filter((c) => c.kind === 'delete')).toHaveLength(4);
    // The notification preferences (channel switches and event choices) go through
    // their one writer, in the erasure transaction.
    const database = await import('@evtivity/database');
    expect(vi.mocked(database.deleteDriverNotificationPreferences)).toHaveBeenCalledWith(
      DRIVER_ID,
      expect.anything(),
    );
    // The recovery codes go in the same transaction as the anonymized row.
    expect(deleteCodesMock).toHaveBeenCalledWith({ driverId: DRIVER_ID }, expect.anything());
    expect(deleteCredentialsMock).toHaveBeenCalledWith({ driverId: DRIVER_ID }, expect.anything());
    // Legal acceptances stay as evidence; their IP and user agent are cleared in the transaction.
    expect(vi.mocked(database.scrubDriverLegalAcceptanceEvidence)).toHaveBeenCalledWith(
      expect.anything(),
      DRIVER_ID,
    );
    expect(eraseMethodsMock).toHaveBeenCalledWith(DRIVER_ID, { ctx: true });
    expect(deactivateMock).toHaveBeenCalledWith(DRIVER_ID, { actor, log });
    // The audit row holds counts only, never the erased data.
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'erased',
        before: null,
        after: {
          erased: true,
          paymentMethodsRemoved: 2,
          vehiclesRemoved: 1,
          tokensDeactivated: 3,
          tokenLabelsCleared: 2,
          fleetCardsReleased: 0,
          avatarRemoved: false,
          reservationsCancelled: 0,
        },
      }),
      expect.anything(),
      log,
    );
  });

  it('cancels the open reservations as a system cancel without a fee after the commit (PP-L2)', async () => {
    // 1 driver, 2 active check, 3 anonymize, 4 vehicles, 5 their names on sessions, 6-8 deletes,
    // 9 open reservations
    dbResults = [
      [{ id: DRIVER_ID, erasedAt: null }],
      [],
      [],
      [],
      [{ id: DRIVER_ID }],
      [],
      [],
      [],
      [],
      [],
      [
        {
          id: 'rsv_1',
          reservationId: 41,
          stationOcppId: 'CS-1',
          siteId: 'sit_1',
        },
        {
          id: 'rsv_2',
          reservationId: 42,
          stationOcppId: 'CS-2',
          siteId: null,
        },
      ],
    ];
    cancelReservationMock
      .mockResolvedValueOnce({ cancelled: true })
      .mockRejectedValueOnce(new Error('pubsub down'));
    const result = await eraseDriver(DRIVER_ID, { actor, log });
    expect(cancelReservationMock).toHaveBeenCalledTimes(2);
    expect(cancelReservationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationDbId: 'rsv_1',
        driverId: DRIVER_ID,
        actor: 'system',
        reason: 'system_cleanup',
        chargeFee: false,
        stationOcppId: 'CS-1',
        reservationOcppId: 41,
        waitForStation: false,
      }),
    );
    // A failed cancel is logged and the erasure still completes.
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reservationId: 'rsv_2' }),
      expect.any(String),
    );
    expect(result.reservationsCancelled).toBe(1);
    // The cancels run before the payment methods are detached.
    expect(cancelReservationMock.mock.invocationCallOrder[0]).toBeLessThan(
      eraseMethodsMock.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('clears the token labels inside the erasure transaction, before the token deactivation', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [], [], [], [{ id: DRIVER_ID }]];
    const order: string[] = [];
    clearLabelsMock.mockImplementation((tx: unknown, driverId: string) => {
      order.push(`labels ${driverId} ${tx != null ? 'in tx' : 'no tx'}`);
      return Promise.resolve(4);
    });
    deactivateMock.mockImplementation(() => {
      order.push('deactivate');
      return Promise.resolve({ tokensDeactivated: 1 });
    });
    const result = await eraseDriver(DRIVER_ID, { actor, log });
    expect(result.tokenLabelsCleared).toBe(4);
    expect(order).toEqual([`labels ${DRIVER_ID} in tx`, 'deactivate']);
  });

  it('gives the fleet cards back to their fleets in the transaction, before the labels are cleared', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [], [], [], [{ id: DRIVER_ID }]];
    const order: string[] = [];
    releaseCardsMock.mockImplementation((target: unknown, _actor: unknown, tx: unknown) => {
      order.push(`release ${JSON.stringify(target)} ${tx != null ? 'in tx' : 'no tx'}`);
      return Promise.resolve({
        released: 1,
        afterCommit: () => {
          order.push('release side effects');
          return Promise.resolve();
        },
      });
    });
    clearLabelsMock.mockImplementation(() => {
      order.push('labels');
      return Promise.resolve(1);
    });
    deactivateMock.mockImplementation(() => {
      order.push('deactivate');
      return Promise.resolve({ tokensDeactivated: 0 });
    });
    const result = await eraseDriver(DRIVER_ID, { actor, log });
    // The erased row counts the cards given back.
    expect(result.fleetCardsReleased).toBe(1);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'erased',
        after: expect.objectContaining({ fleetCardsReleased: 1 }),
      }),
      expect.anything(),
      log,
    );
    expect(order).toEqual([
      `release {"driverId":"${DRIVER_ID}"} in tx`,
      'labels',
      'release side effects',
      'deactivate',
    ]);
  });

  it('clears no label when a concurrent erasure won', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [], [], [], []];
    await expect(eraseDriver(DRIVER_ID, { actor, log })).rejects.toMatchObject({
      code: 'DRIVER_ERASED',
    });
    expect(clearLabelsMock).not.toHaveBeenCalled();
  });

  it('runs the methods and token steps after the row is anonymized', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [], [], [], [{ id: DRIVER_ID }]];
    const order: string[] = [];
    eraseMethodsMock.mockImplementation(() => {
      order.push(
        `methods after ${String(chains.filter((c) => c.kind === 'update').length)} updates`,
      );
      return Promise.resolve({ removed: 0 });
    });
    await eraseDriver(DRIVER_ID, { actor, log });
    expect(order).toEqual(['methods after 2 updates']);
  });

  it('clears the avatar in the transaction and deletes every object of the driver after the commit', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [], [], [], [{ id: DRIVER_ID }]];
    const object = { key: `avatars/${DRIVER_ID}/x.jpg`, bucket: 'b' };
    const order: string[] = [];
    clearAvatarMock.mockImplementation(() => {
      order.push('clear');
      return Promise.resolve({ removed: true, object });
    });
    purgeAvatarMock.mockImplementation(() => {
      order.push('delete');
      return Promise.resolve();
    });
    eraseMethodsMock.mockImplementation(() => {
      order.push('methods');
      return Promise.resolve({ removed: 0 });
    });
    const result = await eraseDriver(DRIVER_ID, { actor, log });
    expect(result.avatarRemoved).toBe(true);
    expect(clearAvatarMock).toHaveBeenCalledWith(expect.anything(), DRIVER_ID);
    expect(purgeAvatarMock).toHaveBeenCalledWith(DRIVER_ID, 'b', log);
    expect(order).toEqual(['clear', 'delete', 'methods']);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ after: expect.objectContaining({ avatarRemoved: true }) }),
      expect.anything(),
      log,
    );
  });

  it('never touches the avatar when a concurrent erasure won', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [], [], [], []];
    await expect(eraseDriver(DRIVER_ID, { actor, log })).rejects.toMatchObject({
      code: 'DRIVER_ERASED',
    });
    expect(clearAvatarMock).not.toHaveBeenCalled();
    expect(purgeAvatarMock).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown driver', async () => {
    dbResults = [[]];
    await expect(eraseDriver(DRIVER_ID, { actor, log })).rejects.toMatchObject({
      statusCode: 404,
      code: 'DRIVER_NOT_FOUND',
    });
  });

  it('answers 409 DRIVER_ERASED for a driver already erased', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: new Date() }]];
    await expect(eraseDriver(DRIVER_ID, { actor, log })).rejects.toMatchObject({
      statusCode: 409,
      code: 'DRIVER_ERASED',
    });
    expect(eraseMethodsMock).not.toHaveBeenCalled();
  });

  it('answers 409 DRIVER_ERASED when a concurrent erasure won the guarded update', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [], [], [], []];
    await expect(eraseDriver(DRIVER_ID, { actor, log })).rejects.toMatchObject({
      code: 'DRIVER_ERASED',
    });
    expect(eraseMethodsMock).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('answers 409 DRIVER_HAS_ACTIVE_SESSION while the driver charges and changes nothing', async () => {
    dbResults = [[{ id: DRIVER_ID, erasedAt: null }], [{ id: 'ses_1' }]];
    await expect(eraseDriver(DRIVER_ID, { actor, log })).rejects.toMatchObject({
      statusCode: 409,
      code: 'DRIVER_HAS_ACTIVE_SESSION',
    });
    expect(chains.filter((c) => c.kind === 'update')).toHaveLength(0);
  });
});

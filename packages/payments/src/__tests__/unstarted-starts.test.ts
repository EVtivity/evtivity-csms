// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const updateReturns: unknown[][] = [];
  const selectQueue: unknown[][] = [];
  const updates: Array<{ values: Record<string, unknown>; where: unknown }> = [];
  function selectChain(): Record<string, unknown> {
    const chain: Record<string, unknown> = {};
    for (const method of ['from', 'where']) chain[method] = () => chain;
    chain['then'] = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(selectQueue.shift() ?? []).then(resolve, reject);
    return chain;
  }
  return {
    updateReturns,
    selectQueue,
    updates,
    db: {
      select: vi.fn(() => selectChain()),
      update: vi.fn(() => ({
        set: (values: Record<string, unknown>) => ({
          where: (where: unknown) => {
            updates.push({ values, where });
            return { returning: () => Promise.resolve(updateReturns.shift() ?? []) };
          },
        }),
      })),
    },
    execute: vi.fn(),
    remoteStartTimeoutDelayMs: vi.fn(),
    writeCsmsSessionAudit: vi.fn(),
    writeReservationAudit: vi.fn(),
    failUnstartedRemoteSession: vi.fn(),
    cancelOpenSessionHold: vi.fn(),
    pinnedProvider: vi.fn(),
    linkStartedGuestSession: vi.fn(),
  };
});

vi.mock('@evtivity/database', () => ({
  db: { ...m.db, execute: m.execute },
  EV_CONNECT_TIMEOUT_REASON: 'EVConnectTimeout',
  remoteStartTimeoutDelayMs: m.remoteStartTimeoutDelayMs,
  writeCsmsSessionAudit: m.writeCsmsSessionAudit,
  writeReservationAudit: m.writeReservationAudit,
  failUnstartedRemoteSession: m.failUnstartedRemoteSession,
  guestSessions: {
    id: 'gs.id',
    status: 'gs.status',
    provider: 'gs.provider',
    providerPaymentId: 'gs.provider_payment_id',
    sessionToken: 'gs.session_token',
    startRequestedAt: 'gs.start_requested_at',
    chargingSessionId: 'gs.charging_session_id',
  },
}));
vi.mock('drizzle-orm', () => ({
  and: (...args: unknown[]) => ({ op: 'and', args }),
  eq: (col: unknown, value: unknown) => ({ op: 'eq', col, value }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    op: 'sql',
    text: strings.join('?'),
    values,
  }),
}));
vi.mock('../session-payments.js', () => ({ cancelOpenSessionHold: m.cancelOpenSessionHold }));
vi.mock('../pinning.js', () => ({ pinnedProvider: m.pinnedProvider }));
vi.mock('../guest-payments.js', () => ({
  GUEST_REFERENCE_PREFIX: 'guest_',
  guestTransactionNotStarted: () => ({ op: 'sql', text: 'NOT EXISTS (transaction_events)' }),
  linkStartedGuestSession: m.linkStartedGuestSession,
}));

import {
  announceUnstartedSession,
  closeExpiredRemoteStart,
  closeUnstartedRemoteStart,
  endGuestStartsAfterReservation,
  failUnstartedGuestSession,
} from '../unstarted-starts.js';
import type { PaymentContext } from '../context.js';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ctx = { registry: { tag: 'registry' }, logger } as unknown as PaymentContext;
const session = {
  id: 'ses_1',
  stationUuid: 'sta_1',
  siteId: 'sit_1',
  driverId: 'drv_1',
  reservationId: null,
};
const cancelHold = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  m.updateReturns.length = 0;
  m.selectQueue.length = 0;
  m.updates.length = 0;
  cancelHold.mockResolvedValue({ state: 'succeeded' });
  m.pinnedProvider.mockResolvedValue({ id: 'stripe', cancelHold });
  m.linkStartedGuestSession.mockResolvedValue(null);
});

describe('closeUnstartedRemoteStart', () => {
  it('fails the session first, then cancels its open hold', async () => {
    m.failUnstartedRemoteSession.mockResolvedValue({ outcome: 'failed', session });
    m.cancelOpenSessionHold.mockResolvedValue({ status: 'cancelled', paymentRecordId: 9 });

    expect(await closeUnstartedRemoteStart('ses_1', ctx)).toEqual({
      outcome: 'failed',
      session,
      hold: { status: 'cancelled', paymentRecordId: 9 },
    });
    expect(m.failUnstartedRemoteSession).toHaveBeenCalledWith('ses_1');
    expect(m.cancelOpenSessionHold).toHaveBeenCalledWith(
      'ses_1',
      'No EV connected after the remote start',
      ctx,
    );
    expect(m.failUnstartedRemoteSession.mock.invocationCallOrder[0]).toBeLessThan(
      m.cancelOpenSessionHold.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('cancels again for a session a previous attempt already closed', async () => {
    m.failUnstartedRemoteSession.mockResolvedValue({ outcome: 'closed', session });
    m.cancelOpenSessionHold.mockResolvedValue({ status: 'none' });

    expect(await closeUnstartedRemoteStart('ses_1', ctx)).toEqual({
      outcome: 'closed',
      session,
      hold: { status: 'none' },
    });
  });

  it.each(['skipped', 'not_found'] as const)(
    'leaves a %s session and its hold alone',
    async (o) => {
      m.failUnstartedRemoteSession.mockResolvedValue({ outcome: o });

      expect(await closeUnstartedRemoteStart('ses_1', ctx)).toEqual({ outcome: o });
      expect(m.cancelOpenSessionHold).not.toHaveBeenCalled();
    },
  );
});

describe('failUnstartedGuestSession', () => {
  const guest = { provider: 'stripe', paymentId: 'pi_guest', sessionToken: 'tok123' };

  it('fails a payment_authorized guest session and cancels its hold', async () => {
    m.updateReturns.push([guest]);

    expect(await failUnstartedGuestSession(301, ctx)).toEqual({
      outcome: 'failed',
      holdCancelled: true,
    });
    expect(m.updates[0]?.values).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(m.updates[0]?.where)).toContain('payment_authorized');
    // The claim refuses a guest whose transaction started (finding G2).
    expect(JSON.stringify(m.updates[0]?.where)).toContain('NOT EXISTS (transaction_events)');
    expect(m.linkStartedGuestSession).not.toHaveBeenCalled();
    expect(m.pinnedProvider).toHaveBeenCalledWith(ctx.registry, 'stripe');
    expect(cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_guest',
      merchantReference: 'guest_tok123',
      idempotencyKey: 'cancel_pi_guest',
    });
  });

  it('fails a free guest session without a provider call', async () => {
    m.updateReturns.push([{ provider: null, paymentId: null, sessionToken: 'tokfree' }]);

    expect(await failUnstartedGuestSession(302, ctx)).toEqual({
      outcome: 'failed',
      holdCancelled: false,
    });
    expect(m.pinnedProvider).not.toHaveBeenCalled();
  });

  it('cancels again on a retry of a session it already failed', async () => {
    m.updateReturns.push([]);
    m.selectQueue.push([guest]);

    expect(await failUnstartedGuestSession(303, ctx)).toEqual({
      outcome: 'closed',
      holdCancelled: true,
    });
    expect(cancelHold).toHaveBeenCalledTimes(1);
  });

  it('leaves a guest session that charges, ended or expired alone', async () => {
    m.updateReturns.push([]);
    m.selectQueue.push([], [{ id: 304 }]);

    expect(await failUnstartedGuestSession(304, ctx)).toEqual({ outcome: 'skipped' });
    expect(m.pinnedProvider).not.toHaveBeenCalled();
  });

  it('links a guest whose transaction started instead of failing it (finding G2)', async () => {
    m.updateReturns.push([]);
    m.linkStartedGuestSession.mockResolvedValueOnce({ guestSessionId: 307, paymentRecordId: 9 });

    expect(await failUnstartedGuestSession(307, ctx)).toEqual({ outcome: 'skipped' });
    expect(m.linkStartedGuestSession).toHaveBeenCalledWith(307, ctx);
    expect(m.pinnedProvider).not.toHaveBeenCalled();
    expect(cancelHold).not.toHaveBeenCalled();
  });

  it('reports an unknown guest session', async () => {
    m.updateReturns.push([]);
    m.selectQueue.push([], []);

    expect(await failUnstartedGuestSession(305, ctx)).toEqual({ outcome: 'not_found' });
  });

  it('throws a provider error so the job retries', async () => {
    m.updateReturns.push([guest]);
    cancelHold.mockRejectedValueOnce(new Error('provider down'));

    await expect(failUnstartedGuestSession(306, ctx)).rejects.toThrow('provider down');
  });
});

const publish = vi.fn();
const pubsub = { publish, subscribe: vi.fn(), close: vi.fn() };
const ended = JSON.stringify({
  eventType: 'session.ended',
  stationId: 'sta_1',
  siteId: 'sit_1',
  sessionId: 'ses_1',
});

describe('announceUnstartedSession', () => {
  beforeEach(() => {
    publish.mockReset().mockResolvedValue(undefined);
  });

  it('writes the session audit row and refreshes the operator UI', async () => {
    await announceUnstartedSession(session, 'remote-start-timeout', logger, pubsub);
    expect(m.writeCsmsSessionAudit.mock.calls[0]?.[0]).toEqual({
      sessionId: 'ses_1',
      action: 'faulted',
      actor: 'system',
      actorLabel: 'remote-start-timeout',
      before: { status: 'active' },
      after: { status: 'failed', stoppedReason: 'EVConnectTimeout', finalCostCents: 0 },
      notes: 'The station reported no transaction for the remote start',
    });
    expect(publish).toHaveBeenCalledWith('csms_events', ended);
    expect(m.writeReservationAudit).not.toHaveBeenCalled();
  });

  it('writes the reservation timeline entry of a reserved session', async () => {
    const reserved = { ...session, reservationId: 'rsv_1' };
    m.writeReservationAudit.mockRejectedValueOnce(new Error('database down'));
    await announceUnstartedSession(reserved, 'remote-start-timeout', logger, pubsub);
    expect(m.writeReservationAudit.mock.calls[0]?.[0]).toEqual({
      reservationId: 'rsv_1',
      action: 'session_failed',
      actor: 'system',
      notes: 'session ses_1: failed: EVConnectTimeout',
    });
    // Fail-open: the refresh still goes out.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('keeps going when the UI refresh publish fails, and without a client', async () => {
    publish.mockRejectedValueOnce(new Error('redis down'));
    await announceUnstartedSession(session, 'remote-start-timeout', logger, pubsub);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'ses_1' }),
      'session.ended publish failed; continuing',
    );
    await announceUnstartedSession(session, 'remote-start-timeout', logger, null);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe('closeExpiredRemoteStart', () => {
  const start = (ageMs: number) => [
    { station_uuid: 'sta_1', ocpp_protocol: 'ocpp2.1', age_ms: ageMs },
  ];
  beforeEach(() => {
    publish.mockReset().mockResolvedValue(undefined);
    m.remoteStartTimeoutDelayMs.mockResolvedValue(240_000);
  });

  it('leaves a start alone within the connection timeout and its margins', async () => {
    m.execute.mockResolvedValue(start(330_000));
    expect(await closeExpiredRemoteStart('ses_1', ctx, pubsub)).toBe(false);
    expect(m.remoteStartTimeoutDelayMs).toHaveBeenCalledWith({
      id: 'sta_1',
      ocppProtocol: 'ocpp2.1',
    });
    m.execute.mockResolvedValue([]);
    expect(await closeExpiredRemoteStart('ses_1', ctx, pubsub)).toBe(false);
    expect(m.failUnstartedRemoteSession).not.toHaveBeenCalled();
  });

  it('fails an expired start, announces it and cancels its hold', async () => {
    m.execute.mockResolvedValue(start(330_001));
    m.failUnstartedRemoteSession.mockResolvedValue({ outcome: 'failed', session });
    m.cancelOpenSessionHold.mockRejectedValue(new Error('provider down'));
    expect(await closeExpiredRemoteStart('ses_1', ctx, pubsub)).toBe(true);
    expect(m.writeCsmsSessionAudit).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith('csms_events', ended);
    expect(m.cancelOpenSessionHold).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('keeps a start whose transaction arrived meanwhile', async () => {
    m.execute.mockResolvedValue(start(330_001));
    m.failUnstartedRemoteSession.mockResolvedValue({ outcome: 'skipped' });
    expect(await closeExpiredRemoteStart('ses_1', ctx, pubsub)).toBe(false);
    expect(m.cancelOpenSessionHold).not.toHaveBeenCalled();
  });
});

describe('endGuestStartsAfterReservation', () => {
  const place = { stationOcppId: 'CS-1', evseId: 1, reservationId: 'rsv_1' };

  it('fails every open guest start, also after a cancel that failed', async () => {
    m.execute.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    for (const paymentId of ['pi_1', 'pi_2']) {
      m.updateReturns.push([{ provider: 'stripe', paymentId, sessionToken: paymentId }]);
    }
    cancelHold.mockRejectedValueOnce(new Error('provider down'));
    await endGuestStartsAfterReservation(place, ctx);
    expect(
      cancelHold.mock.calls.map(([input]) => (input as { paymentId: string }).paymentId),
    ).toEqual(['pi_1', 'pi_2']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('never stops the start of the reservation holder', async () => {
    m.execute.mockRejectedValue(new Error('database down'));
    await expect(endGuestStartsAfterReservation(place, ctx)).resolves.toBeUndefined();
  });
});

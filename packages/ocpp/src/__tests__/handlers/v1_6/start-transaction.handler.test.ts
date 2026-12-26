// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';
import type { HandlerContext } from '../../../server/middleware/pipeline.js';

const { selectFn, executeFn, insertFn, valuesFn, clientFn } = vi.hoisted(() => ({
  selectFn: vi.fn(),
  executeFn: vi.fn(),
  insertFn: vi.fn(),
  valuesFn: vi.fn(),
  // The shared postgres client: the controller membership read and the stop claim.
  clientFn: vi.fn(),
}));

vi.mock('@evtivity/database', async () => {
  insertFn.mockReturnValue({ values: valuesFn });
  valuesFn.mockResolvedValue(undefined);
  return {
    // The real station token rule, on this file's mocked driverTokens.
    ...(await vi.importActual<Record<string, unknown>>(
      '../../../../../database/src/lib/station-token-match.js',
    )),
    ...(await vi.importActual<Record<string, unknown>>(
      '../../../../../database/src/lib/pg-errors.js',
    )),
    // The company sessions-at-once setting at its default of 1.
    getSessionsAtOncePerCard: () => Promise.resolve(1),
    db: { select: selectFn, execute: executeFn, insert: insertFn },
    client: clientFn,
    driverTokens: { id: 'id', driverId: 'driver_id', idToken: 'id_token', isActive: 'is_active' },
    drivers: { id: 'id', isActive: 'is_active' },
    guestSessions: {
      sessionToken: 'session_token',
      status: 'status',
      stationOcppId: 'station_ocpp_id',
    },
    chargingSessions: {
      id: 'id',
      tokenId: 'token_id',
      status: 'status',
      stationId: 'stationId',
      transactionId: 'transactionId',
    },
    chargingStations: { id: 'id', stationId: 'station_id' },
    authorizeAttempts: { __table: 'authorize_attempts' },
    ocpiExternalTokens: { uid: 'uid', isValid: 'is_valid', whitelist: 'whitelist' },
    isSiteFreeVendEnabledByStation: vi.fn().mockResolvedValue(false),
    isRoamingEnabled: vi.fn().mockResolvedValue(false),
  };
});

vi.mock('drizzle-orm', () => ({
  inArray: vi.fn((a: unknown, b: unknown) => ({ type: 'inArray', a, b })),
  notInArray: vi.fn((a: unknown, b: unknown) => ({ type: 'notInArray', a, b })),
  eq: vi.fn((a: unknown, b: unknown) => ({ type: 'eq', a, b })),
  and: vi.fn((...args: unknown[]) => ({ type: 'and', args })),
  ne: vi.fn((a: unknown, b: unknown) => ({ type: 'ne', a, b })),
  or: vi.fn((...args: unknown[]) => ({ type: 'or', args })),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({
      type: 'sql',
      raw: strings.join('?'),
      values,
    }),
    { raw: (s: string) => ({ type: 'sql-raw', raw: s }) },
  ),
}));

import { handleStartTransaction } from '../../../handlers/v1_6/start-transaction.handler.js';
import { isSiteFreeVendEnabledByStation } from '@evtivity/database';

const logger = pino({ level: 'silent' });

function selectResolving(rows: unknown[]): { from: ReturnType<typeof vi.fn> } {
  const whereResult = {
    limit: vi.fn().mockResolvedValue(rows),
    then: (resolve: (v: unknown) => unknown): unknown => resolve(rows),
  };
  const where = vi.fn().mockReturnValue(whereResult);
  const from = vi.fn().mockReturnValue({ where, leftJoin: vi.fn().mockReturnValue({ where }) });
  return { from };
}

function selectThrowing(err: unknown): { from: ReturnType<typeof vi.fn> } {
  const whereResult = {
    limit: vi.fn().mockRejectedValue(err),
    then: (_resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown): unknown =>
      reject(err),
  };
  const where = vi.fn().mockReturnValue(whereResult);
  const from = vi.fn().mockReturnValue({ where, leftJoin: vi.fn().mockReturnValue({ where }) });
  return { from };
}

function makeCtx(
  payload: Record<string, unknown>,
  overrides?: Partial<HandlerContext>,
): { ctx: HandlerContext; publishMock: ReturnType<typeof vi.fn> } {
  const publishMock = vi.fn().mockResolvedValue(undefined);
  const ctx: HandlerContext = {
    stationId: 'CS-001',
    stationDbId: null,
    session: {
      stationId: 'CS-001',
      stationDbId: null,
      connectedAt: new Date(),
      lastHeartbeat: new Date(),
      authenticated: true,
      pendingMessages: new Map(),
      ocppProtocol: 'ocpp1.6',
      bootStatus: null,
      readyAnnounced: false,
      dataPlan: 'wifi_or_wired',
      lastInboundAt: new Date(),
      answeredPing: false,
    },
    messageId: 'msg-1',
    action: 'StartTransaction',
    protocolVersion: 'ocpp1.6',
    payload,
    logger,
    eventBus: { publish: publishMock, subscribe: vi.fn(), drain: vi.fn(), track: vi.fn() },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
    ...overrides,
  };
  return { ctx, publishMock };
}

function lastAttemptRow(): Record<string, unknown> {
  const call = valuesFn.mock.calls.at(-1);
  return (call?.[0] ?? {}) as Record<string, unknown>;
}

function basePayload(idTag: string): Record<string, unknown> {
  return {
    connectorId: 1,
    idTag,
    meterStart: 1000,
    timestamp: '2026-02-15T10:00:00Z',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  insertFn.mockReturnValue({ values: valuesFn });
  valuesFn.mockResolvedValue(undefined);
  selectFn.mockReturnValue(selectResolving([]));
  executeFn.mockResolvedValue([{ nextval: '5000' }]);
  vi.mocked(isSiteFreeVendEnabledByStation).mockResolvedValue(false);
  clientFn.mockImplementation(clientAnswering(false));
});

/** The client of a station that is (or is not) a controller member; the stop claim wins a session. */
function clientAnswering(member: boolean): (strings: TemplateStringsArray) => Promise<unknown[]> {
  return (strings) => {
    const text = strings.join('?');
    if (text.includes('local_controller_id')) return Promise.resolve([{ member }]);
    if (text.includes('SET stopped_reason')) return Promise.resolve([{ id: 'ses_9' }]);
    return Promise.resolve([]);
  };
}

describe('OCPP 1.6 StartTransaction handler', () => {
  describe('transaction id allocation', () => {
    it('allocates a new id from the sequence when stationDbId is null', async () => {
      executeFn.mockResolvedValue([{ nextval: '5000' }]);
      const { ctx, publishMock } = makeCtx(basePayload('TAG-SEQ'));

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(5000);
      // Only the sequence SELECT runs, no UPDATE claim.
      expect(executeFn).toHaveBeenCalledTimes(1);
      expect(publishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'ocpp.TransactionEvent',
          aggregateType: 'Transaction',
          aggregateId: '5000',
          payload: expect.objectContaining({
            eventType: 'Started',
            triggerReason: 'Authorized',
            seqNo: 0,
            transactionId: '5000',
            idToken: 'TAG-SEQ',
            tokenType: 'ISO14443',
            evseId: 1,
            connectorId: 1,
            meterStart: 1000,
            timestamp: '2026-02-15T10:00:00Z',
            stationId: 'CS-001',
          }) as unknown,
        }),
        { requirePersisted: true },
      );
    });

    it('claims a waiting remote start via UPDATE when one exists', async () => {
      executeFn.mockResolvedValueOnce([]).mockResolvedValueOnce([{ transaction_id: '42' }]);
      const { ctx, publishMock } = makeCtx(basePayload('TAG-CLAIM'), { stationDbId: 'sta_1' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(42);
      // The resend lookup and the UPDATE claim run; no sequence call needed.
      expect(executeFn).toHaveBeenCalledTimes(2);
      expect(publishMock).toHaveBeenCalledWith(expect.objectContaining({ aggregateId: '42' }), {
        requirePersisted: true,
      });
    });

    it('claims only a waiting remote start on the EVSE of the reported connector', async () => {
      executeFn.mockResolvedValueOnce([]).mockResolvedValueOnce([{ transaction_id: '42' }]);
      const { ctx } = makeCtx(
        { ...basePayload('TAG-CLAIM'), connectorId: 2 },
        {
          stationDbId: 'sta_1',
        },
      );

      await handleStartTransaction(ctx);

      const claim = executeFn.mock.calls[1]?.[0] as { raw: string; values: unknown[] };
      expect(claim.raw).toContain('e.evse_id = ?');
      expect(claim.raw).toContain('pending.remote_start_id IS NOT NULL');
      expect(claim.raw).toContain("pending.status = 'active'");
      expect(claim.raw).toContain('NOT EXISTS');
      expect(claim.raw).toContain('ORDER BY pending.started_at DESC');
      // Only for the idTag the portal sent: the driver id, or the token of the
      // held reservation (1.6 idTag compares without case).
      expect(claim.raw).toContain('lower(pending.driver_id) = lower(?)');
      expect(claim.raw).toContain('lower(dt.id_token) = lower(?)');
      expect(claim.values).toEqual(['sta_1', 2, 'TAG-CLAIM', 'TAG-CLAIM']);
    });

    it('answers a resent StartTransaction with the transaction id it already has', async () => {
      executeFn.mockResolvedValueOnce([{ session_id: 'ses_1', transaction_id: '55' }]);
      const { ctx, publishMock } = makeCtx(basePayload('TAG-RESEND'), { stationDbId: 'sta_1' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(55);
      // No claim and no sequence call for a resend.
      expect(executeFn).toHaveBeenCalledTimes(1);
      const lookup = executeFn.mock.calls[0]?.[0] as { raw: string; values: unknown[] };
      expect(lookup.raw).toContain("te.event_type = 'started'");
      expect(lookup.values).toEqual(['sta_1', '2026-02-15T10:00:00Z', '1', 'TAG-RESEND', '1000']);
      expect(publishMock).toHaveBeenCalledWith(expect.objectContaining({ aggregateId: '55' }), {
        requirePersisted: true,
      });
    });

    it('does not count the resent transaction as a concurrent one', async () => {
      executeFn.mockResolvedValueOnce([{ session_id: 'ses_1', transaction_id: '55' }]);
      selectFn
        .mockReturnValueOnce(
          selectResolving([
            {
              id: 'tok_1',
              driverId: 'drv_1',
              isActive: true,
              expiresAt: null,
              revokedAt: null,
              prepaidBalanceCents: null,
            },
          ]),
        )
        .mockReturnValueOnce(selectResolving([]));
      const { ctx } = makeCtx(basePayload('TAG-RESEND'), { stationDbId: 'sta_1' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(55);
      expect(response.idTagInfo).toEqual({ status: 'Accepted' });
      // The check skips the session of transaction 55 at this station.
      const { ne } = await import('drizzle-orm');
      expect(ne).toHaveBeenCalledWith('stationId', 'sta_1');
      expect(ne).toHaveBeenCalledWith('transactionId', '55');
    });

    it('allocates a new id when the resend row has no numeric transaction id', async () => {
      executeFn
        .mockResolvedValueOnce([{ session_id: 'ses_1', transaction_id: 'abc' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ nextval: '66' }]);
      const { ctx } = makeCtx(basePayload('TAG-RESEND'), { stationDbId: 'sta_1' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(66);
    });

    it('falls back to the sequence when the UPDATE claims no row', async () => {
      executeFn
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ nextval: '77' }]);
      const { ctx } = makeCtx(basePayload('TAG-NOCLAIM'), { stationDbId: 'sta_2' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(77);
      expect(executeFn).toHaveBeenCalledTimes(3);
    });

    it('falls back to the sequence when the claimed transaction_id is not numeric', async () => {
      executeFn
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ transaction_id: 'not-a-number' }])
        .mockResolvedValueOnce([{ nextval: '88' }]);
      const { ctx } = makeCtx(basePayload('TAG-NAN'), { stationDbId: 'sta_3' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(88);
    });

    it('falls back to the sequence when the claimed transaction_id is a float', async () => {
      executeFn
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ transaction_id: '3.14' }])
        .mockResolvedValueOnce([{ nextval: '99' }]);
      const { ctx } = makeCtx(basePayload('TAG-FLOAT'), { stationDbId: 'sta_4' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(99);
    });

    it('falls back to the sequence when the claim row is undefined', async () => {
      executeFn
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([undefined])
        .mockResolvedValueOnce([{ nextval: '111' }]);
      const { ctx } = makeCtx(basePayload('TAG-UNDEF'), { stationDbId: 'sta_5' });

      const response = await handleStartTransaction(ctx);

      expect(response.transactionId).toBe(111);
    });

    it('fails the message when the sequence query returns no row', async () => {
      executeFn.mockResolvedValueOnce([]);
      const errorSpy = vi.spyOn(logger, 'error');
      const { ctx, publishMock } = makeCtx(basePayload('TAG-DEFAULT'));

      await expect(handleStartTransaction(ctx)).rejects.toThrow(
        'ocpp16_transaction_id_seq returned no value',
      );
      expect(publishMock).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    it('fails the message, without a made-up id, when the sequence query throws', async () => {
      executeFn.mockRejectedValueOnce(new Error('db down'));
      const errorSpy = vi.spyOn(logger, 'error');
      const { ctx, publishMock } = makeCtx(basePayload('TAG-TS'));

      await expect(handleStartTransaction(ctx)).rejects.toThrow('db down');
      expect(publishMock).not.toHaveBeenCalled();
      expect(insertFn).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({ stationId: 'CS-001' }),
        'StartTransaction (1.6): could not allocate a transaction id',
      );
      errorSpy.mockRestore();
    });

    it('forwards reservationId into the emitted event', async () => {
      const { ctx, publishMock } = makeCtx({ ...basePayload('TAG-RES'), reservationId: 7 });

      await handleStartTransaction(ctx);

      expect(publishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ reservationId: 7 }) as unknown,
        }),
        { requirePersisted: true },
      );
    });
  });

  describe('free-vend short-circuit', () => {
    it('returns Accepted, logs free_vend, and skips token validation', async () => {
      vi.mocked(isSiteFreeVendEnabledByStation).mockResolvedValue(true);
      const { ctx } = makeCtx(basePayload('FREE-TAG'));

      const response = await handleStartTransaction(ctx);

      expect(response).toEqual({ transactionId: 5000, idTagInfo: { status: 'Accepted' } });
      expect(lastAttemptRow()).toMatchObject({
        outcome: 'accepted',
        reason: 'free_vend',
        tokenType: 'ISO14443',
        matchedTokenId: null,
        matchedDriverId: null,
      });
      // No driver_tokens select happens on the free-vend path.
      expect(selectFn).not.toHaveBeenCalled();
    });
  });

  describe('prepaid tokens (no NoCredit in 1.6)', () => {
    const prepaidRow = (prepaidBalanceCents: number) => ({
      id: 'dtk_pp',
      driverId: 'drv_pp',
      isActive: true,
      expiresAt: null,
      revokedAt: null,
      prepaidBalanceCents,
    });

    it('Accepted with expiryDate now for a prepaid token with credit', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([prepaidRow(5000)]))
        .mockReturnValueOnce(selectResolving([])) // own station row lookup: none
        .mockReturnValueOnce(selectResolving([])); // concurrent-tx lookup: none
      const { ctx, publishMock } = makeCtx(basePayload('PREPAID-TAG'));

      const response = await handleStartTransaction(ctx);
      const info = response.idTagInfo as Record<string, unknown>;

      expect(info['status']).toBe('Accepted');
      // An accepted start carries no refusal: the payment gate stops at once.
      const event = publishMock.mock.calls[0]?.[0] as { payload: Record<string, unknown> };
      expect(event.payload).not.toHaveProperty('startRefusal');
      expect(Math.abs(Date.parse(info['expiryDate'] as string) - Date.now())).toBeLessThan(5_000);
    });

    it('Blocked with outcome no_credit when the balance is not positive', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([prepaidRow(-10)]))
        .mockReturnValueOnce(selectResolving([])) // own station row lookup: none
        .mockReturnValueOnce(selectResolving([])); // concurrent-tx lookup: none
      const { ctx, publishMock } = makeCtx(basePayload('NOCREDIT-TAG'));

      const response = await handleStartTransaction(ctx);

      expect((response.idTagInfo as Record<string, unknown>)['status']).toBe('Blocked');
      expect(lastAttemptRow()).toMatchObject({ outcome: 'no_credit', reason: 'no_credit' });
      // The Started event carries the refusal, so the payment gate waits for
      // the station to end the transaction before it stops it.
      expect(publishMock).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ eventType: 'Started', startRefusal: 'no_credit' }),
        }),
        { requirePersisted: true },
      );
    });
  });

  describe('driver_tokens validation matrix', () => {
    it('Accepted with expiryDate for an active future-expiry token', async () => {
      const future = new Date(Date.now() + 86_400_000);
      selectFn
        .mockReturnValueOnce(
          selectResolving([
            {
              id: 'dtk_ok',
              driverId: 'drv_ok',
              isActive: true,
              expiresAt: future,
              revokedAt: null,
            },
          ]),
        )
        .mockReturnValueOnce(selectResolving([])) // own station row lookup: none
        .mockReturnValueOnce(selectResolving([])); // concurrent-tx lookup: none
      const { ctx } = makeCtx(basePayload('GOOD-TAG'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({
        status: 'Accepted',
        expiryDate: future.toISOString(),
      });
      expect(lastAttemptRow()).toMatchObject({
        outcome: 'accepted',
        matchedTokenId: 'dtk_ok',
        matchedDriverId: 'drv_ok',
      });
    });

    it('Expired when the matched token expiry is in the past', async () => {
      const past = new Date(Date.now() - 60_000);
      selectFn.mockReturnValueOnce(
        selectResolving([
          { id: 'dtk_exp', driverId: 'drv_exp', isActive: true, expiresAt: past, revokedAt: null },
        ]),
      );
      const { ctx } = makeCtx(basePayload('EXP-TAG'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Expired' });
      expect(lastAttemptRow()).toMatchObject({ outcome: 'expired', reason: 'expired_at' });
    });

    it('Blocked when the matched token is inactive/revoked', async () => {
      selectFn.mockReturnValueOnce(
        selectResolving([
          { id: 'dtk_x', driverId: 'drv_x', isActive: false, expiresAt: null, revokedAt: null },
        ]),
      );
      const { ctx } = makeCtx(basePayload('INACT-TAG'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Blocked' });
      expect(lastAttemptRow()).toMatchObject({
        outcome: 'blocked',
        reason: 'inactive',
        matchedTokenId: 'dtk_x',
      });
    });
  });

  describe('driver-id fallback (drv_ prefix)', () => {
    it('Accepted for an active driver id', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([])) // driver_tokens empty
        .mockReturnValueOnce(selectResolving([{ id: 'drv_1', isActive: true }])); // drivers
      const { ctx } = makeCtx(basePayload('drv_1'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Accepted' });
      expect(lastAttemptRow()).toMatchObject({
        outcome: 'accepted',
        matchedDriverId: 'drv_1',
        matchedTokenId: null,
      });
    });

    it('Blocked for an inactive driver id with driver_inactive reason', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([]))
        .mockReturnValueOnce(selectResolving([{ id: 'drv_off', isActive: false }]));
      const { ctx } = makeCtx(basePayload('drv_off'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Blocked' });
      expect(lastAttemptRow()).toMatchObject({
        outcome: 'blocked',
        reason: 'driver_inactive',
        matchedDriverId: 'drv_off',
      });
    });

    it('falls through to guest lookup when the drv_ id is unknown', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([])) // driver_tokens
        .mockReturnValueOnce(selectResolving([])) // drivers: not found
        .mockReturnValueOnce(selectResolving([])); // guest_sessions: not found
      const { ctx } = makeCtx(basePayload('drv_missing'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Invalid' });
      expect(lastAttemptRow()).toMatchObject({ outcome: 'unknown', reason: 'token_not_found' });
    });
  });

  describe('guest_sessions fallback', () => {
    it('Invalid when no token, driver, or guest session matches', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([])) // driver_tokens
        .mockReturnValueOnce(selectResolving([])); // guest_sessions
      const { ctx } = makeCtx(basePayload('UNKNOWN'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Invalid' });
      expect(lastAttemptRow()).toMatchObject({ outcome: 'unknown', reason: 'token_not_found' });
    });

    it('Accepted (guest_session reason) when guest session is payment_authorized', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([]))
        .mockReturnValueOnce(selectResolving([{ status: 'payment_authorized' }]));
      const { ctx } = makeCtx(basePayload('GUEST-AUTH'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Accepted' });
      expect(lastAttemptRow()).toMatchObject({ outcome: 'accepted', reason: 'guest_session' });
    });

    it('Accepted when guest session is already charging', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([]))
        .mockReturnValueOnce(selectResolving([{ status: 'charging' }]));
      const { ctx } = makeCtx(basePayload('GUEST-CHARGING'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Accepted' });
      expect(lastAttemptRow()).toMatchObject({ outcome: 'accepted', reason: 'guest_session' });
    });

    it('Blocked when guest session is in a non-authorized state', async () => {
      selectFn
        .mockReturnValueOnce(selectResolving([]))
        .mockReturnValueOnce(selectResolving([{ status: 'pending' }]));
      const { ctx } = makeCtx(basePayload('GUEST-PENDING'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'Blocked' });
      expect(lastAttemptRow()).toMatchObject({ outcome: 'blocked', reason: 'guest_pending' });
    });
  });

  describe('fail-open on DB error', () => {
    it('Accepted with db_error outcome when the token query throws', async () => {
      selectFn.mockImplementationOnce(() => {
        throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
      });
      const { ctx } = makeCtx(basePayload('DB-ERR'));

      const response = await handleStartTransaction(ctx);

      // db_error keeps idTagStatus at its 'Accepted' default; matchedTokenId
      // stays null so the concurrent-tx guard is skipped.
      expect(response.idTagInfo).toEqual({ status: 'Accepted' });
      expect(lastAttemptRow()).toMatchObject({
        outcome: 'db_error',
        reason: 'db_unreachable',
        matchedTokenId: null,
      });
    });
  });

  describe('concurrent-transaction guard', () => {
    it('ConcurrentTx when the matched token already has an active session', async () => {
      const future = new Date(Date.now() + 86_400_000);
      selectFn
        .mockReturnValueOnce(
          selectResolving([
            {
              id: 'dtk_busy',
              driverId: 'drv_busy',
              isActive: true,
              expiresAt: future,
              revokedAt: null,
            },
          ]),
        )
        .mockReturnValueOnce(selectResolving([])) // own station row lookup: none
        .mockReturnValueOnce(selectResolving([{ id: 'ses_active' }]));
      const { ctx } = makeCtx(basePayload('BUSY-TAG'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({ status: 'ConcurrentTx' });
      expect(lastAttemptRow()).toMatchObject({
        outcome: 'concurrent_tx',
        reason: 'concurrent_session ses_active',
        matchedTokenId: 'dtk_busy',
      });
    });

    it('stays Accepted and warns when the concurrent-tx lookup throws', async () => {
      const future = new Date(Date.now() + 86_400_000);
      selectFn
        .mockReturnValueOnce(
          selectResolving([
            { id: 'dtk_w', driverId: 'drv_w', isActive: true, expiresAt: future, revokedAt: null },
          ]),
        )
        .mockReturnValueOnce(selectResolving([])) // own station row lookup: none
        .mockReturnValueOnce(selectThrowing(new Error('session lookup failed')));
      const warnSpy = vi.spyOn(logger, 'warn');
      const { ctx } = makeCtx(basePayload('WARN-TAG'));

      const response = await handleStartTransaction(ctx);

      expect(response.idTagInfo).toEqual({
        status: 'Accepted',
        expiryDate: future.toISOString(),
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ idToken: 'WARN-TAG' }),
        'Concurrent transaction lookup failed; keeping the decision',
      );
      warnSpy.mockRestore();
    });
  });

  describe('refused idTag of a Local Controller member (controller review M2)', () => {
    /** A start at station sta_1 (no resend, no claim, transaction 5000) with the given token rows. */
    async function startAt(
      rows: unknown[],
    ): Promise<{ response: Record<string, unknown>; stops: unknown[][]; tracked: unknown[] }> {
      executeFn
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ nextval: '5000' }]);
      selectFn.mockReturnValue(selectResolving([]));
      selectFn.mockReturnValueOnce(selectResolving(rows));
      const requestStopTransaction = vi.fn().mockResolvedValue({ status: 'Accepted' });
      const track = vi.fn();
      const { ctx } = makeCtx(basePayload('LATE-TAG'), {
        stationDbId: 'sta_1',
        dispatcher: { requestStopTransaction } as unknown as HandlerContext['dispatcher'],
      });
      ctx.eventBus = { ...ctx.eventBus, track };
      const response = await handleStartTransaction(ctx);
      for (const [work] of track.mock.calls) await work;
      return { response, stops: requestStopTransaction.mock.calls, tracked: track.mock.calls };
    }

    const inactive = [
      { id: 'dtk_x', driverId: 'drv_x', isActive: false, expiresAt: null, revokedAt: null },
    ];

    it('sends RequestStopTransaction once for a member whose idTag the CSMS refuses', async () => {
      clientFn.mockImplementation(clientAnswering(true));

      const { response, stops } = await startAt(inactive);

      expect(response.idTagInfo).toEqual({ status: 'Blocked' });
      expect(stops).toEqual([['CS-001', { transactionId: '5000' }]]);
      // The stop is claimed on the session first: stopped reason DeAuthorized, once.
      const claim = clientFn.mock.calls.find(([strings]) =>
        (strings as string[]).join('?').includes('SET stopped_reason'),
      );
      expect(claim?.slice(1)).toEqual(['DeAuthorized', 'sta_1', '5000']);
    });

    it('sends no stop when the station is not a controller member', async () => {
      const { response, stops, tracked } = await startAt(inactive);

      expect(response.idTagInfo).toEqual({ status: 'Blocked' });
      expect(tracked).toEqual([]);
      expect(stops).toEqual([]);
    });

    it('sends no stop for an accepted idTag of a member', async () => {
      clientFn.mockImplementation(clientAnswering(true));

      const { response, tracked } = await startAt([
        { id: 'dtk_a', driverId: 'drv_a', isActive: true, expiresAt: null, revokedAt: null },
      ]);

      expect(response.idTagInfo).toEqual({ status: 'Accepted' });
      expect(tracked).toEqual([]);
    });

    it('leaves a start refused for no credit to the payment gate', async () => {
      clientFn.mockImplementation(clientAnswering(true));

      const { response, tracked } = await startAt([
        {
          id: 'dtk_p',
          driverId: 'drv_p',
          isActive: true,
          expiresAt: null,
          revokedAt: null,
          prepaidBalanceCents: -10,
        },
      ]);

      expect(response.idTagInfo).toEqual({ status: 'Blocked', expiryDate: expect.any(String) });
      expect(tracked).toEqual([]);
    });
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type postgres from 'postgres';
import type { ProjectionDeps } from '../../server/projection-support/context.js';

const {
  mockRaiseUnderLimits,
  calls,
  mockFaultUnbilledSession,
  mockPublishOcppCommand,
  mockDispatchOneShot,
  mockDispatchDriver,
  mockSessionAudit,
  mockEnqueueRefusedStartStop,
  mockCardNotice,
} = vi.hoisted(() => ({
  mockRaiseUnderLimits: vi.fn(),
  calls: [] as string[],
  mockCardNotice: vi.fn(),
  mockEnqueueRefusedStartStop: vi.fn(),
  mockSessionAudit: vi.fn(),
  mockFaultUnbilledSession: vi.fn(),
  mockPublishOcppCommand: vi.fn(),
  mockDispatchOneShot: vi.fn(),
  mockDispatchDriver: vi.fn(),
}));

vi.mock('../../server/notification-dispatcher.js', () => ({
  dispatchDriverNotification: mockDispatchDriver,
  ALL_TEMPLATES_DIRS: ['templates'],
}));

vi.mock('../../server/card-limit-notice.js', () => ({
  sendSessionCardMonthlyLimitNotice: mockCardNotice,
}));

vi.mock('@evtivity/database', () => ({
  raiseUnderLimits: mockRaiseUnderLimits,
  faultUnbilledSession: mockFaultUnbilledSession,
  writeCsmsSessionAudit: mockSessionAudit,
}));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  publishOcppCommand: mockPublishOcppCommand,
  dispatchOneShotStationMessage: mockDispatchOneShot,
}));

vi.mock('@evtivity/services/refused-start-stop', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/refused-start-stop')>()),
  enqueueRefusedStartStop: mockEnqueueRefusedStartStop,
}));

const { stopSessionForPayment, costLimitReported, noteCostLimitReached, ceilingStopReason } =
  await import('../../server/session-lifecycle/payment-stop.js');

const target = {
  sessionId: 'sess-1',
  transactionId: 'tx-1',
  ocppStationId: 'CS-1',
  stationDbId: 'station-uuid',
};

function sqlText(call: unknown[]): string {
  return (call[0] as TemplateStringsArray).join('?');
}

type SqlMock = Mock<(strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>>;

interface Harness {
  deps: ProjectionDeps;
  sql: SqlMock;
  pubsub: { publish: ReturnType<typeof vi.fn> };
  logger: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
  audit: ReturnType<typeof vi.fn>;
  track: ReturnType<typeof vi.fn>;
}

function makeHarness(settingsRows: unknown[] = []): Harness {
  const sql: SqlMock = vi.fn((strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('UPDATE charging_sessions')) calls.push('claim');
    else if (text.includes('FROM settings')) {
      calls.push('settings');
      return Promise.resolve(settingsRows);
    } else if (text.includes('session_tariff_segments')) calls.push('segments');
    else calls.push('sql');
    return Promise.resolve([] as unknown[]);
  });
  const pubsub = { publish: vi.fn() };
  const logger = { error: vi.fn(), warn: vi.fn() };
  const audit = vi.fn(() => {
    calls.push('audit');
    return Promise.resolve();
  });
  const track = vi.fn();
  const deps = {
    sql,
    eventBus: { track },
    pubsub,
    logger,
    notify: { auditLinkedReservationFault: audit },
  } as unknown as ProjectionDeps;
  return { deps, sql, pubsub, logger, audit, track };
}

describe('stopSessionForPayment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    mockPublishOcppCommand.mockImplementation(() => {
      calls.push('publish');
      return Promise.resolve();
    });
    mockDispatchOneShot.mockImplementation(() => {
      calls.push('message');
      return Promise.resolve();
    });
    mockDispatchDriver.mockResolvedValue(undefined);
    mockFaultUnbilledSession.mockImplementation(() => {
      calls.push('fault');
      return Promise.resolve(true);
    });
    mockDispatchDriver.mockImplementation(() => {
      calls.push('notice');
      return Promise.resolve();
    });
    mockEnqueueRefusedStartStop.mockImplementation(() => {
      calls.push('enqueue');
      return Promise.resolve();
    });
  });

  const claimRow = {
    driver_id: 'drv-1',
    id_token: 'PREPAID-1',
    cost_ceiling_cents: 2500,
    currency: 'EUR',
    site_name: 'Main Site',
  };

  it('GuestHoldExhausted: claims the session, then publishes the stop with no message, notice or fault', async () => {
    const h = makeHarness();
    h.sql.mockImplementationOnce((strings: TemplateStringsArray) => {
      calls.push('claim');
      expect(strings.join('?')).toContain('stopped_reason IS NULL');
      return Promise.resolve([{ ...claimRow, driver_id: null, id_token: null }]);
    });
    await stopSessionForPayment(h.deps, target, 'GuestHoldExhausted');
    expect(calls).toEqual(['claim', 'publish']);
    expect(h.sql.mock.calls[0]?.slice(1)).toEqual(['GuestHoldExhausted', 'any', 'sess-1', 'any']);
    expect(mockPublishOcppCommand).toHaveBeenCalledWith(h.pubsub, {
      stationId: 'CS-1',
      action: 'RequestStopTransaction',
      payload: { transactionId: 'tx-1' },
    });
    expect(mockDispatchOneShot).not.toHaveBeenCalled();
    expect(mockDispatchDriver).not.toHaveBeenCalled();
    expect(mockFaultUnbilledSession).not.toHaveBeenCalled();
  });

  it('PrepaidCreditExhausted: claims, publishes the stop, shows the prepaid message and notifies the driver once', async () => {
    const h = makeHarness();
    h.sql.mockImplementationOnce((strings: TemplateStringsArray) => {
      calls.push('claim');
      expect(strings.join('?')).toContain('stopped_reason IS NULL');
      return Promise.resolve([claimRow]);
    });
    await stopSessionForPayment(h.deps, target, 'PrepaidCreditExhausted');
    expect(calls).toEqual(['claim', 'publish', 'settings', 'message', 'notice']);
    expect(h.sql.mock.calls[0]?.slice(1)).toEqual([
      'PrepaidCreditExhausted',
      'any',
      'sess-1',
      'any',
    ]);
    expect(mockDispatchOneShot).toHaveBeenCalledWith(
      h.pubsub,
      h.sql,
      expect.objectContaining({ state: 'prepaid_exhausted', stationOcppId: 'CS-1' }),
      expect.any(Object),
    );
    expect(mockDispatchDriver).toHaveBeenCalledWith(
      h.sql,
      'prepaid.CreditExhausted',
      'drv-1',
      {
        idToken: 'PREPAID-1',
        siteName: 'Main Site',
        stationId: 'CS-1',
        transactionId: 'tx-1',
        creditFormatted: { cents: 2500, currency: 'EUR' },
        currency: 'EUR',
      },
      ['templates'],
      h.pubsub,
    );
    expect(h.track).toHaveBeenCalledTimes(1);
    expect(mockFaultUnbilledSession).not.toHaveBeenCalled();

    // A second stop for the same session finds it claimed: no second notice.
    calls.length = 0;
    await stopSessionForPayment(h.deps, target, 'PrepaidCreditExhausted');
    expect(calls).toEqual(['claim']);
    expect(mockDispatchDriver).toHaveBeenCalledTimes(1);
  });

  it('PrepaidCreditExhausted: a token without a driver notifies nobody', async () => {
    const h = makeHarness();
    h.sql.mockImplementationOnce(() => {
      calls.push('claim');
      return Promise.resolve([{ ...claimRow, driver_id: null }]);
    });
    await stopSessionForPayment(h.deps, target, 'PrepaidCreditExhausted');
    expect(mockDispatchDriver).not.toHaveBeenCalled();
    expect(mockDispatchOneShot).toHaveBeenCalledTimes(1);
  });

  it('PrepaidCreditExhausted: a notice that fails is logged at warn', async () => {
    const h = makeHarness();
    h.sql.mockImplementationOnce(() => {
      calls.push('claim');
      return Promise.resolve([claimRow]);
    });
    mockDispatchDriver.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    await stopSessionForPayment(h.deps, target, 'PrepaidCreditExhausted');
    expect(h.track).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'sess-1' }),
        'Prepaid credit exhausted notice failed; continuing',
      );
    });
  });

  for (const reason of ['PrepaidCreditExhausted', 'GuestHoldExhausted'] as const) {
    describe(reason, () => {
      it('does nothing else when the claim returns no row', async () => {
        const h = makeHarness();
        await stopSessionForPayment(h.deps, target, reason);
        expect(calls).toEqual(['claim']);
        expect(mockPublishOcppCommand).not.toHaveBeenCalled();
        expect(mockFaultUnbilledSession).not.toHaveBeenCalled();
      });

      it('logs a failed claim and publishes nothing', async () => {
        const h = makeHarness();
        h.sql.mockImplementationOnce(() => Promise.reject(new Error('db down')));
        await stopSessionForPayment(h.deps, target, reason);
        expect(h.logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ sessionId: 'sess-1' }),
          'Failed to record the payment stop of the session',
        );
        expect(mockPublishOcppCommand).not.toHaveBeenCalled();
      });
    });
  }

  for (const [reason, state] of [
    ['PaymentFailed', 'payment_failed'],
    ['MissingPaymentMethod', 'payment_required'],
  ] as const) {
    describe(reason, () => {
      it('faults and closes segments before it publishes, then shows the message and audits', async () => {
        const h = makeHarness();
        await stopSessionForPayment(h.deps, target, reason);
        expect(calls).toEqual(['fault', 'segments', 'publish', 'settings', 'message', 'audit']);
        expect(mockDispatchOneShot).toHaveBeenCalledWith(
          h.pubsub,
          h.sql,
          {
            stationOcppId: 'CS-1',
            stationDbId: 'station-uuid',
            state,
            context: { companyName: 'EVtivity', stationOcppId: 'CS-1' },
          },
          { ttlSeconds: 30, autoClearMs: 30_000 },
        );
        expect(mockFaultUnbilledSession).toHaveBeenCalledWith(h.sql, {
          sessionId: 'sess-1',
          reason,
          endedAt: expect.any(Date) as Date,
        });
        expect(h.audit).toHaveBeenCalledWith('sess-1', `faulted: ${reason}`);
      });
    });
  }

  describe('AccountCreditLimit', () => {
    const noticeRow = { driver_id: 'drv-1', fleet_name: 'Acme', site_name: 'Main Site' };

    function accountHarness(rows: unknown[] = [noticeRow]): Harness {
      const h = makeHarness();
      h.sql.mockImplementation((strings: TemplateStringsArray) => {
        const text = strings.join('?');
        if (text.includes('FROM settings')) {
          calls.push('settings');
        } else if (text.includes('session_tariff_segments')) {
          calls.push('segments');
        } else if (text.includes('LEFT JOIN fleets')) {
          calls.push('notice-read');
          return Promise.resolve(rows);
        }
        return Promise.resolve([] as unknown[]);
      });
      return h;
    }

    it('faults before it publishes, shows the limit message and notifies the driver once', async () => {
      const h = accountHarness();
      await stopSessionForPayment(h.deps, target, 'AccountCreditLimit');
      expect(calls).toEqual([
        'fault',
        'segments',
        'publish',
        'settings',
        'message',
        'notice-read',
        'notice',
        'audit',
      ]);
      expect(mockFaultUnbilledSession).toHaveBeenCalledWith(h.sql, {
        sessionId: 'sess-1',
        reason: 'AccountCreditLimit',
        endedAt: expect.any(Date) as Date,
      });
      expect(mockDispatchOneShot).toHaveBeenCalledWith(
        h.pubsub,
        h.sql,
        expect.objectContaining({ state: 'account_credit_limit' }),
        { ttlSeconds: 30, autoClearMs: 30_000 },
      );
      expect(mockDispatchDriver).toHaveBeenCalledWith(
        h.sql,
        'payment.AccountCreditLimit',
        'drv-1',
        { fleetName: 'Acme', siteName: 'Main Site', stationId: 'CS-1', transactionId: 'tx-1' },
        ['templates'],
        h.pubsub,
      );
      expect(h.track).toHaveBeenCalledTimes(1);
    });

    it('sends no second notice when the session was already faulted', async () => {
      const h = accountHarness();
      mockFaultUnbilledSession.mockResolvedValueOnce(false);
      await stopSessionForPayment(h.deps, target, 'AccountCreditLimit');
      expect(mockDispatchDriver).not.toHaveBeenCalled();
      expect(calls).toContain('publish');
    });

    it('notifies nobody for a session without a driver', async () => {
      const h = accountHarness([{ driver_id: null, fleet_name: 'Acme', site_name: null }]);
      await stopSessionForPayment(h.deps, target, 'AccountCreditLimit');
      expect(mockDispatchDriver).not.toHaveBeenCalled();
    });

    it('logs a failed notice at warn', async () => {
      const h = accountHarness();
      mockDispatchDriver.mockRejectedValueOnce(new Error('smtp down'));
      await stopSessionForPayment(h.deps, target, 'AccountCreditLimit');
      await (h.track.mock.calls[0]?.[0] as Promise<unknown>);
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'sess-1' }),
        'Account credit limit notice failed; continuing',
      );
    });

    describe('a start the CSMS refused (startRefused)', () => {
      it('faults and notifies at once but leaves the stop and the message to the delayed job', async () => {
        const h = accountHarness();
        await stopSessionForPayment(h.deps, target, 'AccountCreditLimit', { startRefused: true });
        expect(calls).toEqual(['fault', 'segments', 'enqueue', 'notice-read', 'notice', 'audit']);
        expect(mockEnqueueRefusedStartStop).toHaveBeenCalledWith(target, 'account_credit_limit');
        expect(mockPublishOcppCommand).not.toHaveBeenCalled();
        expect(mockDispatchOneShot).not.toHaveBeenCalled();
        expect(mockSessionAudit).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'faulted',
            notes:
              'Start refused: RequestStopTransaction for transaction tx-1 in 30 s unless the station ends it',
          }),
          undefined,
          h.logger,
        );
      });

      it('stops at once when the delayed job cannot be queued', async () => {
        const h = accountHarness();
        mockEnqueueRefusedStartStop.mockRejectedValueOnce(new Error('NOPERM'));
        await stopSessionForPayment(h.deps, target, 'AccountCreditLimit', { startRefused: true });
        expect(calls.slice(0, 3)).toEqual(['fault', 'segments', 'publish']);
        expect(mockDispatchOneShot).toHaveBeenCalledWith(
          h.pubsub,
          h.sql,
          expect.objectContaining({ state: 'account_credit_limit' }),
          { ttlSeconds: 30, autoClearMs: 30_000 },
        );
        expect(h.logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ sessionId: 'sess-1' }),
          'Refused start stop not queued; stopping the transaction now',
        );
      });

      it('queues nothing for a transaction the station already ended', async () => {
        const h = accountHarness();
        await stopSessionForPayment(h.deps, target, 'AccountCreditLimit', {
          startRefused: true,
          transactionEnded: true,
        });
        expect(mockEnqueueRefusedStartStop).not.toHaveBeenCalled();
        expect(mockPublishOcppCommand).not.toHaveBeenCalled();
      });

      it('never defers another reason, or an accepted start', async () => {
        const h = accountHarness();
        await stopSessionForPayment(h.deps, target, 'PaymentFailed', { startRefused: true });
        await stopSessionForPayment(h.deps, target, 'AccountCreditLimit');
        expect(mockEnqueueRefusedStartStop).not.toHaveBeenCalled();
        expect(mockPublishOcppCommand).toHaveBeenCalledTimes(2);
      });
    });

    describe('at the ceiling (plan S8)', () => {
      function ceilingHarness(claimed: boolean): Harness {
        const h = accountHarness();
        const read = h.sql.getMockImplementation();
        h.sql.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
          if (strings.join('?').includes('SET stopped_reason')) {
            calls.push('claim');
            return Promise.resolve(claimed ? [claimRow] : []);
          }
          return read != null ? read(strings, ...values) : Promise.resolve([]);
        });
        return h;
      }

      it('claims the session without a fault, publishes, then shows the message and notifies', async () => {
        const h = ceilingHarness(true);
        await stopSessionForPayment(h.deps, target, 'AccountCreditLimit', { atCeiling: true });
        expect(calls).toEqual(['claim', 'publish', 'settings', 'message', 'notice-read', 'notice']);
        expect(h.sql.mock.calls[0]?.slice(1)).toEqual([
          'AccountCreditLimit',
          'any',
          'sess-1',
          'any',
        ]);
        expect(mockFaultUnbilledSession).not.toHaveBeenCalled();
        expect(mockDispatchOneShot).toHaveBeenCalledWith(
          h.pubsub,
          h.sql,
          expect.objectContaining({ state: 'account_credit_limit' }),
          expect.any(Object),
        );
        expect(mockDispatchDriver).toHaveBeenCalledWith(
          h.sql,
          'payment.AccountCreditLimit',
          'drv-1',
          expect.objectContaining({ fleetName: 'Acme' }),
          ['templates'],
          h.pubsub,
        );
        expect(h.audit).not.toHaveBeenCalled();
      });

      it('sends nothing when another call claimed the session', async () => {
        const h = ceilingHarness(false);
        await stopSessionForPayment(h.deps, target, 'AccountCreditLimit', { atCeiling: true });
        expect(calls).toEqual(['claim']);
        expect(mockPublishOcppCommand).not.toHaveBeenCalled();
        expect(mockDispatchDriver).not.toHaveBeenCalled();
      });
    });
  });

  describe('session audit', () => {
    it('writes one faulted row for a payment fault, noting the stop it sent', async () => {
      const h = makeHarness();
      await stopSessionForPayment(h.deps, target, 'PaymentFailed');
      expect(mockSessionAudit).toHaveBeenCalledTimes(1);
      expect(mockSessionAudit).toHaveBeenCalledWith(
        {
          sessionId: 'sess-1',
          action: 'faulted',
          actor: 'ocpp',
          actorLabel: 'PaymentFailed',
          before: { status: 'active' },
          after: { status: 'faulted', stoppedReason: 'PaymentFailed', finalCostCents: 0 },
          notes: 'RequestStopTransaction sent for transaction tx-1',
        },
        undefined,
        h.logger,
      );
    });

    it('writes the faulted row without a stop note when the publish fails', async () => {
      const h = makeHarness();
      mockPublishOcppCommand.mockRejectedValueOnce(new Error('redis down'));
      await stopSessionForPayment(h.deps, target, 'AccountCreditLimit');
      expect(mockSessionAudit.mock.calls[0]?.[0]).toMatchObject({
        action: 'faulted',
        actorLabel: 'AccountCreditLimit',
        notes: null,
      });
    });

    it('writes stopped_by_csms with the claimed reason for a ceiling stop', async () => {
      const h = makeHarness();
      h.sql.mockImplementationOnce(() => Promise.resolve([{ ...claimRow, driver_id: null }]));
      await stopSessionForPayment(h.deps, target, 'GuestHoldExhausted');
      expect(mockSessionAudit).toHaveBeenCalledWith(
        {
          sessionId: 'sess-1',
          action: 'stopped_by_csms',
          actor: 'ocpp',
          actorLabel: 'GuestHoldExhausted',
          before: { stoppedReason: null },
          after: {
            command: 'RequestStopTransaction',
            transactionId: 'tx-1',
            stoppedReason: 'GuestHoldExhausted',
          },
        },
        undefined,
        h.logger,
      );
    });

    it('writes stopped_by_csms for an anonymous stop', async () => {
      const h = makeHarness();
      await stopSessionForPayment(h.deps, target, 'AnonymousSession');
      expect(mockSessionAudit.mock.calls[0]?.[0]).toMatchObject({
        action: 'stopped_by_csms',
        before: null,
        after: { command: 'RequestStopTransaction', reason: 'AnonymousSession' },
      });
    });

    it('writes nothing when the fault changed no row and no stop went out', async () => {
      const h = makeHarness();
      mockFaultUnbilledSession.mockResolvedValueOnce(false);
      await stopSessionForPayment(h.deps, target, 'PaymentFailed', { transactionEnded: true });
      expect(mockSessionAudit).not.toHaveBeenCalled();
    });

    it('writes nothing when another call claimed the ceiling stop', async () => {
      const h = makeHarness();
      await stopSessionForPayment(h.deps, target, 'PrepaidCreditExhausted');
      expect(mockSessionAudit).not.toHaveBeenCalled();
    });
  });

  it('skips the audit when the session was not faulted', async () => {
    const h = makeHarness();
    mockFaultUnbilledSession.mockResolvedValueOnce(false);
    await stopSessionForPayment(h.deps, target, 'PaymentFailed');
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('leaves the session faulted when the stop publish fails', async () => {
    const h = makeHarness();
    mockPublishOcppCommand.mockImplementationOnce(() => {
      calls.push('publish');
      return Promise.reject(new Error('redis down'));
    });
    await stopSessionForPayment(h.deps, target, 'PaymentFailed');
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) as Error }),
      'Failed to publish RequestStopTransaction',
    );
    expect(calls).toEqual(['fault', 'segments', 'publish', 'settings', 'message', 'audit']);
    await expect(mockFaultUnbilledSession.mock.results[0]?.value).resolves.toBe(true);
  });

  it('logs a station message failure at warn and still faults', async () => {
    const h = makeHarness();
    mockDispatchOneShot.mockRejectedValueOnce(new Error('render failed'));
    await stopSessionForPayment(h.deps, target, 'MissingPaymentMethod');
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'payment_required' }),
      'Failed to publish payment-failure display message',
    );
    expect(mockFaultUnbilledSession).toHaveBeenCalled();
  });

  it('only publishes and shows the message for an anonymous session', async () => {
    const h = makeHarness();
    await stopSessionForPayment(h.deps, target, 'AnonymousSession');
    expect(calls).toEqual(['publish', 'settings', 'message']);
    expect(mockDispatchOneShot.mock.calls[0]?.[2]).toMatchObject({ state: 'unauthorized' });
  });

  it('publishes and shows the guest message for an unauthorized guest, with no eager fault', async () => {
    const h = makeHarness();
    await stopSessionForPayment(h.deps, target, 'GuestPaymentNotAuthorized');
    expect(calls).toEqual(['publish', 'settings', 'message']);
    expect(mockDispatchOneShot.mock.calls[0]?.[2]).toMatchObject({ state: 'guest_unauthorized' });
    expect(mockFaultUnbilledSession).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('logs a failed eager fault, still publishes the stop and skips the audit', async () => {
    const h = makeHarness();
    mockFaultUnbilledSession.mockRejectedValueOnce(new Error('db down'));
    await stopSessionForPayment(h.deps, target, 'PaymentFailed');
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-1', reason: 'PaymentFailed' }),
      'Failed to mark session faulted',
    );
    expect(calls).toEqual(['publish', 'settings', 'message']);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('passes the company name, support phone and message TTL from settings', async () => {
    const h = makeHarness([
      { key: 'company.name', value: 'Acme Charging' },
      { key: 'company.supportPhone', value: '+1 555 0100' },
      { key: 'stationMessage.eventMessageTtlSeconds', value: 45 },
    ]);
    await stopSessionForPayment(h.deps, target, 'PaymentFailed');
    expect(sqlText(h.sql.mock.calls[1] as unknown[])).toContain('FROM settings');
    expect(mockDispatchOneShot).toHaveBeenCalledWith(
      h.pubsub,
      h.sql,
      {
        stationOcppId: 'CS-1',
        stationDbId: 'station-uuid',
        state: 'payment_failed',
        context: {
          companyName: 'Acme Charging',
          stationOcppId: 'CS-1',
          supportPhone: '+1 555 0100',
        },
      },
      { ttlSeconds: 45, autoClearMs: 45_000 },
    );
  });

  for (const ttl of [0, -5]) {
    it(`falls back to the default TTL for a stored TTL of ${String(ttl)}`, async () => {
      const h = makeHarness([{ key: 'stationMessage.eventMessageTtlSeconds', value: ttl }]);
      await stopSessionForPayment(h.deps, target, 'PaymentFailed');
      expect(mockDispatchOneShot.mock.calls[0]?.[3]).toEqual({
        ttlSeconds: 30,
        autoClearMs: 30_000,
      });
    });
  }

  describe('noteCostLimitReached', () => {
    it('claims a prepaid session with the stop claim, then shows the message and notifies, without a stop', async () => {
      const h = makeHarness();
      h.sql.mockImplementationOnce((strings: TemplateStringsArray) => {
        calls.push('claim');
        const text = strings.join('?');
        expect(text).toContain('stopped_reason IS NULL');
        expect(text).toContain('token_id IS NOT NULL AND cost_ceiling_cents IS NOT NULL');
        expect(text).toContain("billing_mode IS DISTINCT FROM 'account'");
        return Promise.resolve([claimRow]);
      });
      await noteCostLimitReached(h.deps, target);
      expect(calls).toEqual(['claim', 'settings', 'message', 'notice']);
      expect(h.sql.mock.calls[0]?.slice(1)).toEqual([
        'PrepaidCreditExhausted',
        'prepaid',
        'sess-1',
        'prepaid',
      ]);
      expect(mockPublishOcppCommand).not.toHaveBeenCalled();
      expect(mockDispatchOneShot).toHaveBeenCalledWith(
        h.pubsub,
        h.sql,
        expect.objectContaining({ state: 'prepaid_exhausted' }),
        expect.any(Object),
      );
      expect(mockDispatchDriver).toHaveBeenCalledWith(
        h.sql,
        'prepaid.CreditExhausted',
        'drv-1',
        expect.objectContaining({ creditFormatted: { cents: 2500, currency: 'EUR' } }),
        ['templates'],
        h.pubsub,
      );

      // A later CSMS stop finds the session claimed: no stop, no second notice.
      calls.length = 0;
      await stopSessionForPayment(h.deps, target, 'PrepaidCreditExhausted');
      expect(calls).toEqual(['claim']);
      expect(mockDispatchDriver).toHaveBeenCalledTimes(1);
      expect(mockDispatchOneShot).toHaveBeenCalledTimes(1);
    });

    /** A session no prepaid claim takes, billed as given, with the money limit it stops for. */
    function limited(billingMode: string | null, limit: string | null): Harness {
      const h = makeHarness();
      mockRaiseUnderLimits.mockResolvedValue({ raised: limit == null, stopFor: limit });
      h.sql.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?');
        if (text.includes('SELECT billing_mode FROM')) {
          return Promise.resolve([{ billing_mode: billingMode }]);
        }
        if (text.includes('UPDATE charging_sessions') && text.includes('stopped_reason')) {
          calls.push(`claim ${String(values[0])}`);
          return Promise.resolve(values[0] === 'PrepaidCreditExhausted' ? [] : [claimRow]);
        }
        return Promise.resolve([]);
      });
      return h;
    }

    it.each([
      ['account', 'fleet_credit', 'AccountCreditLimit'],
      ['account', 'fleet_spend', 'UsageLimit'],
      ['account', 'member_spend', 'UsageLimit'],
      ['account', 'card_spend', 'CardMonthlyLimit'],
      ['card', 'card_spend', 'CardMonthlyLimit'],
    ])(
      'stops a session paid by %s whose %s limit leaves nothing, as %s',
      async (mode, limit, reason) => {
        const h = limited(mode, limit);
        await noteCostLimitReached(h.deps, target);
        expect(calls.filter((c) => c.startsWith('claim'))).toEqual([
          'claim PrepaidCreditExhausted',
          `claim ${reason}`,
        ]);
        // The claim records the request, so a stop that is lost on its way is repeated.
        const claim = h.sql.mock.calls.find((c) => c[1] === reason) ?? [];
        expect(sqlText(claim)).toMatch(/stop_requested_at = CASE WHEN \? = 'any' THEN now\(\)/);
        expect(claim[2]).toBe('any');
        expect(mockPublishOcppCommand).toHaveBeenCalledTimes(1);
        expect(mockPublishOcppCommand).toHaveBeenCalledWith(
          h.pubsub,
          expect.objectContaining({ action: 'RequestStopTransaction' }),
        );
      },
    );

    it('sends no stop for a transaction the station ended at the limit', async () => {
      const h = limited('account', 'fleet_credit');
      await noteCostLimitReached(h.deps, target, { transactionEnded: true });
      expect(calls).toContain('claim AccountCreditLimit');
      expect(mockPublishOcppCommand).not.toHaveBeenCalled();
    });

    it('leaves a session alone whose ceiling was raised at the report', async () => {
      const h = limited('account', 'fleet_credit');
      await noteCostLimitReached(h.deps, target, { accountCeilingRaised: true });
      // Only the prepaid claim ran (a prepaid session is unchanged).
      expect(calls).toEqual(['claim PrepaidCreditExhausted']);
      expect(mockPublishOcppCommand).not.toHaveBeenCalled();
    });

    it.each([
      ['a session of a guest', null, 'fleet_credit'],
      ['a session whose limit leaves room', 'account', null],
      ['a session its driver pays without an RFID card limit', 'card', null],
    ])('never stops %s', async (_case, mode, limit) => {
      const h = limited(mode, limit);
      await noteCostLimitReached(h.deps, target);
      expect(calls).toEqual(['claim PrepaidCreditExhausted']);
      expect(mockPublishOcppCommand).not.toHaveBeenCalled();
    });

    it('stops nothing when the limit cannot be read: the next reading decides', async () => {
      const h = limited('account', 'fleet_credit');
      mockRaiseUnderLimits.mockRejectedValue(new Error('db down'));
      await expect(noteCostLimitReached(h.deps, target)).rejects.toThrow('db down');
      expect(mockPublishOcppCommand).not.toHaveBeenCalled();
    });

    it('throws a failed claim to the caller', async () => {
      const h = makeHarness();
      const lost = new Error('connection lost');
      h.sql.mockImplementationOnce(() => Promise.reject(lost));
      await expect(noteCostLimitReached(h.deps, target)).rejects.toBe(lost);
      expect(mockDispatchDriver).not.toHaveBeenCalled();
    });
  });
});

describe('ceilingStopReason', () => {
  it('derives the stop reason from how the session is paid', () => {
    expect(ceilingStopReason({ billingMode: 'account', tokenId: 'tok-1' })).toBe(
      'AccountCreditLimit',
    );
    expect(ceilingStopReason({ billingMode: null, tokenId: 'tok-1' })).toBe(
      'PrepaidCreditExhausted',
    );
    expect(ceilingStopReason({ billingMode: null, tokenId: null })).toBe('GuestHoldExhausted');
    expect(ceilingStopReason({ billingMode: 'card', tokenId: null })).toBe('GuestHoldExhausted');
  });

  it('names the limit the session stops for', () => {
    const account = { billingMode: 'account', tokenId: 'tok-1' };
    expect(ceilingStopReason({ ...account, limit: 'card_spend' })).toBe('CardMonthlyLimit');
    expect(ceilingStopReason({ ...account, billingMode: 'card', limit: 'card_spend' })).toBe(
      'CardMonthlyLimit',
    );
    expect(ceilingStopReason({ ...account, limit: 'fleet_spend' })).toBe('UsageLimit');
    expect(ceilingStopReason({ ...account, limit: 'member_spend' })).toBe('UsageLimit');
    expect(ceilingStopReason({ ...account, limit: 'fleet_credit' })).toBe('AccountCreditLimit');
  });
});

describe('costLimitReported', () => {
  it('is true when a CostLimitReached event exists for the session', async () => {
    const sql = vi.fn().mockResolvedValue([{ '?column?': 1 }]);
    await expect(costLimitReported(sql as unknown as postgres.Sql, 'sess-1')).resolves.toBe(true);
    const call = sql.mock.calls[0] as unknown[];
    expect(sqlText(call)).toContain("trigger_reason = 'CostLimitReached'");
    expect(call.slice(1)).toEqual(['sess-1']);
  });

  it('is false when none exists', async () => {
    const sql = vi.fn().mockResolvedValue([]);
    await expect(costLimitReported(sql as unknown as postgres.Sql, 'sess-1')).resolves.toBe(false);
  });
});

describe('RFID card monthly limit member notice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    mockPublishOcppCommand.mockResolvedValue(undefined);
    mockDispatchOneShot.mockResolvedValue(undefined);
    mockCardNotice.mockResolvedValue(undefined);
  });

  it('sends the notice once from the call that faulted the session at its start', async () => {
    mockFaultUnbilledSession.mockResolvedValueOnce(true);
    const h = makeHarness();
    await stopSessionForPayment(h.deps, target, 'CardMonthlyLimit');
    expect(mockCardNotice).toHaveBeenCalledTimes(1);
    expect(mockCardNotice).toHaveBeenCalledWith(h.deps, 'sess-1', 'CS-1');
    expect(h.track).toHaveBeenCalled();
  });

  it('sends nothing when another call already faulted the session', async () => {
    mockFaultUnbilledSession.mockResolvedValueOnce(false);
    const h = makeHarness();
    await stopSessionForPayment(h.deps, target, 'CardMonthlyLimit');
    expect(mockCardNotice).not.toHaveBeenCalled();
  });

  it('sends the notice from the call that claimed a stop at the session ceiling', async () => {
    const h = makeHarness();
    h.sql.mockImplementationOnce(() =>
      Promise.resolve([{ driver_id: 'drv-1', id_token: 'CARD-1', cost_ceiling_cents: 900 }]),
    );
    await stopSessionForPayment(h.deps, target, 'CardMonthlyLimit', { atCeiling: true });
    expect(mockCardNotice).toHaveBeenCalledWith(h.deps, 'sess-1', 'CS-1');
  });

  it('sends nothing for a fleet credit limit stop', async () => {
    mockFaultUnbilledSession.mockResolvedValueOnce(true);
    const h = makeHarness();
    await stopSessionForPayment(h.deps, target, 'AccountCreditLimit');
    expect(mockCardNotice).not.toHaveBeenCalled();
  });
});

describe('usage limit and charge scope stops', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    mockPublishOcppCommand.mockImplementation(() => {
      calls.push('publish');
      return Promise.resolve();
    });
    mockDispatchOneShot.mockImplementation(() => {
      calls.push('message');
      return Promise.resolve();
    });
    mockFaultUnbilledSession.mockImplementation(() => {
      calls.push('fault');
      return Promise.resolve(true);
    });
    mockDispatchDriver.mockImplementation(() => {
      calls.push('notice');
      return Promise.resolve();
    });
    mockEnqueueRefusedStartStop.mockImplementation(() => {
      calls.push('enqueue');
      return Promise.resolve();
    });
  });

  for (const [reason, state] of [
    ['CardChargeScope', 'card_charge_scope'],
    ['UsageLimit', 'usage_limit'],
  ] as const) {
    describe(reason, () => {
      it('faults unbilled and closes segments before it publishes, then shows its message', async () => {
        const h = makeHarness();
        await stopSessionForPayment(h.deps, target, reason);
        expect(calls).toEqual(['fault', 'segments', 'publish', 'settings', 'message', 'audit']);
        expect(mockFaultUnbilledSession).toHaveBeenCalledWith(h.sql, {
          sessionId: 'sess-1',
          reason,
          endedAt: expect.any(Date) as Date,
        });
        expect(mockPublishOcppCommand).toHaveBeenCalledWith(h.pubsub, {
          stationId: 'CS-1',
          action: 'RequestStopTransaction',
          payload: { transactionId: 'tx-1' },
        });
        expect(mockDispatchOneShot).toHaveBeenCalledWith(
          h.pubsub,
          h.sql,
          expect.objectContaining({ state, stationOcppId: 'CS-1' }),
          { ttlSeconds: 30, autoClearMs: 30_000 },
        );
        expect(h.audit).toHaveBeenCalledWith('sess-1', `faulted: ${reason}`);
        expect(mockDispatchDriver).not.toHaveBeenCalled();
        expect(mockCardNotice).not.toHaveBeenCalled();
      });

      it('a refused start waits for the station: the stop and its message go to the delayed job', async () => {
        const h = makeHarness();
        await stopSessionForPayment(h.deps, target, reason, { startRefused: true });
        expect(calls).toEqual(['fault', 'segments', 'enqueue', 'audit']);
        expect(mockEnqueueRefusedStartStop).toHaveBeenCalledWith(target, state);
        expect(mockPublishOcppCommand).not.toHaveBeenCalled();
        expect(mockDispatchOneShot).not.toHaveBeenCalled();
      });

      it('a refused start stops at once with its message when the job cannot be queued', async () => {
        const h = makeHarness();
        mockEnqueueRefusedStartStop.mockRejectedValueOnce(new Error('NOPERM'));
        await stopSessionForPayment(h.deps, target, reason, { startRefused: true });
        expect(calls).toEqual(['fault', 'segments', 'publish', 'settings', 'message', 'audit']);
        expect(mockDispatchOneShot).toHaveBeenCalledWith(
          h.pubsub,
          h.sql,
          expect.objectContaining({ state }),
          expect.any(Object),
        );
      });

      it('sends no stop for a transaction the station already ended', async () => {
        const h = makeHarness();
        await stopSessionForPayment(h.deps, target, reason, {
          startRefused: true,
          transactionEnded: true,
        });
        expect(mockEnqueueRefusedStartStop).not.toHaveBeenCalled();
        expect(mockPublishOcppCommand).not.toHaveBeenCalled();
        expect(mockFaultUnbilledSession).toHaveBeenCalledTimes(1);
      });
    });
  }

  describe('UsageLimit at the ceiling (energy or spending limit while charging)', () => {
    function claimHarness(claimed: boolean): Harness {
      const h = makeHarness();
      const read = h.sql.getMockImplementation();
      h.sql.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
        if (strings.join('?').includes('SET stopped_reason')) {
          calls.push('claim');
          return Promise.resolve(
            claimed ? [{ driver_id: 'drv-1', id_token: 'CARD-1', cost_ceiling_cents: 900 }] : [],
          );
        }
        return read != null ? read(strings, ...values) : Promise.resolve([]);
      });
      return h;
    }

    it('claims the stop without a fault (billed up to the stop), publishes, then shows usage_limit', async () => {
      const h = claimHarness(true);
      await stopSessionForPayment(h.deps, target, 'UsageLimit', { atCeiling: true });
      expect(calls).toEqual(['claim', 'publish', 'settings', 'message']);
      expect(h.sql.mock.calls[0]?.slice(1)).toEqual(['UsageLimit', 'any', 'sess-1', 'any']);
      expect(mockFaultUnbilledSession).not.toHaveBeenCalled();
      expect(mockDispatchOneShot).toHaveBeenCalledWith(
        h.pubsub,
        h.sql,
        expect.objectContaining({ state: 'usage_limit' }),
        expect.any(Object),
      );
      expect(h.audit).not.toHaveBeenCalled();
    });

    it('sends nothing when another call claimed the stop', async () => {
      const h = claimHarness(false);
      await stopSessionForPayment(h.deps, target, 'UsageLimit', { atCeiling: true });
      expect(calls).toEqual(['claim']);
      expect(mockPublishOcppCommand).not.toHaveBeenCalled();
      expect(mockDispatchOneShot).not.toHaveBeenCalled();
    });
  });
});

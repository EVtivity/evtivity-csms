// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import type postgres from 'postgres';
import type { EventBus, Logger, PubSubClient } from '@evtivity/lib';
const {
  mockCancelOpenSessionHold,
  mockFailGuestSessionOfFaultedSession,
  mockNotifySessionEndFailed,
  mockSessionAudit,
} = vi.hoisted(() => ({
  mockCancelOpenSessionHold: vi.fn(),
  mockFailGuestSessionOfFaultedSession: vi.fn().mockResolvedValue(false),
  mockNotifySessionEndFailed: vi.fn(),
  mockSessionAudit: vi.fn(),
}));
const mockOcpiSessionPush = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  writeCsmsSessionAudit: mockSessionAudit,
  publishOcpiSessionPush: mockOcpiSessionPush,
}));
vi.mock('@evtivity/payments', () => ({
  cancelOpenSessionHold: mockCancelOpenSessionHold,
  failGuestSessionOfFaultedSession: mockFailGuestSessionOfFaultedSession,
}));
vi.mock('../server/session-end-alert.js', () => ({
  notifySessionEndFailed: mockNotifySessionEndFailed,
}));
vi.mock('../lib/payments.js', () => ({ paymentContext: () => ({ registry: 'registry' }) }));
const mockClaimSessionsLostAtBoot = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ claimed: [], kept: [] }),
);
vi.mock('../server/session-lifecycle/boot-lost-sessions.js', () => ({
  claimSessionsLostAtBoot: mockClaimSessionsLostAtBoot,
}));

import {
  giveUpSessionEnd,
  requestCsmsSessionEnd,
  startSessionEndSweep,
  subscribeSessionEndRequests,
  sweepSessionEndRequests,
  SESSION_ENDED_BY_CSMS,
} from '../server/csms-session-end.js';

function makeSql(rows: Record<string, unknown>[]): {
  sql: postgres.Sql;
  calls: Array<{ text: string; values: unknown[] }>;
} {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?'), values });
    return Promise.resolve(rows);
  };
  return { sql: fn as unknown as postgres.Sql, calls };
}

function makeBus(): EventBus & { publish: ReturnType<typeof vi.fn> } {
  return {
    publish: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn(),
    drain: vi.fn(),
    track: <T>(work: Promise<T>) => work,
  };
}

const claimedRow = {
  transaction_id: 'tx-1',
  last_report_at: new Date('2026-06-01T01:00:00Z'),
  station_ocpp_id: 'CS-001',
  next_seq_no: '3',
};

describe('requestCsmsSessionEnd', () => {
  it('claims an active session and publishes an Ended-shaped CSMS end at its last update', async () => {
    const { sql, calls } = makeSql([claimedRow]);
    const bus = makeBus();

    expect(await requestCsmsSessionEnd(sql, bus, 'ses_1', 'GhostRecovered')).toBe(true);

    const text = calls[0]?.text ?? '';
    expect(text).toContain('SET stopped_reason = ?');
    expect(text).toContain('end_request_reason = ?');
    expect(text).toContain('end_claimed_at = now()');
    expect(text).toContain("cs.status = 'active'");
    expect(text).toContain('cs.end_claimed_at IS NULL');
    expect(text).toContain('end_attempts = cs.end_attempts + 1');
    expect(text).toContain('cs.end_attempts < ?');
    expect(calls[0]?.values).toEqual(['GhostRecovered', 'GhostRecovered', 'ses_1', 5, 300]);
    expect(bus.publish).toHaveBeenCalledWith({
      eventType: SESSION_ENDED_BY_CSMS,
      aggregateType: 'Transaction',
      aggregateId: 'tx-1',
      payload: {
        eventType: 'Ended',
        stationId: 'CS-001',
        transactionId: 'tx-1',
        seqNo: 3,
        triggerReason: 'AbnormalCondition',
        timestamp: '2026-06-01T01:00:00.000Z',
        stoppedReason: 'GhostRecovered',
      },
    });
  });

  it('publishes nothing when the session is not active or already claimed', async () => {
    const { sql } = makeSql([]);
    const bus = makeBus();
    expect(await requestCsmsSessionEnd(sql, bus, 'ses_1', 'Superseded')).toBe(false);
    expect(bus.publish).not.toHaveBeenCalled();
  });
});

describe('subscribeSessionEndRequests', () => {
  async function subscribed(rows: Record<string, unknown>[]) {
    let handler: ((raw: string) => void) | null = null;
    const pubsub = {
      subscribe: vi.fn((_channel: string, cb: (raw: string) => void) => {
        handler = cb;
        return Promise.resolve({ unsubscribe: vi.fn() });
      }),
    } as unknown as PubSubClient;
    const logger = { warn: vi.fn(), error: vi.fn() } as unknown as Logger & {
      warn: ReturnType<typeof vi.fn>;
    };
    const bus = makeBus();
    await subscribeSessionEndRequests(pubsub, makeSql(rows).sql, bus, logger);
    expect(pubsub.subscribe).toHaveBeenCalledWith('session_end_requests', expect.any(Function));
    return { send: (raw: string) => handler?.(raw), bus, logger };
  }

  it('ends the requested session', async () => {
    const { send, bus } = await subscribed([claimedRow]);
    send(JSON.stringify({ sessionId: 'ses_1', reason: 'GhostRecovered' }));
    await vi.waitFor(() => {
      expect(bus.publish).toHaveBeenCalledTimes(1);
    });
  });

  it('ends a session an operator ended without its offline station', async () => {
    const { send, bus } = await subscribed([claimedRow]);
    send(JSON.stringify({ sessionId: 'ses_1', reason: 'OperatorEnded' }));
    await vi.waitFor(() => {
      expect(bus.publish).toHaveBeenCalledTimes(1);
    });
    expect(bus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          eventType: 'Ended',
          stoppedReason: 'OperatorEnded',
        }) as unknown,
      }),
    );
  });

  it('logs and ignores a malformed request', async () => {
    const { send, bus, logger } = await subscribed([claimedRow]);
    send(JSON.stringify({ sessionId: 'ses_1', reason: 'StaleSession' }));
    send('not json');
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(bus.publish).not.toHaveBeenCalled();
  });
});

describe('sweepSessionEndRequests', () => {
  /** The pending-request query answers `pending`; every claim answers `claims`. */
  function sweepSql(
    pending: Record<string, unknown>[],
    claims: Record<string, unknown>[],
  ): { sql: postgres.Sql; calls: string[] } {
    const calls: string[] = [];
    const fn = (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      calls.push(text);
      return Promise.resolve(text.includes('SELECT id, end_request_reason') ? pending : claims);
    };
    return { sql: fn as unknown as postgres.Sql, calls };
  }
  const makeLogger = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() });

  it('ends each pending request nobody holds a lease on', async () => {
    const { sql, calls } = sweepSql(
      [
        { id: 'ses_1', end_request_reason: 'GhostRecovered' },
        { id: 'ses_2', end_request_reason: 'Superseded' },
        { id: 'ses_3', end_request_reason: 'OperatorEnded' },
      ],
      [claimedRow],
    );
    const bus = makeBus();
    expect(await sweepSessionEndRequests(sql, bus, makeLogger() as unknown as Logger)).toBe(3);
    expect(calls[0]).toContain("status = 'active'");
    expect(calls[0]).toContain('end_request_reason IS NOT NULL');
    expect(calls[0]).toContain('end_claimed_at IS NULL');
    expect(bus.publish).toHaveBeenCalledTimes(3);
  });

  it('skips an unknown reason and a request another pod claimed', async () => {
    const { sql } = sweepSql(
      [
        { id: 'ses_1', end_request_reason: 'Other' },
        { id: 'ses_2', end_request_reason: 'GhostRecovered' },
      ],
      [],
    );
    const bus = makeBus();
    const log = makeLogger();
    expect(await sweepSessionEndRequests(sql, bus, log as unknown as Logger)).toBe(0);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it('claims the sessions lost at boot before it reads the pending requests', async () => {
    const order: string[] = [];
    mockClaimSessionsLostAtBoot.mockImplementationOnce(() => {
      order.push('claim');
      return Promise.resolve({ claimed: ['ses_lost'], kept: ['ses_kept'] });
    });
    const fn = (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      if (text.includes('SELECT id, end_request_reason')) {
        order.push('pending');
        return Promise.resolve([{ id: 'ses_lost', end_request_reason: 'PowerLoss' }]);
      }
      order.push('end');
      return Promise.resolve([claimedRow]);
    };
    const bus = makeBus();
    const log = makeLogger();
    expect(
      await sweepSessionEndRequests(fn as unknown as postgres.Sql, bus, log as unknown as Logger),
    ).toBe(1);
    expect(order).toEqual(['claim', 'pending', 'end']);
    expect(bus.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: SESSION_ENDED_BY_CSMS,
        payload: expect.objectContaining({ stoppedReason: 'PowerLoss' }),
      }),
    );
    expect(log.info).toHaveBeenCalledWith({ sessionId: 'ses_lost' }, expect.any(String));
    expect(log.info).toHaveBeenCalledWith({ sessionId: 'ses_kept' }, expect.any(String));
  });

  it('still ends pending requests when the lost-at-boot claim fails', async () => {
    mockClaimSessionsLostAtBoot.mockRejectedValueOnce(new Error('db down'));
    const { sql } = sweepSql([{ id: 'ses_1', end_request_reason: 'GhostRecovered' }], [claimedRow]);
    const bus = makeBus();
    const log = makeLogger();
    expect(await sweepSessionEndRequests(sql, bus, log as unknown as Logger)).toBe(1);
    expect(log.error).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      'Claiming sessions lost at boot failed; the next sweep tries again',
    );
  });

  it('runs on an interval until stopped', async () => {
    vi.useFakeTimers();
    try {
      const { sql, calls } = sweepSql([], []);
      const stop = startSessionEndSweep(sql, makeBus(), makeLogger() as unknown as Logger, 1000);
      await vi.advanceTimersByTimeAsync(2500);
      expect(calls).toHaveLength(2);
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('giving up on a session end', () => {
  function giveUpSql(faultRows: Record<string, unknown>[]): {
    sql: postgres.Sql;
    calls: Array<{ text: string; values: unknown[] }>;
  } {
    const calls: Array<{ text: string; values: unknown[] }> = [];
    const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      calls.push({ text, values });
      if (text.includes('SELECT id, end_request_reason')) {
        return Promise.resolve([
          { id: 'ses_1', end_request_reason: 'GhostRecovered', end_attempts: 5 },
        ]);
      }
      return Promise.resolve(text.includes("SET status = 'faulted'") ? faultRows : []);
    };
    const helpers = fn as unknown as Record<string, unknown>;
    helpers['json'] = (value: unknown) => value;
    return { sql: fn as unknown as postgres.Sql, calls };
  }
  const makeLogger = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() });

  it('faults the session unbilled after the cap, cancels its hold, and logs at error', async () => {
    mockCancelOpenSessionHold.mockReset().mockResolvedValue({ status: 'cancelled' });
    mockNotifySessionEndFailed.mockReset().mockResolvedValue(undefined);
    const { sql, calls } = giveUpSql([{ id: 'ses_1' }]);
    const bus = makeBus();
    const log = makeLogger();

    expect(await sweepSessionEndRequests(sql, bus, log as unknown as Logger)).toBe(0);

    const fault = calls.find((c) => c.text.includes("SET status = 'faulted'"));
    expect(fault?.text).toContain('final_cost_cents = 0');
    expect(fault?.values).toContain('EndRequestFailed');
    expect(calls.some((c) => c.text.includes('UPDATE session_tariff_segments'))).toBe(true);
    expect(mockCancelOpenSessionHold).toHaveBeenCalledWith('ses_1', 'Session end failed', {
      registry: 'registry',
    });
    expect(log.error).toHaveBeenCalledWith(
      { sessionId: 'ses_1', attempts: 5 },
      'Session end failed repeatedly; session faulted unbilled and its hold cancelled',
    );
    expect(bus.publish).not.toHaveBeenCalled();
    expect(mockNotifySessionEndFailed).toHaveBeenCalledTimes(1);
    expect(mockNotifySessionEndFailed).toHaveBeenCalledWith(sql, 'ses_1', log);
  });

  it('fails the guest session of the faulted session (finding G5)', async () => {
    mockCancelOpenSessionHold.mockReset().mockResolvedValue({ status: 'cancelled' });
    mockNotifySessionEndFailed.mockReset().mockResolvedValue(undefined);
    mockFailGuestSessionOfFaultedSession.mockClear();
    const { sql } = giveUpSql([{ id: 'ses_1' }]);
    expect(await giveUpSessionEnd(sql, 'ses_1', makeLogger() as unknown as Logger)).toBe(true);
    expect(mockFailGuestSessionOfFaultedSession).toHaveBeenCalledWith('ses_1', {
      registry: 'registry',
    });

    mockFailGuestSessionOfFaultedSession.mockClear();
    const ended = giveUpSql([]);
    expect(await giveUpSessionEnd(ended.sql, 'ses_1', makeLogger() as unknown as Logger)).toBe(
      false,
    );
    expect(mockFailGuestSessionOfFaultedSession).not.toHaveBeenCalled();
  });

  it('audits the fault once as a system session-end-sweep row', async () => {
    mockCancelOpenSessionHold.mockReset().mockResolvedValue({ status: 'cancelled' });
    mockNotifySessionEndFailed.mockReset().mockResolvedValue(undefined);
    mockSessionAudit.mockReset().mockResolvedValue(undefined);
    const { sql } = giveUpSql([{ id: 'ses_1' }]);
    const log = makeLogger();
    expect(await giveUpSessionEnd(sql, 'ses_1', log as unknown as Logger)).toBe(true);
    expect(mockSessionAudit).toHaveBeenCalledWith(
      {
        sessionId: 'ses_1',
        action: 'faulted',
        actor: 'system',
        actorLabel: 'session-end-sweep',
        before: { status: 'active' },
        after: { status: 'faulted', stoppedReason: 'EndRequestFailed', finalCostCents: 0 },
        notes: 'Session end failed 5 times',
      },
      undefined,
      log,
    );
  });

  it('pushes the faulted session to its roaming partner when given a pubsub', async () => {
    mockCancelOpenSessionHold.mockReset().mockResolvedValue({ status: 'cancelled' });
    mockNotifySessionEndFailed.mockReset().mockResolvedValue(undefined);
    mockOcpiSessionPush.mockClear();
    const pubsub = { publish: vi.fn() } as unknown as PubSubClient;
    const log = makeLogger();
    const { sql } = giveUpSql([{ id: 'ses_1' }]);
    expect(await giveUpSessionEnd(sql, 'ses_1', log as unknown as Logger, pubsub)).toBe(true);
    expect(mockOcpiSessionPush).toHaveBeenCalledWith(pubsub, 'ses_1', log);

    mockOcpiSessionPush.mockClear();
    const ended = giveUpSql([]);
    expect(await giveUpSessionEnd(ended.sql, 'ses_1', log as unknown as Logger, pubsub)).toBe(
      false,
    );
    expect(mockOcpiSessionPush).not.toHaveBeenCalled();
  });

  it('leaves a session that ended meanwhile alone and sends no alert (P5, P7)', async () => {
    mockCancelOpenSessionHold.mockReset();
    mockNotifySessionEndFailed.mockReset();
    mockSessionAudit.mockReset();
    const { sql } = giveUpSql([]);
    expect(await giveUpSessionEnd(sql, 'ses_1', makeLogger() as unknown as Logger)).toBe(false);
    expect(mockCancelOpenSessionHold).not.toHaveBeenCalled();
    expect(mockNotifySessionEndFailed).not.toHaveBeenCalled();
    expect(mockSessionAudit).not.toHaveBeenCalled();
  });

  it('logs a warning when the hold cancel fails (fail-open)', async () => {
    mockCancelOpenSessionHold.mockReset().mockRejectedValue(new Error('provider down'));
    mockNotifySessionEndFailed.mockReset().mockResolvedValue(undefined);
    const { sql } = giveUpSql([{ id: 'ses_1' }]);
    const log = makeLogger();
    expect(await giveUpSessionEnd(sql, 'ses_1', log as unknown as Logger)).toBe(true);
    expect(mockNotifySessionEndFailed).toHaveBeenCalledWith(sql, 'ses_1', log);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'ses_1' }),
      'Failed to cancel the hold of a session whose end failed',
    );
  });
});

describe('session end failure handling', () => {
  const makeLogger = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() });

  function failingSql(
    pending: Record<string, unknown>[],
    error: Error,
  ): { sql: postgres.Sql; calls: string[] } {
    const calls: string[] = [];
    const fn = (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      calls.push(text);
      if (text.includes('SELECT id, end_request_reason')) return Promise.resolve(pending);
      return Promise.reject(error);
    };
    (fn as unknown as Record<string, unknown>)['json'] = (value: unknown) => value;
    return { sql: fn as unknown as postgres.Sql, calls };
  }

  it('logs at error and keeps sweeping when one session end throws', async () => {
    const { sql } = failingSql(
      [
        { id: 'ses_1', end_request_reason: 'GhostRecovered', end_attempts: 0 },
        { id: 'ses_2', end_request_reason: 'Superseded', end_attempts: 1 },
      ],
      new Error('db down'),
    );
    const log = makeLogger();
    const bus = makeBus();

    expect(await sweepSessionEndRequests(sql, bus, log as unknown as Logger)).toBe(0);

    expect(log.error).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'ses_2' }),
      'Failed to end a session with a pending end request',
    );
    expect(log.info).not.toHaveBeenCalled();
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it('logs at error and returns false when faulting the session throws', async () => {
    mockCancelOpenSessionHold.mockReset();
    const { sql } = failingSql([], new Error('db down'));
    const log = makeLogger();

    expect(await giveUpSessionEnd(sql, 'ses_9', log as unknown as Logger)).toBe(false);

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'ses_9' }),
      'Failed to fault a session whose end failed',
    );
    expect(mockCancelOpenSessionHold).not.toHaveBeenCalled();
  });

  it('logs at error when a subscribed end request fails', async () => {
    let handler: ((raw: string) => void) | null = null;
    const pubsub = {
      subscribe: vi.fn((_channel: string, cb: (raw: string) => void) => {
        handler = cb;
        return Promise.resolve({ unsubscribe: vi.fn() });
      }),
    } as unknown as PubSubClient;
    const log = makeLogger();
    const { sql } = failingSql([], new Error('claim failed'));
    const bus = makeBus();
    await subscribeSessionEndRequests(pubsub, sql, bus, log as unknown as Logger);

    (handler as ((raw: string) => void) | null)?.(
      JSON.stringify({ sessionId: 'ses_3', reason: 'GhostRecovered' }),
    );

    await vi.waitFor(() => {
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'ses_3', reason: 'GhostRecovered' }),
        'Failed to end the session',
      );
    });
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it('skips a tick while a sweep is still running and logs a failed sweep', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      let release: () => void = () => {};
      const fn = (strings: TemplateStringsArray) => {
        calls.push(strings.join('?'));
        return new Promise((_resolve, reject) => {
          release = () => {
            reject(new Error('sweep query failed'));
          };
        });
      };
      const log = makeLogger();
      const stop = startSessionEndSweep(
        fn as unknown as postgres.Sql,
        makeBus(),
        log as unknown as Logger,
        1000,
      );

      await vi.advanceTimersByTimeAsync(3500);
      // Three ticks, one sweep: the later ticks found it still running.
      expect(calls).toHaveLength(1);

      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) as unknown }),
        'Session end request sweep failed',
      );

      await vi.advanceTimersByTimeAsync(1000);
      expect(calls).toHaveLength(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

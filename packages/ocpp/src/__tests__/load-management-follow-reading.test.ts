// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// D6 and D9 (issue 76): once a station accepts the load management limit of an
// EVSE (default or TxProfile) whose session has no bound yet, or a cut its car has
// not yet been seen to follow, the CSMS asks for that EVSE's reading at once, and
// once more after the retry wait when no reading proved it by then.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type postgres from 'postgres';
import type { Logger, PubSubClient } from '@evtivity/lib';
import { OCPP_COMMAND_RESULTS_CHANNEL, OCPP_COMMANDS_CHANNEL } from '@evtivity/lib';
import {
  createFollowReadingLedger,
  createFollowReadingRefusals,
  createFollowReadingRetries,
  FOLLOW_READING_REPLY_WAIT_MS,
  FOLLOW_READING_RETRY_MS,
  followReadingOutcome,
  forgetFollowReadingStation,
  meterValuesTrigger,
  requestFollowReading,
  type FollowReadingDeps,
} from '../server/load-management-follow-reading.js';

const STATION = { stationUuid: 'sta_1', stationOcppId: 'EM4-MASTER' };
const EVSE3 = { evseNumber: 3 };
/** Database time of the checks; the limits were accepted at 2 s. */
const NOW_MS = 10_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** An accepted limit of 6 A (4.14 kW), sent as cmd-1. */
function record(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    state: 'accepted',
    commandId: 'cmd-1',
    sentKw: 4.14,
    mightKw: 4.14,
    acceptedAtMs: 2_000,
    sentAtMs: 1_000,
    priorLimitKw: null,
    ...extra,
  };
}

/** A cut from 16 A (11.04 kW) to 6 A of a car whose session has a bound, no reading since. */
const cutNotFollowed = record({
  priorLimitKw: 11.04,
  sessionStartKw: 11.04,
  reading: { kw: 11, atMs: 1_500 },
});

function allocations(limit: Record<string, unknown>, stationDbId = 'sta_1'): unknown[] {
  return [
    {
      stationId: 'EM4-MASTER',
      stationDbId,
      allocatedKw: 4.14,
      limit: { state: 'unknown' },
      method: 'evse_defaults',
      evseDefaults: [
        {
          evseNumber: 3,
          unitId: 'u2',
          kind: 'ac',
          limitA: 6,
          limitKw: 4.14,
          rateUnit: 'A',
          stackLevel: 0,
          ratingKw: 22.08,
          limit,
        },
      ],
    },
  ];
}

/** A station limited per EVSE: one TxProfile of transaction tx-9 on EVSE 5. */
function txProfiles(limit: Record<string, unknown>): unknown[] {
  return [
    {
      stationId: 'EM4-MASTER',
      stationDbId: 'sta_1',
      allocatedKw: 4.14,
      limit: { state: 'accepted', commandId: 'st', sentKw: 22, mightKw: 22 },
      evses: [
        {
          sessionId: 'ses_9',
          transactionId: 'tx-9',
          evseNumber: 5,
          kind: 'ac',
          limitKw: 4.14,
          limitA: 6,
          phases: 3,
          rateUnit: 'A',
          limit,
        },
      ],
    },
  ];
}

type MeterRow = {
  measurand: string;
  phase: string | null;
  value: string;
  unit: string | null;
  /** When EVtivity received it (database time). */
  at_ms: number;
  /** The station's timestamp of it. */
  ts_ms: number;
};

/** A reading of the EVSE at `amps` on every phase, received at `atMs`, timed `tsMs` by the station. */
function readingAt(amps: number, atMs: number, tsMs = atMs): MeterRow[] {
  return [
    {
      measurand: 'Power.Active.Import',
      phase: null,
      value: String(Math.round(amps * 690)),
      unit: 'W',
      at_ms: atMs,
      ts_ms: tsMs,
    },
    {
      measurand: 'Current.Import',
      phase: null,
      value: String(amps),
      unit: 'A',
      at_ms: atMs,
      ts_ms: tsMs,
    },
  ];
}

/** How the station answers a reading request: its result on `ocpp_command_results`, or none. */
type Answer =
  | 'Accepted'
  | 'Rejected'
  | 'NotImplemented'
  | 'callError'
  | 'timeout'
  | 'offline'
  | 'none';

function resultOf(answer: Answer): Record<string, unknown> | null {
  switch (answer) {
    case 'Accepted':
    case 'Rejected':
    case 'NotImplemented':
      return { response: { status: answer } };
    case 'callError':
      return { error: 'CALLERROR NotImplemented: TriggerMessage' };
    case 'timeout':
      return { error: 'Command TriggerMessage timed out', timedOut: true };
    case 'offline':
      return { error: 'Station offline, command not queued', offline: true };
    case 'none':
      return null;
  }
}

interface State {
  applied: unknown;
  protocol: string;
  meter: MeterRow[];
  onCircuit: boolean;
  enabled: boolean;
  answer: Answer;
}

interface Harness {
  deps: FollowReadingDeps;
  publish: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  state: State;
}

/** The seconds a query passes for `<column> >= now() - make_interval(secs => ...)`, or null. */
function windowMs(strings: readonly string[], values: unknown[], column: string): number | null {
  const at = strings.findIndex((part) =>
    part.trimEnd().endsWith(`${column} >= now() - make_interval(secs =>`),
  );
  return at < 0 ? null : Number(values[at]) * 1000;
}

/**
 * The database as the module reads it. The managed-station query answers only for
 * a station on a circuit with load management on, as far as its text filters so;
 * the reading query keeps the rows its time windows keep, newest first by its order.
 */
function answerSql(state: State, strings: readonly string[], values: unknown[]): unknown[] {
  const text = strings.join('?');
  if (text.includes('FROM meter_values')) {
    const receipt = windowMs(strings, values, 'mv.created_at');
    const stationClock = windowMs(strings, values, 'mv.timestamp');
    const rows = state.meter.filter(
      (r) =>
        (receipt == null || r.at_ms >= NOW_MS - receipt) &&
        (stationClock == null || r.ts_ms >= NOW_MS - stationClock),
    );
    const byReceipt = text.includes('ORDER BY mv.created_at DESC');
    return rows.sort((a, b) => (byReceipt ? b.at_ms - a.at_ms : b.ts_ms - a.ts_ms));
  }
  const onCircuit = state.onCircuit || !text.includes('cs.circuit_id IS NOT NULL');
  const enabled = state.enabled || !text.includes('slm.is_enabled = true');
  if (!onCircuit || !enabled) return [];
  return [{ ocpp_protocol: state.protocol, applied_allocations: state.applied, now_ms: NOW_MS }];
}

function setup(
  applied: unknown,
  options: { protocol?: string; publish?: ReturnType<typeof vi.fn>; perStation?: number } = {},
): Harness {
  const state: State = {
    applied,
    protocol: options.protocol ?? 'ocpp1.6',
    meter: [],
    onCircuit: true,
    enabled: true,
    answer: 'Accepted',
  };
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) =>
    answerSql(state, strings, values),
  ) as unknown as postgres.Sql;
  // pub/sub: the command listener answers each reading request with the station's answer.
  const handlers = new Map<string, Array<(message: string) => void>>();
  const answerRequest = async (channel: string, message: string): Promise<void> => {
    if (channel !== OCPP_COMMANDS_CHANNEL) return;
    const result = resultOf(state.answer);
    if (result == null) return;
    const { commandId } = JSON.parse(message) as { commandId: string };
    await Promise.resolve();
    for (const handler of handlers.get(OCPP_COMMAND_RESULTS_CHANNEL) ?? []) {
      handler(JSON.stringify({ commandId, ...result }));
    }
  };
  const publish =
    options.publish ??
    vi.fn(async (channel: string, message: string) => {
      void answerRequest(channel, message);
    });
  const pubsub = {
    publish,
    subscribe: vi.fn(async (channel: string, handler: (message: string) => void) => {
      handlers.set(channel, [...(handlers.get(channel) ?? []), handler]);
      return {
        unsubscribe: async () => {
          handlers.set(
            channel,
            (handlers.get(channel) ?? []).filter((h) => h !== handler),
          );
        },
      };
    }),
    close: vi.fn(),
  } as unknown as PubSubClient;
  const warn = vi.fn();
  const logger = { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
  return {
    deps: {
      sql,
      pubsub,
      logger,
      ledger: createFollowReadingLedger(),
      retries: createFollowReadingRetries(FOLLOW_READING_RETRY_MS, options.perStation),
      refusals: createFollowReadingRefusals(),
    },
    publish,
    warn,
    state,
  };
}

/** The reading requests published, without their generated command ids. */
const sent = (publish: ReturnType<typeof vi.fn>) =>
  publish.mock.calls
    .filter(([channel]) => channel === OCPP_COMMANDS_CHANNEL)
    .map(([, message]) => {
      const rest = JSON.parse(String(message)) as Record<string, unknown>;
      expect(typeof rest['commandId']).toBe('string');
      delete rest['commandId'];
      return rest;
    });

const TRIGGER_3 = {
  stationId: 'EM4-MASTER',
  action: 'TriggerMessage',
  payload: { requestedMessage: 'MeterValues', connectorId: 3 },
  version: 'ocpp1.6',
  noQueue: true,
};

/** Lets the retry wait (and the work it starts) pass. */
async function passRetryWait(): Promise<void> {
  await vi.advanceTimersByTimeAsync(FOLLOW_READING_RETRY_MS);
  await vi.advanceTimersByTimeAsync(1);
}

describe('D6: a reading asked for after an accepted default of a session with no bound', () => {
  it('asks an OCPP 1.6 master for the reading of that connector, never queued', async () => {
    const { deps, publish } = setup(allocations(record({ sessionStartKw: null })));
    expect(await requestFollowReading(deps, STATION, EVSE3, 'cmd-1')).toBe(true);
    expect(sent(publish)).toEqual([TRIGGER_3]);
  });

  it('asks an OCPP 2.x station for a TransactionEvent of the EVSE (sampled power and current)', async () => {
    const { deps, publish } = setup(allocations(record({ sessionStartKw: null })), {
      protocol: 'ocpp2.1',
    });
    expect(await requestFollowReading(deps, STATION, EVSE3, 'cmd-1')).toBe(true);
    expect(sent(publish)[0]).toMatchObject({
      payload: { requestedMessage: 'TransactionEvent', evse: { id: 3 } },
      version: 'ocpp2.1',
    });
    expect(meterValuesTrigger('ocpp2.0.1', 4).payload).toEqual({
      requestedMessage: 'TransactionEvent',
      evse: { id: 4 },
    });
  });

  it('asks nothing for a session with a bound, before its first read, or a limit not accepted', async () => {
    for (const limit of [
      // A resend of the limit the EVSE held, for a session with a bound.
      record({ sessionStartKw: 4.14, priorLimitKw: 4.14 }),
      record({}),
      {
        state: 'awaiting',
        commandId: 'cmd-1',
        sentKw: 4.14,
        mightKw: null,
        priorLimitKw: null,
        sessionStartKw: null,
      },
      { state: 'refused', mightKw: null, refusals: 1, retryAfterMs: 5_000 },
    ]) {
      const { deps, publish } = setup(allocations(limit));
      expect(await requestFollowReading(deps, STATION, EVSE3, 'cmd-1')).toBe(false);
      await passRetryWait();
      expect(publish).not.toHaveBeenCalled();
    }
  });

  it('asks nothing of a station off its circuit or with load management off, or another EVSE or station', async () => {
    const offCircuit = setup(allocations(record({ sessionStartKw: null })));
    offCircuit.state.onCircuit = false;
    expect(await requestFollowReading(offCircuit.deps, STATION, EVSE3, 'cmd-1')).toBe(false);
    const off = setup(allocations(record({ sessionStartKw: null })));
    off.state.enabled = false;
    expect(await requestFollowReading(off.deps, STATION, EVSE3, 'cmd-1')).toBe(false);
    const other = setup(allocations(record({ sessionStartKw: null }), 'sta_2'));
    expect(await requestFollowReading(other.deps, STATION, EVSE3, 'cmd-1')).toBe(false);
    const evse4 = setup(allocations(record({ sessionStartKw: null })));
    expect(await requestFollowReading(evse4.deps, STATION, { evseNumber: 4 }, 'cmd-1')).toBe(false);
    for (const h of [offCircuit, off, other, evse4]) expect(h.publish).not.toHaveBeenCalled();
  });

  it('asks once more when a reading of 0 kW proves nothing (no draw, no drop to it)', async () => {
    const h = setup(allocations(record({ sessionStartKw: null, sentKw: 0, mightKw: 0 })));
    h.state.meter = readingAt(0, 3_000);
    expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1')).toBe(true);
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledTimes(2);
  });
});

describe('D9: a reading asked for after an accepted cut the car has not yet been seen to follow', () => {
  it('asks once more after the wait when the first reading still shows the old draw, and never a third time', async () => {
    const h = setup(allocations(cutNotFollowed));
    expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1')).toBe(true);
    expect(h.publish).toHaveBeenCalledOnce();
    // The station answered at once: the car still draws its 16 A.
    h.state.meter = readingAt(16, 2_200);
    await vi.advanceTimersByTimeAsync(FOLLOW_READING_RETRY_MS - 100);
    expect(h.publish).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(101);
    expect(sent(h.publish)).toEqual([TRIGGER_3, TRIGGER_3]);
    expect(h.deps.retries.pending(STATION.stationOcppId)).toBe(0);
    // A duplicate reply and more time ask nothing more.
    expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1')).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * FOLLOW_READING_RETRY_MS);
    expect(h.publish).toHaveBeenCalledTimes(2);
  });

  it('asks no second time when the first reading proves the cut', async () => {
    const h = setup(allocations(cutNotFollowed));
    expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1')).toBe(true);
    h.state.meter = readingAt(5.9, 2_200);
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledOnce();
  });

  it('asks a second time when the reading came before the acceptance or none came', async () => {
    const before = setup(allocations(cutNotFollowed));
    before.state.meter = readingAt(5.9, 1_900);
    await requestFollowReading(before.deps, STATION, EVSE3, 'cmd-1');
    await passRetryWait();
    expect(before.publish).toHaveBeenCalledTimes(2);
    const none = setup(allocations(cutNotFollowed));
    await requestFollowReading(none.deps, STATION, EVSE3, 'cmd-1');
    await passRetryWait();
    expect(none.publish).toHaveBeenCalledTimes(2);
  });

  it('cancels the second ask when the station disconnects', async () => {
    const h = setup(allocations(cutNotFollowed));
    await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1');
    expect(h.deps.retries.pending(STATION.stationOcppId)).toBe(1);
    forgetFollowReadingStation(h.deps, STATION.stationOcppId);
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledOnce();
  });

  it('asks no second time after a refusal or a timeout, and nothing more of that station until it reconnects', async () => {
    for (const answer of ['Rejected', 'NotImplemented', 'callError', 'timeout'] as const) {
      const h = setup(allocations(cutNotFollowed));
      h.state.answer = answer;
      expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1'), answer).toBe(true);
      await passRetryWait();
      expect(h.publish, answer).toHaveBeenCalledOnce();
      // The next accepted cut of the station asks nothing.
      h.state.applied = allocations({ ...cutNotFollowed, commandId: 'cmd-2' });
      h.state.answer = 'Accepted';
      expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-2'), answer).toBe(false);
      // Once the station connected again it is asked again.
      forgetFollowReadingStation(h.deps, STATION.stationOcppId);
      expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-2'), answer).toBe(true);
      expect(h.publish, answer).toHaveBeenCalledTimes(2);
    }
  });

  it('asks no second time while the first is unanswered or failed, and keeps asking that station', async () => {
    for (const answer of ['none', 'offline'] as const) {
      const h = setup(allocations(cutNotFollowed));
      h.state.answer = answer;
      expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1'), answer).toBe(true);
      await passRetryWait();
      expect(h.publish, answer).toHaveBeenCalledOnce();
      // No result in time, or one that never reached the station: nothing is marked.
      await vi.advanceTimersByTimeAsync(FOLLOW_READING_REPLY_WAIT_MS);
      h.state.applied = allocations({ ...cutNotFollowed, commandId: 'cmd-2' });
      expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-2'), answer).toBe(true);
    }
  });

  it('reads the reading by receipt: a station clock two minutes behind still proves the cut', async () => {
    const h = setup(allocations(cutNotFollowed));
    await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1');
    h.state.meter = readingAt(5.9, 2_200, 2_200 - 120_000);
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledOnce();
  });

  it('reads only the last 60 s by receipt: an older phase reading does not hide a fresh one', async () => {
    const h = setup(allocations(cutNotFollowed));
    await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1');
    // The car shows the cut on L1; an L2 reading received five minutes ago would
    // time the phase reading by its oldest phase, before the acceptance.
    const current = (phase: string, amps: number, atMs: number): MeterRow => ({
      measurand: 'Current.Import',
      phase,
      value: String(amps),
      unit: 'A',
      at_ms: atMs,
      ts_ms: atMs,
    });
    h.state.meter = [current('L1', 5.9, 2_200), current('L2', 16, NOW_MS - 300_000)];
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledOnce();
  });

  it('takes the newest reading by receipt, not by the station timestamp', async () => {
    const h = setup(allocations(cutNotFollowed));
    await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1');
    // Received last, still the old draw; an earlier one stamped later shows the cut.
    h.state.meter = [...readingAt(16, 2_500, 2_500), ...readingAt(5.9, 2_300, 2_600)];
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledTimes(2);
  });

  it('asks nothing a second time once a newer send replaced the record', async () => {
    const h = setup(allocations(cutNotFollowed));
    await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1');
    h.state.applied = allocations({ ...cutNotFollowed, commandId: 'cmd-2' });
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledOnce();
  });

  it('asks for a TxProfile cut by its transaction, on the EVSE of the record', async () => {
    const h = setup(txProfiles(cutNotFollowed), { protocol: 'ocpp2.1' });
    expect(await requestFollowReading(h.deps, STATION, { transactionId: 'tx-9' }, 'cmd-1')).toBe(
      true,
    );
    expect(sent(h.publish)[0]).toMatchObject({
      payload: { requestedMessage: 'TransactionEvent', evse: { id: 5 } },
    });
    expect(await requestFollowReading(h.deps, STATION, { transactionId: 'tx-8' }, 'cmd-1')).toBe(
      false,
    );
  });

  it('asks nothing for a raise, a followed cut, an idle EVSE or the reply of an older send', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      // A raise from 4.14 kW to 11.04 kW of a car with a bound.
      [
        record({
          sentKw: 11.04,
          mightKw: 11.04,
          priorLimitKw: 4.14,
          sessionStartKw: 4.14,
          reading: { kw: 4, atMs: 1_500 },
        }),
        'cmd-1',
      ],
      // A cut the car was seen to follow after the acceptance.
      [{ ...cutNotFollowed, reading: { kw: 4.1, atMs: 2_500 } }, 'cmd-1'],
      // An EVSE whose last read found no session.
      [record({ priorLimitKw: 11.04 }), 'cmd-1'],
      // A late reply to an earlier send: the record waits on cmd-1.
      [cutNotFollowed, 'cmd-0'],
    ];
    for (const [limit, commandId] of cases) {
      const { deps, publish } = setup(allocations(limit));
      expect(await requestFollowReading(deps, STATION, EVSE3, commandId)).toBe(false);
      await passRetryWait();
      expect(publish).not.toHaveBeenCalled();
    }
  });

  it('keeps the second asks of a station within its bound', async () => {
    const h = setup(
      [
        {
          ...(allocations(cutNotFollowed)[0] as object),
          evseDefaults: [3, 4].map((evseNumber) => ({
            evseNumber,
            unitId: 'u2',
            kind: 'ac',
            limitA: 6,
            limitKw: 4.14,
            rateUnit: 'A',
            stackLevel: 0,
            limit: cutNotFollowed,
          })),
        },
      ],
      { perStation: 1 },
    );
    await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1');
    await requestFollowReading(h.deps, STATION, { evseNumber: 4 }, 'cmd-1');
    expect(h.deps.retries.pending(STATION.stationOcppId)).toBe(1);
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledTimes(3);
  });

  it('logs a failed publish at warn and changes nothing else', async () => {
    const h = setup(allocations(cutNotFollowed), {
      publish: vi.fn(async () => {
        throw new Error('redis down');
      }),
    });
    expect(await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1')).toBe(false);
    expect(h.warn).toHaveBeenCalledOnce();
    expect(h.deps.retries.pending(STATION.stationOcppId)).toBe(0);
  });

  it('logs a failed read before the second ask at warn and asks nothing', async () => {
    const h = setup(allocations(cutNotFollowed));
    await requestFollowReading(h.deps, STATION, EVSE3, 'cmd-1');
    (h.deps.sql as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('database down'),
    );
    await passRetryWait();
    expect(h.publish).toHaveBeenCalledOnce();
    expect(h.warn).toHaveBeenCalledOnce();
  });
});

describe('followReadingOutcome', () => {
  it('reads Accepted, a refusal, a timeout and a failure from the command result', () => {
    expect(followReadingOutcome(resultOf('Accepted'))).toBe('accepted');
    expect(followReadingOutcome(resultOf('Rejected'))).toBe('refused');
    expect(followReadingOutcome(resultOf('NotImplemented'))).toBe('refused');
    expect(followReadingOutcome(resultOf('callError'))).toBe('refused');
    expect(followReadingOutcome(resultOf('timeout'))).toBe('unanswered');
    expect(followReadingOutcome(resultOf('offline'))).toBe('failed');
    expect(followReadingOutcome({ error: 'Command queue timeout' })).toBe('failed');
    expect(followReadingOutcome(null)).toBe('failed');
  });
});

describe('createFollowReadingRefusals', () => {
  it('remembers the newest stations, forgets the oldest past its size, and clears one', () => {
    const refusals = createFollowReadingRefusals(2);
    refusals.mark('a');
    refusals.mark('b');
    refusals.mark('a');
    refusals.mark('c');
    expect(['a', 'b', 'c'].map((s) => refusals.has(s))).toEqual([true, false, true]);
    refusals.clear('a');
    expect(refusals.has('a')).toBe(false);
  });
});

describe('createFollowReadingLedger', () => {
  it('allows the first and then the second ask of a send, each once, and forgets the oldest', () => {
    const ledger = createFollowReadingLedger(2);
    expect(ledger.claim('a', 2)).toBe(false);
    expect(ledger.claim('a', 1)).toBe(true);
    expect(ledger.claim('a', 1)).toBe(false);
    expect(ledger.claim('a', 2)).toBe(true);
    expect(ledger.claim('a', 2)).toBe(false);
    expect(ledger.claim('a', 3)).toBe(false);
    expect(ledger.claim('b', 1)).toBe(true);
    expect(ledger.claim('c', 1)).toBe(true);
    expect(ledger.claim('a', 1)).toBe(true);
  });
});

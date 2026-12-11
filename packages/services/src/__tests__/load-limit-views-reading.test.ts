// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Load Management tab reasons for a lowered EVSE limit not yet proven by a
// reading (R6) and for a raise that waits beside it: display only.

import { describe, it, expect } from 'vitest';
import type { LimitRecord } from '@evtivity/lib/load-limit-state';
import type { AppliedAllocation } from '../load-limit-records.js';
import {
  siteLimitHealth,
  siteStationLimitStatuses,
  evsesAwaitingReading,
  stationLimitStatus,
  stationRaisePending,
  type StationLimitStatusInput,
} from '../load-limit-views.js';
import { STATION_LIMIT_STATES } from '@evtivity/lib/station-limit-status';

const NOW = 1_000_000;

const accepted = (sentKw: number, extra: Partial<LimitRecord> = {}): LimitRecord => ({
  state: 'accepted',
  commandId: `c-${String(sentKw)}`,
  sentKw,
  mightKw: sentKw,
  acceptedAtMs: NOW - 5_000,
  sentAtMs: NOW - 6_000,
  ...extra,
});

// Lowered from 11 kW to 4 kW for a running session, no reading since the acceptance.
const lowered = (extra: Partial<LimitRecord> = {}): LimitRecord =>
  accepted(4, { priorLimitKw: 11, sessionStartKw: 11, ...extra });

const defaultsEntry = (limits: LimitRecord[]): AppliedAllocation =>
  ({
    stationId: 'A',
    stationDbId: 'a',
    allocatedKw: 8,
    method: 'evse_defaults',
    limit: { state: 'unknown', mightKw: null },
    evseDefaults: limits.map((limit, i) => ({
      evseNumber: i + 1,
      unitId: null,
      kind: 'ac',
      limitA: (limit.sentKw ?? 0) / 0.69,
      limitKw: limit.sentKw ?? 0,
      rateUnit: 'A',
      stackLevel: 0,
      limit,
    })),
  }) as unknown as AppliedAllocation;

const stationEntry = (limit: LimitRecord, evses: unknown[] = []): AppliedAllocation =>
  ({
    stationId: 'A',
    stationDbId: 'a',
    allocatedKw: limit.sentKw ?? 0,
    limit,
    evses,
  }) as unknown as AppliedAllocation;

const txProfile = (evseNumber: number, limit: LimitRecord, cleared = false) => ({
  sessionId: `ses_${String(evseNumber)}`,
  transactionId: `tx_${String(evseNumber)}`,
  evseNumber,
  kind: 'ac',
  limitKw: limit.sentKw ?? 0,
  limitA: null,
  phases: 3,
  rateUnit: 'A',
  limit,
  ...(cleared ? { cleared: true } : {}),
});

describe('evsesAwaitingReading', () => {
  it('names an EVSE default lowered for a running session until a reading proves it', () => {
    expect(evsesAwaitingReading(defaultsEntry([accepted(6), lowered(), lowered()]))).toEqual([
      2, 3,
    ]);
  });

  it('drops an EVSE once a reading after the acceptance is at or below the limit', () => {
    const followed = lowered({ reading: { kw: 4.2, atMs: NOW - 1_000 } });
    expect(evsesAwaitingReading(defaultsEntry([followed]))).toEqual([]);
  });

  it('keeps an EVSE whose reading after the acceptance is above the limit', () => {
    const above = lowered({ reading: { kw: 9, atMs: NOW - 1_000 } });
    expect(evsesAwaitingReading(defaultsEntry([above]))).toEqual([1]);
  });

  it('keeps an EVSE whose only reading came before the acceptance', () => {
    const before = lowered({ reading: { kw: 3, atMs: NOW - 10_000 } });
    expect(evsesAwaitingReading(defaultsEntry([before]))).toEqual([1]);
  });

  it('names no raise, no awaiting send and no unknown record', () => {
    const raised = accepted(8, { priorLimitKw: 4, sessionStartKw: 4 });
    const awaiting: LimitRecord = { state: 'awaiting', sentKw: 4, mightKw: 11 };
    const unknown: LimitRecord = { state: 'unknown', mightKw: null };
    expect(evsesAwaitingReading(defaultsEntry([raised, awaiting, unknown]))).toEqual([]);
  });

  it('names an EVSE whose car keeps the default it started with', () => {
    // Sent above the earlier default but below the session start default.
    const kept = accepted(6, { priorLimitKw: 4, sessionStartKw: 11 });
    expect(evsesAwaitingReading(defaultsEntry([kept]))).toEqual([1]);
  });

  it('reads the TxProfiles of a station on a station limit, not a cleared one', () => {
    const entry = stationEntry(accepted(20), [
      txProfile(1, lowered()),
      txProfile(2, accepted(5)),
      txProfile(3, lowered(), true),
    ]);
    expect(evsesAwaitingReading(entry)).toEqual([1]);
  });

  it('names nothing without an entry', () => {
    expect(evsesAwaitingReading(undefined)).toEqual([]);
  });
});

describe('stationRaisePending', () => {
  it('is true when the allocation goes above what the station might enforce', () => {
    expect(stationRaisePending(stationEntry(accepted(10)), 12, NOW)).toBe(true);
  });

  it('is false at or below what it might enforce', () => {
    expect(stationRaisePending(stationEntry(accepted(10)), 10, NOW)).toBe(false);
    expect(stationRaisePending(stationEntry(accepted(10)), 6, NOW)).toBe(false);
  });

  it('is false for a station with no known bound', () => {
    const unknown = stationEntry({ state: 'unknown', mightKw: null });
    expect(stationRaisePending(unknown, 50, NOW)).toBe(false);
    expect(stationRaisePending(undefined, 50, NOW)).toBe(false);
  });

  it('counts a lowered default at what its EVSE held before', () => {
    // Defaults 6 + 4 kW sent, the 4 kW one counts at 11 kW until a reading: 17 kW.
    const entry = defaultsEntry([accepted(6), lowered()]);
    expect(stationRaisePending(entry, 16, NOW)).toBe(false);
    expect(stationRaisePending(entry, 18, NOW)).toBe(true);
  });
});

describe('stationLimitStatus', () => {
  const base: StationLimitStatusInput = {
    entry: stationEntry(accepted(10)),
    nowMs: NOW,
    isOnline: true,
    reserved: false,
    heldForLimitCheck: false,
    foreignProfile: false,
    overLimit: false,
    mayExceedLimit: false,
    raiseWaitsFor: [],
  };
  const states = (input: Partial<StationLimitStatusInput>) =>
    stationLimitStatus({ ...base, ...input }).map((i) => i.state);

  it('is empty while every limit is in force', () => {
    expect(stationLimitStatus(base)).toEqual([]);
    expect(stationLimitStatus({ ...base, entry: undefined })).toEqual([]);
  });

  it('names each state from its cause', () => {
    expect(states({ overLimit: true })).toEqual(['over_limit']);
    expect(states({ mayExceedLimit: true })).toEqual(['may_exceed_limit']);
    // Measured over wins over the possible case.
    expect(states({ overLimit: true, mayExceedLimit: true })).toEqual(['over_limit']);
    expect(
      states({
        entry: stationEntry({
          state: 'refused',
          sentKw: 10,
          mightKw: null,
          refusals: 1,
          retryAfterMs: NOW + 30_000,
        }),
        reserved: true,
      }),
    ).toEqual(['refused_retrying']);
    expect(
      states({ entry: stationEntry({ state: 'lost', sentKw: 10, mightKw: 12 }), reserved: true }),
    ).toEqual(['no_reply_retrying']);
    expect(
      states({
        entry: {
          ...stationEntry(accepted(10)),
          sessionStops: [
            { sessionId: 'ses_1', transactionId: 'tx_1', reply: 'rejected', refusals: 1 },
          ],
        } as unknown as AppliedAllocation,
      }),
    ).toEqual(['session_stop_refused']);
    expect(states({ foreignProfile: true, reserved: true })).toEqual(['other_limit_found']);
    expect(states({ isOnline: false, reserved: true })).toEqual(['offline_power_kept']);
    expect(states({ entry: stationEntry({ state: 'awaiting', sentKw: 8, mightKw: 10 }) })).toEqual([
      'waiting_for_reply',
    ]);
    expect(states({ reserved: true })).toEqual(['waiting_for_reply']);
    expect(states({ heldForLimitCheck: true, reserved: true })).toEqual(['held_for_limit_check']);
    expect(states({ raiseWaitsFor: ['CS-B'] })).toEqual(['raise_waiting']);
  });

  it('names a reset limit as the cause of waiting for a reply', () => {
    const reset = stationLimitStatus({
      ...base,
      entry: stationEntry({ state: 'unknown', mightKw: null, sentProfileIds: [1000000000] }),
      reserved: true,
    });
    expect(reset).toEqual([
      { state: 'waiting_for_reply', severity: 'neutral', cause: 'limit_reset' },
    ]);
    // Never sent: waiting for its reply, no reset cause.
    const never = stationLimitStatus({
      ...base,
      entry: stationEntry({ state: 'unknown', mightKw: null }),
      reserved: true,
    });
    expect(never).toEqual([{ state: 'waiting_for_reply', severity: 'neutral' }]);
  });

  it('names the EVSEs a lowered limit waits on and the stations a raise waits for', () => {
    const issues = stationLimitStatus({
      ...base,
      entry: defaultsEntry([accepted(6), lowered()]),
      raiseWaitsFor: ['CS-B'],
    });
    expect(issues).toEqual([
      { state: 'waiting_for_reading', severity: 'neutral', evseNumbers: [2] },
      { state: 'raise_waiting', severity: 'neutral', stations: ['CS-B'] },
    ]);
  });

  it('puts the most severe issue first: error, then warning, then neutral', () => {
    const issues = stationLimitStatus({
      ...base,
      entry: defaultsEntry([lowered(), { state: 'lost', sentKw: 4, mightKw: 6 }]),
      isOnline: false,
      reserved: true,
      overLimit: true,
      raiseWaitsFor: ['CS-B'],
    });
    expect(issues.map((i) => [i.state, i.severity])).toEqual([
      ['over_limit', 'error'],
      ['no_reply_retrying', 'warning'],
      ['offline_power_kept', 'warning'],
      ['waiting_for_reading', 'neutral'],
      ['raise_waiting', 'neutral'],
    ]);
  });

  it('orders every state by the shared list', () => {
    const all = stationLimitStatus({
      entry: {
        ...stationEntry({
          state: 'refused',
          sentKw: 10,
          mightKw: null,
          refusals: 1,
          retryAfterMs: NOW + 30_000,
        }),
        evses: [
          txProfile(1, lowered()),
          txProfile(2, { state: 'lost', sentKw: 4, mightKw: 6 }),
          txProfile(3, { state: 'awaiting', sentKw: 4, mightKw: 6 }),
        ],
        sessionStops: [
          { sessionId: 'ses_1', transactionId: 'tx_1', reply: 'not_sent', refusals: 1 },
        ],
      } as unknown as AppliedAllocation,
      nowMs: NOW,
      isOnline: false,
      reserved: true,
      heldForLimitCheck: true,
      foreignProfile: true,
      overLimit: true,
      mayExceedLimit: false,
      raiseWaitsFor: ['CS-B'],
    }).map((i) => i.state);
    expect(all).toEqual([
      'over_limit',
      'refused_retrying',
      'no_reply_retrying',
      'session_stop_refused',
      'other_limit_found',
      'offline_power_kept',
      'waiting_for_reply',
      'waiting_for_reading',
      'raise_waiting',
      'held_for_limit_check',
    ]);
    // Every state but the possible overload, which only shows without a measured one.
    expect(STATION_LIMIT_STATES).toHaveLength(all.length + 1);
  });

  it('lets the station own cause lead a possible overload, and the overload lead alone', () => {
    expect(states({ isOnline: false, reserved: true, mayExceedLimit: true })).toEqual([
      'offline_power_kept',
      'may_exceed_limit',
    ]);
    expect(
      states({
        entry: stationEntry({ state: 'lost', sentKw: 10, mightKw: 12 }),
        reserved: true,
        mayExceedLimit: true,
      }),
    ).toEqual(['no_reply_retrying', 'may_exceed_limit']);
    // A waiting cause leads too, though less severe.
    expect(
      states({
        entry: stationEntry({ state: 'unknown', mightKw: null }),
        reserved: true,
        mayExceedLimit: true,
      }),
    ).toEqual(['waiting_for_reply', 'may_exceed_limit']);
    expect(states({ mayExceedLimit: true })).toEqual(['may_exceed_limit']);
  });
});

describe('site limit health from the live allocation', () => {
  const node = (id: string, maxKw: number, drawKw: number, children: unknown[] = []) => ({
    type: 'circuit',
    id,
    name: id,
    maxContinuousKw: maxKw,
    safetyMarginKw: 0,
    currentDrawKw: drawKw,
    children,
    stations: [],
  });
  const station = (id: string, circuitId: string | null = 'cir_1') => ({
    id,
    stationId: id.toUpperCase(),
    circuitId,
    isOnline: true,
  });
  const allocation = (
    drawKw: number,
    breachNodes: Array<{ nodeId: string; stationDbIds: string[] }>,
  ) =>
    ({
      status: { totalDrawKw: drawKw, stations: [station('a'), station('b'), station('c', null)] },
      hierarchy: [node('cir_1', 20, drawKw)],
      reservedKw: new Map([['a', 11]]),
      allocations: [],
      heldStations: new Set<string>(),
      unboundBreaches: breachNodes.map((n) => ({ ...n, nodeName: n.nodeId, nodeType: 'circuit' })),
    }) as never;

  it('is Over Limit while the breach node measures a draw above its capacity', () => {
    const statuses = siteStationLimitStatuses({
      allocation: allocation(21, [{ nodeId: 'cir_1', stationDbIds: ['a'] }]),
      appliedAllocations: null,
      nowMs: NOW,
    });
    expect(statuses.get('a')?.map((i) => i.state)).toContain('over_limit');
    expect(statuses.get('a')?.map((i) => i.state)).not.toContain('may_exceed_limit');
    expect(statuses.get('b')).toEqual([]);
  });

  it('is May Exceed Limit while the breach node measures within its capacity', () => {
    const statuses = siteStationLimitStatuses({
      allocation: allocation(20, [{ nodeId: 'cir_1', stationDbIds: ['a'] }]),
      appliedAllocations: null,
      nowMs: NOW,
    });
    expect(statuses.get('a')?.map((i) => i.state)).toContain('may_exceed_limit');
    expect(statuses.get('a')?.map((i) => i.state)).not.toContain('over_limit');
  });

  it('is May Exceed Limit for a breach node not on the tree (a unit box)', () => {
    const statuses = siteStationLimitStatuses({
      allocation: allocation(99, [{ nodeId: 'unt_box', stationDbIds: ['b'] }]),
      appliedAllocations: null,
      nowMs: NOW,
    });
    expect(statuses.get('b')).toEqual([{ state: 'may_exceed_limit', severity: 'warning' }]);
  });

  it('stores the draw, the capacity, the over-capacity mark and every station on a circuit', () => {
    const health = siteLimitHealth({
      allocation: allocation(21, []),
      appliedAllocations: null,
      nowMs: NOW,
    });
    expect(health).toMatchObject({
      version: 1,
      at: new Date(NOW).toISOString(),
      drawKw: 21,
      capacityKw: 20,
      overCapacity: true,
    });
    expect(health.stations.map((x) => x.id)).toEqual(['a', 'b']);
    expect(
      siteLimitHealth({ allocation: allocation(20, []), appliedAllocations: null, nowMs: NOW })
        .overCapacity,
    ).toBe(false);
  });
});

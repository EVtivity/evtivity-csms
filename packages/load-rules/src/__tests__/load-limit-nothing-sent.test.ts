// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { entriesAfterNothingSent } from '../load-limit-failures.js';
import { evseDefaultUnchanged, evseLimitInFlight } from '../load-limit-evse-records.js';
import { expireWaits } from '../load-limit-reservations.js';
import { limitTransition, type LimitRecord } from '../load-limit-state.js';
import type { EvseLimitResult } from '../load-management-rules.js';
import type { AppliedAllocation } from '../load-limit-records.js';
import type { AppliedEvseDefault, AppliedEvseLimit } from '../evse-limit-profiles.js';

// A record waits for an
// answer only when its limit went out. An EVSE limit left waiting would be
// held back as on its way for up to 10 minutes while the car keeps its power.

const NOW = Date.parse('2030-01-01T00:00:00Z');
const NEXT_CYCLE = NOW + 10_000;

const held = (kw: number, evse = false): LimitRecord => ({
  state: 'accepted',
  commandId: 'before',
  sentKw: kw,
  mightKw: kw,
  ...(evse ? { priorLimitKw: kw } : {}),
});
/** A lowered EVSE limit the claim recorded: 11 kW held, 4 kW claimed. */
const lowered = (commandId: string): LimitRecord =>
  limitTransition(held(11, true), {
    type: 'send',
    commandId,
    kw: 4,
    evse: true,
    atMs: NOW,
    profileId: 7,
  });
const evse = (limit: LimitRecord): AppliedEvseLimit => ({
  sessionId: 's1',
  transactionId: 't1',
  evseNumber: 1,
  kind: 'ac',
  limitKw: 4,
  limitA: 6,
  phases: 3,
  rateUnit: 'A',
  limit,
});
const evseDefault = (limit: LimitRecord): AppliedEvseDefault => ({
  evseNumber: 1,
  unitId: null,
  kind: 'ac',
  limitKw: 4,
  limitA: 6,
  rateUnit: 'A',
  limit,
});
const entry = (extra: Partial<AppliedAllocation>): AppliedAllocation => ({
  stationId: 'A',
  stationDbId: 'a',
  allocatedKw: 4,
  limit: held(22),
  ...extra,
});

describe('entriesAfterNothingSent', () => {
  it('lets the next cycle send a lowered TxProfile again, counted at what the car still has', () => {
    const claimed = [entry({ evses: [evse(lowered('tx'))] })];
    const next: EvseLimitResult = {
      ...evse(lowered('tx')),
      unitId: null,
      reason: 'circuit_limit',
      paused: false,
    };
    // Without the correction the next cycle holds the limit back.
    expect(
      evseLimitInFlight(expireWaits(claimed, NEXT_CYCLE)[0]?.evses?.[0], next, 'A', NEXT_CYCLE),
    ).toBe(true);
    const [after] = entriesAfterNothingSent(claimed, new Set(['tx']));
    expect(after?.evses?.[0]?.limit).toMatchObject({ state: 'lost', mightKw: 11 });
    expect(evseLimitInFlight(after?.evses?.[0], next, 'A', NEXT_CYCLE)).toBe(false);
  });

  it('lets the next cycle send a lowered connector default again', () => {
    const claimed = [
      entry({ method: 'evse_defaults', evseDefaults: [evseDefault(lowered('def'))] }),
    ];
    const next = evseDefault(lowered('def'));
    const unchanged = (e: AppliedAllocation | undefined): boolean =>
      evseDefaultUnchanged(e?.evseDefaults?.[0], next, 7, NEXT_CYCLE);
    expect(unchanged(expireWaits(claimed, NEXT_CYCLE)[0])).toBe(true);
    const [after] = entriesAfterNothingSent(claimed, new Set(['def']));
    expect(after?.evseDefaults?.[0]?.limit).toMatchObject({ state: 'lost', mightKw: 11 });
    expect(unchanged(after)).toBe(false);
  });

  it('moves the record that waits, also after a changed method retired it', () => {
    const [after] = entriesAfterNothingSent(
      [
        entry({
          limit: limitTransition(held(22), { type: 'send', commandId: 'sta', kw: 4 }),
          credit: {
            until: '2030-01-01T01:00:00Z',
            // A clear of two profile ids: the record waits on the last command.
            limit: { state: 'awaiting', commandId: 'c2', mightKw: 30, clearCommandIds: ['c1'] },
          },
          retiredDefaults: [evseDefault(lowered('def'))],
          retiredEvses: [evse(lowered('tx'))],
        }),
      ],
      new Set(['sta', 'c1', 'def', 'tx']),
    );
    expect([
      after?.limit.state,
      after?.credit?.limit.state,
      after?.retiredDefaults?.[0]?.limit?.state,
      after?.retiredEvses?.[0]?.limit?.state,
    ]).toEqual(['lost', 'lost', 'lost', 'lost']);
    expect(after?.limit).toMatchObject({ mightKw: 22 });
  });

  it('leaves every record that does not wait for a command of this send', () => {
    const waiting = { ...lowered('newer'), cutUnanswered: true as const };
    const entries = [
      entry({ evses: [evse(limitTransition(lowered('tx'), { type: 'boot' }))] }),
      entry({ stationDbId: 'b', evses: [evse(waiting)] }),
      entry({
        stationDbId: 'c',
        evses: [
          evse(limitTransition(lowered('tx'), { type: 'accepted', commandId: 'tx', atMs: NOW })),
        ],
      }),
    ];
    expect(entriesAfterNothingSent(entries, new Set(['tx']))).toEqual(entries);
    expect(entriesAfterNothingSent(null, new Set(['tx']))).toEqual([]);
  });
});

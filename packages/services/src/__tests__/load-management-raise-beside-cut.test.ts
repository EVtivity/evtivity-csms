// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// D11 (issue 76, regular stations): on EVSE defaults a cut accepted but not yet
// followed counts at the limit its EVSE held before (R6), so the after-send count
// counts this send's cuts so, and a raise of another station sharing a node waits
// when it does not fit beside it (I12). The station's own raises stay with the
// raise claim.

import { describe, it, expect } from 'vitest';
import type { LimitRecord } from '@evtivity/load-rules/load-limit-state';
import type { AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import type { HierarchyNode, StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import { evseDefaultsCountAfterSendKw } from '@evtivity/load-rules/load-limit-evse-records';
import { heldRaiseNotSentCauses } from '../load-management-send.js';
import {
  raisesHeldBesideUnfollowed,
  raiseHoldSources,
} from '@evtivity/load-rules/load-management-rules';

const NOW = 1_000_000;

const value = (evseNumber: number, limitKw: number) => ({
  evseNumber,
  unitId: null,
  kind: 'ac' as const,
  limitA: limitKw / 0.69,
  limitKw,
  rateUnit: 'A' as const,
  stackLevel: 0 as const,
  ratingKw: 22,
});

const accepted = (kw: number, extra: Partial<LimitRecord> = {}): LimitRecord => ({
  state: 'accepted',
  commandId: `c-${String(kw)}`,
  sentKw: kw,
  mightKw: kw,
  sentAtMs: NOW - 60_000,
  ...extra,
});

const entry = (limits: LimitRecord[], allocatedKw: number): AppliedAllocation =>
  ({
    stationId: 'A',
    stationDbId: 'a',
    allocatedKw,
    method: 'evse_defaults',
    limit: { state: 'unknown', mightKw: null },
    evseDefaults: limits.map((limit, i) => ({ ...value(i + 1, limit.sentKw ?? 0), limit })),
  }) as unknown as AppliedAllocation;

describe('D11: the after-send count reads this send cuts', () => {
  // Both EVSEs at 11 kW, in force as sent.
  const held = entry([accepted(11), accepted(11)], 22);

  it('counts a cut of this send at the part before it, marked pending', () => {
    const after = evseDefaultsCountAfterSendKw(held, [value(1, 5), value(2, 5)]);
    expect(after).toEqual({ kw: 22, raises: false, pending: true });
    const cutAndRaise = evseDefaultsCountAfterSendKw(held, [value(1, 5), value(2, 15)]);
    expect(cutAndRaise).toEqual({ kw: 26, raises: true, pending: true });
  });

  it('counts nothing for a send that cuts nothing, and keeps a cut beside an unbound EVSE as before', () => {
    expect(evseDefaultsCountAfterSendKw(held, [value(1, 11), value(2, 11)])).toBeUndefined();
    expect(evseDefaultsCountAfterSendKw(held, [value(1, 11), value(2, 15)])).toBeUndefined();
    const unbound = entry([accepted(11), { state: 'refused', mightKw: null, sentKw: 0 }], 22);
    expect(evseDefaultsCountAfterSendKw(unbound, [value(1, 5), value(2, 5)])).toBeUndefined();
  });

  it('is no longer pending once the cut is accepted and still not followed (the next cycle)', () => {
    const cut = accepted(5, { priorLimitKw: 11, acceptedAtMs: NOW - 5_000 });
    const after = evseDefaultsCountAfterSendKw(entry([cut, accepted(5)], 10), [
      value(1, 5),
      value(2, 5),
    ]);
    expect(after).toEqual({ kw: 16, raises: false });
  });
});

describe('D11: a raise beside a cut of the same cycle (I12)', () => {
  const nodeBase = {
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    phases: 1,
    breakerRatingAmps: 100,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    safetyMarginKw: 0,
    children: [],
  };
  const st = (id: string, circuitId: string): StationPowerInfo =>
    ({
      id,
      stationId: id.toUpperCase(),
      circuitId,
      currentDrawKw: 0,
      phasePowerKw: null,
      maxPowerKw: 22,
      loadPriority: 5,
      isOnline: true,
      hasActiveSession: true,
      departureTime: null,
      minPowerKw: 0,
      rateUnit: 'A',
      circuitVoltageV: 230,
      circuitPhases: 1,
      sessions: [],
    }) as unknown as StationPowerInfo;
  const circuit = (id: string, stations: StationPowerInfo[]): HierarchyNode => ({
    ...nodeBase,
    type: 'circuit',
    id,
    name: id,
    maxContinuousKw: 20,
    stations,
  });
  // a (cut this cycle) and b share panel p1; c is under another panel.
  const roots = (panelKw: number): HierarchyNode[] => [
    {
      ...nodeBase,
      type: 'panel',
      id: 'p1',
      name: 'p1',
      maxContinuousKw: panelKw,
      stations: [],
      children: [circuit('ca', [st('a', 'ca')]), circuit('cb', [st('b', 'cb')])],
    },
    {
      ...nodeBase,
      type: 'panel',
      id: 'p2',
      name: 'p2',
      maxContinuousKw: 20,
      stations: [],
      children: [circuit('cc', [st('c', 'cc')])],
    },
  ];
  const allocations = [
    { stationId: 'A', stationDbId: 'a', allocatedKw: 10, currentDrawKw: 0 },
    { stationId: 'B', stationDbId: 'b', allocatedKw: 12, currentDrawKw: 0 },
    { stationId: 'C', stationDbId: 'c', allocatedKw: 18, currentDrawKw: 0 },
  ];
  const pending = new Map([['a', { kw: 16, raises: true, pending: true as const }]]);

  it('holds the raise of a station sharing the panel that does not fit beside the cut', () => {
    // Panel 24 kW: a at 16 kW leaves b 8 kW, below its 12 kW.
    const held = raisesHeldBesideUnfollowed(
      roots(24),
      'equal_share',
      new Map(),
      allocations,
      pending,
    );
    expect([...held]).toEqual(['b']);
  });

  it('holds nothing beside the cut when the panel has room, and never a station under another panel', () => {
    expect(
      raisesHeldBesideUnfollowed(roots(40), 'equal_share', new Map(), allocations, pending).size,
    ).toBe(0);
  });

  it('leaves the cut station own raise to the raise claim, unlike a cut counted from the records', () => {
    const fromRecords = new Map([['a', { kw: 16, raises: true }]]);
    expect([
      ...raisesHeldBesideUnfollowed(roots(40), 'equal_share', new Map(), allocations, fromRecords),
    ]).toEqual(['a']);
  });

  describe('the stations a held raise waits for a reading from (views and log)', () => {
    it('names the station above its allocation that shares a root with the held one', () => {
      expect(raiseHoldSources(roots(24), allocations, pending, new Set(['b']))).toEqual(
        new Map([['b', ['a']]]),
      );
    });

    it('names no station under another root', () => {
      expect(raiseHoldSources(roots(24), allocations, pending, new Set(['c']))).toEqual(new Map());
    });

    it('names the held station itself only when no other is above its allocation', () => {
      expect(raiseHoldSources(roots(24), allocations, pending, new Set(['a']))).toEqual(
        new Map([['a', ['a']]]),
      );
    });

    it('counts a count that is not a number as above its allocation (fail closed)', () => {
      expect(
        raiseHoldSources(
          roots(24),
          allocations,
          new Map([['a', { kw: Number.NaN }]]),
          new Set(['b']),
        ),
      ).toEqual(new Map([['b', ['a']]]));
      expect([
        ...raisesHeldBesideUnfollowed(
          roots(24),
          'equal_share',
          new Map(),
          allocations,
          new Map([['a', { kw: Number.NaN, raises: true }]]),
        ),
      ]).toContain('a');
    });

    it('names a count with no bound, and none at or below its allocation', () => {
      const held = new Set(['b']);
      expect(
        raiseHoldSources(roots(24), allocations, new Map([['a', { kw: null }]]), held),
      ).toEqual(new Map([['b', ['a']]]));
      expect(raiseHoldSources(roots(24), allocations, new Map([['a', { kw: 10 }]]), held)).toEqual(
        new Map(),
      );
    });
  });
});

describe('the allocation log cause of a raise held beside a lowered limit', () => {
  it('names the stations each held raise waits for, by command', () => {
    const causes = heldRaiseNotSentCauses(
      [
        { stationDbId: 'b', commandId: 'cmd-b1' },
        { stationDbId: 'b', commandId: 'cmd-b2' },
        { stationDbId: 'c', commandId: 'cmd-c' },
      ],
      new Map([['b', ['CS-A']]]),
    );
    expect(causes).toEqual(
      new Map([
        ['cmd-b1', { cause: 'awaiting_reading', awaitingReadingFrom: ['CS-A'] }],
        ['cmd-b2', { cause: 'awaiting_reading', awaitingReadingFrom: ['CS-A'] }],
      ]),
    );
  });

  it('gives no cause without the stations it waits for', () => {
    const held = [{ stationDbId: 'b', commandId: 'cmd-b' }];
    expect(heldRaiseNotSentCauses(held, undefined).size).toBe(0);
    expect(heldRaiseNotSentCauses(held, new Map([['b', []]])).size).toBe(0);
  });
});

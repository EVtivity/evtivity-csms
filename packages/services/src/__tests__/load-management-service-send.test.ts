// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dbState, pubsubState } from './helpers/load-management-service-mocks.js';
import { computeHierarchicalAllocation } from '@evtivity/load-rules/load-management-rules';
import { buildSiteHierarchy } from '../load-management-hierarchy.js';
import {
  dispatchAllocationSend,
  LOAD_MANAGEMENT_CUT_CONFIRM_MS,
  LOAD_MANAGEMENT_CUT_SENT_WAIT_MS,
  clearLoadManagementProfiles,
  prepareAllocationSend,
  limitSendCommand,
} from '../load-management-send.js';
import { stationRates } from '@evtivity/load-rules/load-management-allocate';
import { storedLimitsOf } from '../load-management-site-allocation.js';
import {
  buildLoadManagementProfile,
  LOAD_MANAGEMENT_PROFILE_ID,
  limitInUnit,
  loadManagementProfileId,
  isLoadManagementProfile,
  profileRateUnit,
  profileLimitKw,
  clearRemovesLoadManagementProfile,
} from '@evtivity/load-rules/load-management-profiles';
import { sendRateUnit } from '@evtivity/load-rules/load-management-rate-units';
import {
  parseAppliedAllocations,
  type AppliedAllocation,
} from '@evtivity/load-rules/load-limit-records';
import { limitReservations } from '@evtivity/load-rules/load-limit-reservations';
import { retiredDefaultReleases } from '@evtivity/load-rules/evse-limit-profiles';
import { mightMap } from '../load-management-credit-refresh.js';
import {
  type HierarchyNode,
  type AllocationResult,
} from '@evtivity/load-rules/load-management-model';
import { chargingNeedsProfileId } from '@evtivity/load-rules/charging-profile-ids';
import {
  dispatchAllocations,
  makeLogger,
  makeStation,
  resetLoadManagementService,
  setResult,
  splitCutsAndRaises,
} from './helpers/load-management-service-fixtures.js';

vi.mock('postgres', () => ({
  default: vi.fn(() => vi.fn()),
}));

vi.mock('@evtivity/database', async () =>
  (await import('./helpers/load-management-service-mocks.js')).databaseMock(),
);
vi.mock('drizzle-orm', async () =>
  (await import('./helpers/load-management-service-mocks.js')).drizzleMock(),
);
vi.mock('@evtivity/lib/pubsub-instance', async () =>
  (await import('./helpers/load-management-service-mocks.js')).pubsubInstanceMock(),
);

beforeEach(resetLoadManagementService);

describe('prepareAllocationSend station limit split per phase', () => {
  it('sends three times the highest phase share so that phase keeps its share', () => {
    const now = new Date('2026-06-04T10:00:00Z');
    const rates = new Map([['s1', { rateUnit: 'A' as const, voltageV: 230, phases: 3 }]]);
    const send = prepareAllocationSend(
      [
        {
          stationId: 'CS-001',
          stationDbId: 's1',
          allocatedKw: 11,
          currentDrawKw: 0,
          phaseWeights: { L1: 0.5, L2: 0.5, L3: 0 },
        },
      ],
      now,
      rates,
    );
    const [command] = [...send.stationCuts, ...send.stationRaises];
    const period = (
      command?.payload['chargingProfile'] as {
        chargingSchedule: { chargingSchedulePeriod: { limit: number }[] }[];
      }
    ).chargingSchedule[0]?.chargingSchedulePeriod[0];
    // 5.5 kW on each of L1 and L2: 23.9 A per phase, not the 15.9 A of an even spread.
    expect(period?.limit).toBe(23.9);
    expect(command?.kw).toBe(11);
  });

  it('orders by the enforced limit: an even split moving to two phases is a raise (review 4)', () => {
    const now = new Date('2026-06-04T10:00:00Z');
    // The station holds 30 kW spread evenly (10 kW a phase). The same 30 kW on
    // L1 and L2 only enforces 15 kW a phase, 45 kW in the station limit's terms.
    const send = prepareAllocationSend(
      [
        {
          stationId: 'CS-001',
          stationDbId: 's1',
          allocatedKw: 30,
          currentDrawKw: 0,
          phaseWeights: { L1: 0.5, L2: 0.5, L3: 0 },
        },
      ],
      now,
      new Map(),
      new Map([['s1', 30]]),
    );
    expect(send.stationCuts).toHaveLength(0);
    expect(send.stationRaises).toHaveLength(1);
    const [raise] = send.stationRaises;
    expect(raise != null ? limitSendCommand(raise).kw : null).toBeCloseTo(45, 6);
    // The even spread back is a cut of the enforced 45 kW.
    const back = prepareAllocationSend(
      [{ stationId: 'CS-001', stationDbId: 's1', allocatedKw: 30, currentDrawKw: 0 }],
      now,
      new Map(),
      new Map([['s1', 45]]),
    );
    expect(back.stationCuts).toHaveLength(1);
    expect(back.stationRaises).toHaveLength(0);
  });

  it('orders a limit by what its target may enforce now, reserved or not', () => {
    const order = (allocatedKw: number, mightKw?: number) => {
      const send = prepareAllocationSend(
        [{ stationId: 'LC01', stationDbId: 'lc', allocatedKw, currentDrawKw: 0 }],
        new Date('2026-06-04T10:00:00Z'),
        new Map(),
        new Map(mightKw == null ? [] : [['lc', mightKw]]),
        { reserved: new Set(['lc']) },
      );
      return [send.stationCuts.length, send.stationRaises.length];
    };
    // The budget of a zone that counts above it: up only behind the gate of every raise.
    expect(order(51, 29.4)).toEqual([0, 1]);
    expect(order(29.4, 29.4)).toEqual([1, 0]);
    expect(order(12, 29.4)).toEqual([1, 0]);
    expect(order(12)).toEqual([1, 0]);
  });

  it('records the stack level 1 limit each station is sent (third review 1)', () => {
    const now = new Date('2026-06-04T10:00:00Z');
    const rates = new Map([['s1', { rateUnit: 'A' as const, voltageV: 230, phases: 3 }]]);
    const allocations = [
      { stationId: 'CS-001', stationDbId: 's1', allocatedKw: 11, currentDrawKw: 0 },
      { stationId: 'CS-002', stationDbId: 's2', allocatedKw: 4, currentDrawKw: 0 },
    ];
    const credit = new Map([['s2', { baseKw: 3, validTo: new Date('2026-06-04T10:01:00Z') }]]);
    const send = prepareAllocationSend(allocations, now, rates, new Map(), { credit });
    // The state model's view of each command: a station limit at its kW, the
    // credit profile with its end, and the credit station's stack level 1 base.
    const commands = [...send.stationCuts, ...send.stationRaises].map(limitSendCommand);
    expect(commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stationDbId: 's1', target: 'station', kw: 11 }),
        expect.objectContaining({ stationDbId: 's2', target: 'station', kw: 3 }),
        expect.objectContaining({
          stationDbId: 's2',
          target: 'credit',
          kw: 4,
          validTo: '2026-06-04T10:01:00.000Z',
        }),
      ]),
    );
    expect(commands).toHaveLength(3);
  });
});

describe('buildLoadManagementProfile', () => {
  it('sends a ChargingStationMaxProfile on EVSE 0, never ChargingStationExternalConstraints', () => {
    const now = new Date('2026-10-13T12:00:30.500Z');
    const payload = buildLoadManagementProfile(22000, now) as {
      evseId: number;
      chargingProfile: Record<string, unknown> & {
        chargingSchedule: Array<Record<string, unknown>>;
      };
    };

    expect(payload.evseId).toBe(0);
    const profile = payload.chargingProfile;
    // OCPP 2.1 K01.FR.22: the CSMS SHALL NOT send ChargingStationExternalConstraints.
    expect(profile['chargingProfilePurpose']).toBe('ChargingStationMaxProfile');
    expect(profile['id']).toBe(LOAD_MANAGEMENT_PROFILE_ID);
    expect(profile['stackLevel']).toBe(1);
    expect(profile['chargingProfileKind']).toBe('Absolute');
    // K01.FR.40: an Absolute profile carries a startSchedule, here a minute back.
    expect(profile.chargingSchedule[0]?.['startSchedule']).toBe('2026-10-13T11:59:30.000Z');
    expect(profile.chargingSchedule[0]?.['chargingRateUnit']).toBe('W');
    expect(profile.chargingSchedule[0]?.['chargingSchedulePeriod']).toEqual([
      { startPeriod: 0, limit: 22000 },
    ]);
  });
});

describe('dispatchAllocations', () => {
  it('dispatches a charging profile per station and broadcasts the update', async () => {
    const allocations: AllocationResult[] = [
      { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 22.5, currentDrawKw: 10 },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 7.4, currentDrawKw: 3 },
    ];
    const log = makeLogger();

    await expect(dispatchAllocations('site-1', allocations, log)).resolves.toBe(true);

    const ocppPublishes = pubsubState.publish.mock.calls.filter((c) => c[0] === 'ocpp_commands');
    expect(ocppPublishes).toHaveLength(2);
    const payloads = ocppPublishes.map((c) => JSON.parse(c[1]));
    const p1 = payloads.find((p) => p.stationId === 'CS-001');
    const p2 = payloads.find((p) => p.stationId === 'CS-002');
    expect(p1.action).toBe('SetChargingProfile');
    expect(p1.payload.chargingProfile.chargingProfilePurpose).toBe('ChargingStationMaxProfile');
    // 22.5 kW -> 22500 W
    expect(p1.payload.chargingProfile.chargingSchedule[0].chargingSchedulePeriod[0].limit).toBe(
      22500,
    );
    expect(p2.payload.chargingProfile.chargingSchedule[0].chargingSchedulePeriod[0].limit).toBe(
      7400,
    );

    const broadcasts = pubsubState.publish.mock.calls.filter((c) => c[0] === 'csms_events');
    expect(broadcasts).toHaveLength(1);
    expect(JSON.parse(broadcasts[0]?.[1] as string)).toEqual({
      eventType: 'load.updated',
      siteId: 'site-1',
      stationId: null,
      sessionId: null,
    });
  });

  it('logs a failed publish, still broadcasts, and reports the failure', async () => {
    const log = makeLogger();
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'ocpp_commands') {
        throw new Error('redis down');
      }
    });

    const result = await dispatchAllocations(
      'site-1',
      [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 10, currentDrawKw: 0 }],
      log,
    );

    expect(result).toBe(false);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'CS-001' }),
      'Failed to dispatch SetChargingProfile',
    );
    const broadcasts = pubsubState.publish.mock.calls.filter((c) => c[0] === 'csms_events');
    expect(broadcasts).toHaveLength(1);
  });

  it('swallows a failing csms_events broadcast (best-effort SSE)', async () => {
    const log = makeLogger();
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'csms_events') {
        throw new Error('sse down');
      }
    });

    await expect(dispatchAllocations('site-1', [], log)).resolves.toBe(true);
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe('a raise whose publish failed (review 15)', () => {
  it('is counted at the higher of what it sent and what it held: the publish may have arrived', async () => {
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'ocpp_commands') throw new Error('redis reset');
    });
    const send = prepareAllocationSend(
      [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 30, currentDrawKw: 0 }],
      new Date(),
      new Map(),
      new Map([['sta_1', 20]]),
    );
    expect(send.stationRaises).toHaveLength(1);
    const outcome = await dispatchAllocationSend('site-1', send, makeLogger(), {
      beforeRaises: () => Promise.resolve(true),
    });
    expect(outcome.sent).toBe(false);
    expect(outcome.failures).toEqual([
      expect.objectContaining({
        stationDbId: 'sta_1',
        target: 'station',
        commandId: expect.any(String),
      }),
    ]);
  });
});

describe('clearLoadManagementProfiles', () => {
  it('clears the load management profile and its credit profile by id, once per station', async () => {
    const log = makeLogger();

    await expect(clearLoadManagementProfiles(['CS-001', 'CS-001', 'CS-002'], log)).resolves.toBe(
      true,
    );

    const clears = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map(
        (c) => JSON.parse(c[1]) as { stationId: string; payload: { chargingProfileId: number } },
      );
    expect(clears.map((c) => `${c.stationId}:${String(c.payload.chargingProfileId)}`)).toEqual([
      `CS-001:${String(LOAD_MANAGEMENT_PROFILE_ID)}`,
      `CS-001:${String(LOAD_MANAGEMENT_PROFILE_ID + 1)}`,
      `CS-002:${String(LOAD_MANAGEMENT_PROFILE_ID)}`,
      `CS-002:${String(LOAD_MANAGEMENT_PROFILE_ID + 1)}`,
    ]);
    expect(clears[0]).toMatchObject({ stationId: 'CS-001', action: 'ClearChargingProfile' });
  });
});

describe('load management profile id (K01.FR.80)', () => {
  it('stays above the station MaxExternalConstraintsId', () => {
    expect(loadManagementProfileId(null)).toBe(LOAD_MANAGEMENT_PROFILE_ID);
    expect(loadManagementProfileId('77')).toBe(LOAD_MANAGEMENT_PROFILE_ID);
    expect(loadManagementProfileId('2147400000')).toBe(2147400001);
    expect(loadManagementProfileId('not-a-number')).toBe(LOAD_MANAGEMENT_PROFILE_ID);
  });

  it('clears a station profile by its own id', async () => {
    setResult('stationConfigurations', [{ stationId: 'CS-001', value: '2147400000' }]);

    await clearLoadManagementProfiles(['CS-001'], makeLogger());

    const clear = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => JSON.parse(c[1]) as { payload: { chargingProfileId: number } });
    expect(clear[0]?.payload.chargingProfileId).toBe(2147400001);
  });
});

describe('unconfirmed load management limits', () => {
  it('picks a unit the station has not rejected, else its preferred one', () => {
    // A typed AC connector: a station reporting no unit takes A only with one.
    const stationEvses = [
      {
        evseNumber: 1,
        unitId: null,
        kind: 'ac' as const,
        typedKind: 'ac' as const,
        ratingA: 32,
        ratingKw: 22,
      },
    ];
    const station = { rateUnit: 'W' as const, supportedRateUnits: [], stationEvses };
    expect(sendRateUnit(station, [])).toBe('W');
    expect(sendRateUnit(station, ['W'])).toBe('A');
    // Without one it stays on W after a refused W.
    expect(sendRateUnit({ rateUnit: 'W', supportedRateUnits: [] }, ['W'])).toBe('W');
    expect(sendRateUnit(station, ['W', 'A'])).toBe('W');
    // A station that reports W only is never sent A.
    expect(sendRateUnit({ rateUnit: 'W', supportedRateUnits: ['W'] }, ['W'])).toBe('W');
    expect(sendRateUnit({ rateUnit: 'A', supportedRateUnits: ['A', 'W'] }, ['A'])).toBe('W');
  });

  it('recognizes the load management profile and reads its limit', () => {
    const profile = buildLoadManagementProfile(11_000, new Date('2026-01-01T00:00:00Z'))[
      'chargingProfile'
    ];
    expect(isLoadManagementProfile(profile)).toBe(true);
    expect(profileRateUnit(profile)).toBe('W');
    expect(profileLimitKw(profile, undefined)).toBe(11);
    expect(
      isLoadManagementProfile({
        id: LOAD_MANAGEMENT_PROFILE_ID,
        stackLevel: 0,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
      }),
    ).toBe(false);
    expect(
      isLoadManagementProfile({
        id: 100,
        stackLevel: 1,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
      }),
    ).toBe(false);
    const amps = {
      id: LOAD_MANAGEMENT_PROFILE_ID,
      stackLevel: 1,
      chargingProfilePurpose: 'ChargingStationMaxProfile',
      chargingSchedule: [{ chargingRateUnit: 'A', chargingSchedulePeriod: [{ limit: 10 }] }],
    };
    // 10 A x 230 V x 3 phases = 6.9 kW.
    expect(profileLimitKw(amps, { rateUnit: 'A', voltageV: 230, phases: 3 })).toBeCloseTo(6.9, 6);
    expect(profileLimitKw(amps, undefined)).toBeNull();
  });

  it('reads the last accepted limit of each station from its stored profile', async () => {
    setResult('chargingProfiles', [
      {
        stationId: 's1',
        profileData: {
          id: LOAD_MANAGEMENT_PROFILE_ID,
          stackLevel: 1,
          chargingProfilePurpose: 'ChargingStationMaxProfile',
          chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 9000 }] }],
        },
      },
      {
        // Another profile of the station: ignored.
        stationId: 's1',
        profileData: {
          id: 7,
          stackLevel: 0,
          chargingProfilePurpose: 'TxDefaultProfile',
          chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 50000 }] }],
        },
      },
    ]);

    const accepted = await storedLimitsOf(
      [makeStation({ id: 's1', stationId: 'CS-001', isOnline: false })],
      new Map(),
    );

    expect([...accepted]).toEqual([
      [
        's1',
        { limit: { state: 'accepted', sentKw: 9, mightKw: 9, sentInW: true, mightInW: true } },
      ],
    ]);
  });

  it('keeps a stored credit profile that may still hold as the credit record (review 7, I4)', async () => {
    const now = Date.parse('2026-11-24T12:00:00Z');
    const credit = (validTo: string) => ({
      stationId: 's1',
      profileData: {
        id: LOAD_MANAGEMENT_PROFILE_ID + 1,
        stackLevel: 2,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        validTo,
        chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 15000 }] }],
      },
    });
    const base = {
      stationId: 's1',
      profileData: {
        id: LOAD_MANAGEMENT_PROFILE_ID,
        stackLevel: 1,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 9000 }] }],
      },
    };
    const stations = [makeStation({ id: 's1', stationId: 'CS-001', isOnline: false })];
    // Ended 30 s ago: a station clock 60 s behind may still apply it.
    setResult('chargingProfiles', [base, credit(new Date(now - 30_000).toISOString())]);
    expect([...(await storedLimitsOf(stations, new Map(), now))]).toEqual([
      [
        's1',
        {
          limit: { state: 'accepted', sentKw: 9, mightKw: 9, sentInW: true, mightInW: true },
          credit: {
            // The stored copy names its id and end: a clear of it needs no other.
            limit: {
              state: 'accepted',
              sentKw: 15,
              mightKw: 15,
              sentInW: true,
              mightInW: true,
              sentProfileIds: [LOAD_MANAGEMENT_PROFILE_ID + 1],
              sentUntil: new Date(now - 30_000).toISOString(),
            },
            until: new Date(now - 30_000).toISOString(),
          },
        },
      ],
    ]);
    // Ended past the clock margin: only the base limit holds.
    setResult('chargingProfiles', [base, credit(new Date(now - 120_000).toISOString())]);
    expect([...(await storedLimitsOf(stations, new Map(), now))]).toEqual([
      [
        's1',
        { limit: { state: 'accepted', sentKw: 9, mightKw: 9, sentInW: true, mightInW: true } },
      ],
    ]);
  });
});

describe('circuit voltage, sub-panel phases and send order', () => {
  function node(
    overrides: Partial<HierarchyNode> & Pick<HierarchyNode, 'type' | 'id'>,
  ): HierarchyNode {
    return {
      name: overrides.id,
      maxContinuousKw: 100,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }

  function total(results: AllocationResult[]): number {
    return results.reduce((sum, r) => sum + r.allocatedKw, 0);
  }

  it('uses the circuit voltage of a 120 V branch for its limits in A', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 100,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '19.2',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: '120 V branch',
        breakerRatingAmps: 20,
        maxContinuousKw: '1.92',
        phaseConnections: null,
        voltageV: 120,
      },
    ]);
    setResult('unmanagedLoads', []);
    const station = makeStation({ id: 'sta_1', stationId: 'CS-001', circuitId: 'c1' });

    const roots = await buildSiteHierarchy('site-1', [station]);
    const circuit = roots[0]?.children[0];
    expect(circuit?.voltageV).toBe(120);
    expect(circuit?.ownVoltageV).toBe(120);

    const rate = stationRates(roots).get('sta_1');
    expect(rate?.voltageV).toBe(120);
    // 1440 W at 120 V is 12 A (at 240 V it would be 6 A).
    expect(limitInUnit(1440, rate && { ...rate, rateUnit: 'A' })).toBe(12);
  });

  it('ignores a circuit voltage on a three-phase panel', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 100,
        voltageV: 230,
        phases: 3,
        maxContinuousKw: '55.2',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'C1',
        breakerRatingAmps: 32,
        maxContinuousKw: '17.664',
        phaseConnections: null,
        voltageV: 120,
      },
    ]);
    setResult('unmanagedLoads', []);

    const roots = await buildSiteHierarchy('site-1', []);
    expect(roots[0]?.children[0]?.voltageV).toBe(230);
  });

  it('counts a 120 V circuit on one leg of a 240 V split-phase panel', () => {
    // 100 A x 240 V x 0.8 = 19.2 kW. A 120 V circuit draws its current from
    // one leg: 9.6 kW at 120 V is the full 80 A of that leg.
    const branch = node({
      type: 'circuit',
      id: 'c1',
      voltageV: 120,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 50 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 50 }),
      ],
    });
    const panel = node({ type: 'panel', id: 'p1', maxContinuousKw: 19.2, children: [branch] });

    const results = computeHierarchicalAllocation([panel], 'equal_share');
    expect(total(results)).toBeCloseTo(9.6, 6);
  });

  it('keeps the panel check unchanged for circuits at the panel voltage', () => {
    const circuit = node({
      type: 'circuit',
      id: 'c1',
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 50 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 50 }),
      ],
    });
    const panel = node({ type: 'panel', id: 'p1', maxContinuousKw: 19.2, children: [circuit] });

    const results = computeHierarchicalAllocation([panel], 'equal_share');
    expect(total(results)).toBeCloseTo(19.2, 6);
  });

  function threePhaseSite(subPanelPhases: string | null): HierarchyNode {
    const l2Circuit = node({
      type: 'circuit',
      id: 'c-l2',
      phases: 3,
      voltageV: 230,
      phaseConnections: 'L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 10 })],
    });
    const subCircuit = node({
      type: 'circuit',
      id: 'c-sub',
      voltageV: 230,
      stations: [makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 10 })],
    });
    const subPanel = node({
      type: 'panel',
      id: 'p-sub',
      voltageV: 230,
      maxContinuousKw: 100,
      phaseConnections: subPanelPhases,
      children: [subCircuit],
    });
    return node({
      type: 'panel',
      id: 'p-main',
      phases: 3,
      voltageV: 230,
      maxContinuousKw: 30,
      perPhaseCapacityKw: 10,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [l2Circuit, subPanel],
    });
  }

  it('counts a single-phase sub-panel without phases on every parent phase', () => {
    const results = computeHierarchicalAllocation([threePhaseSite(null)], 'equal_share');
    // L2 carries the L2 circuit and the whole sub-panel: both cut to 5 kW.
    expect(results.find((r) => r.stationDbId === 's1')?.allocatedKw).toBeCloseTo(5, 6);
    expect(results.find((r) => r.stationDbId === 's2')?.allocatedKw).toBeCloseTo(5, 6);
  });

  it('counts a sub-panel fed from L1 on L1 only', () => {
    const results = computeHierarchicalAllocation([threePhaseSite('L1')], 'equal_share');
    expect(results.find((r) => r.stationDbId === 's1')?.allocatedKw).toBeCloseTo(10, 6);
    expect(results.find((r) => r.stationDbId === 's2')?.allocatedKw).toBeCloseTo(10, 6);
  });

  it('cuts a sub-panel fed from L2 together with the L2 circuit', () => {
    const results = computeHierarchicalAllocation([threePhaseSite('L2')], 'equal_share');
    expect(total(results)).toBeCloseTo(10, 6);
  });

  it('orders limit cuts before raises', () => {
    const allocations: AllocationResult[] = [
      { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
      { stationId: 'CS-003', stationDbId: 'sta_3', allocatedKw: 7, currentDrawKw: 0 },
      { stationId: 'CS-004', stationDbId: 'sta_4', allocatedKw: 8, currentDrawKw: 0 },
    ];
    const previousKw = new Map([
      ['sta_1', 10],
      ['sta_2', 20],
      ['sta_4', 8],
    ]);

    const { cuts, raises } = splitCutsAndRaises(allocations, previousKw);
    // sta_3 holds no known limit (unlimited) and sta_4 keeps its own: both
    // go with the cuts.
    expect(cuts.map((a) => a.stationDbId)).toEqual(['sta_2', 'sta_3', 'sta_4']);
    expect(raises.map((a) => a.stationDbId)).toEqual(['sta_1']);
  });

  it('publishes every cut before any raise', async () => {
    const allocations: AllocationResult[] = [
      { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
    ];
    const previousKw = new Map([
      ['sta_1', 10],
      ['sta_2', 20],
    ]);

    await expect(
      dispatchAllocations('site-1', allocations, makeLogger(), new Date(), new Map(), previousKw),
    ).resolves.toBe(true);

    const order = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);
    expect(order).toEqual(['CS-002', 'CS-001']);
  });

  it('holds the raises back when a cut fails to publish', async () => {
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      if (channel === 'ocpp_commands' && message.includes('CS-002')) {
        throw new Error('redis down');
      }
    });
    const log = makeLogger();

    const result = await dispatchAllocations(
      'site-1',
      [
        { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
        { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
      ],
      log,
      new Date(),
      new Map(),
      new Map([
        ['sta_1', 10],
        ['sta_2', 20],
      ]),
    );

    expect(result).toBe(false);
    const sent = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);
    expect(sent).toEqual(['CS-002']);
    expect(log.warn).toHaveBeenCalledWith(
      { siteId: 'site-1', raiseCount: 1 },
      'Load management raises held back, not recorded',
    );
  });
});

describe('dispatchAllocations with per-EVSE limits', () => {
  const evseCommand = (transactionId: string, limitKw: number, previousKw?: number) => ({
    stationId: 'CS-001',
    stationDbId: 'sta_1',
    rateUnit: 'A' as const,
    limit: {
      sessionId: `ses_${transactionId}`,
      transactionId,
      evseNumber: transactionId === 'tx-a' ? 1 : 2,
      unitId: null,
      kind: 'ac' as const,
      limitA: (limitKw * 1000) / 690,
      limitKw,
      phases: 3,
      reason: 'station_share' as const,
      paused: false,
    },
    ...(previousKw != null ? { previousKw } : {}),
  });
  const describeSend = (message: string): string => {
    const command = JSON.parse(message) as {
      stationId: string;
      action: string;
      payload: { chargingProfile?: { chargingProfilePurpose: string; transactionId?: string } };
    };
    if (command.action === 'ClearChargingProfile') return `clear:${command.stationId}`;
    const profile = command.payload.chargingProfile;
    return profile?.chargingProfilePurpose === 'TxProfile'
      ? `evse:${String(profile.transactionId)}`
      : `station:${command.stationId}`;
  };

  it('sends station cuts, EVSE cuts, EVSE raises and clears, then station raises', async () => {
    const result = await dispatchAllocations(
      'site-1',
      [
        { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
        { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
      ],
      makeLogger(),
      new Date(),
      new Map(),
      new Map([
        ['sta_1', 10],
        ['sta_2', 20],
      ]),
      {
        evse: [evseCommand('tx-a', 12, 6), evseCommand('tx-b', 4, 8)],
        evseReleases: [{ stationId: 'CS-001', transactionId: 'tx-c' }],
      },
    );
    expect(result).toBe(true);
    const order = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => describeSend(c[1]));
    expect(order).toEqual([
      'station:CS-002',
      'evse:tx-b',
      'evse:tx-a',
      'clear:CS-001',
      'station:CS-001',
    ]);
  });

  it('holds every raise back when an EVSE cut fails', async () => {
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      if (channel === 'ocpp_commands' && message.includes('"tx-b"')) throw new Error('redis down');
    });
    const log = makeLogger();
    const result = await dispatchAllocations(
      'site-1',
      [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 }],
      log,
      new Date(),
      new Map(),
      new Map([['sta_1', 10]]),
      { evse: [evseCommand('tx-a', 12, 6), evseCommand('tx-b', 4, 8)] },
    );
    expect(result).toBe(false);
    const sent = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => describeSend(c[1]));
    expect(sent).toEqual(['evse:tx-b']);
    expect(log.warn).toHaveBeenCalledWith(
      { siteId: 'site-1', raiseCount: 2 },
      'Load management raises held back, not recorded',
    );
  });
});

describe('parseAppliedAllocations with per-EVSE limits', () => {
  it('keeps the EVSE limits of an entry', () => {
    const evses = [
      {
        sessionId: 'ses_1',
        transactionId: 'tx-1',
        evseNumber: 1,
        kind: 'ac',
        limitKw: 4.14,
        limitA: 6,
        phases: 3,
        rateUnit: 'A',
      },
    ];
    expect(
      parseAppliedAllocations([
        { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 10, evses },
      ]),
    ).toEqual([
      {
        stationId: 'CS-001',
        stationDbId: 'sta_1',
        allocatedKw: 10,
        limit: { state: 'unknown', mightKw: null },
        evses,
      },
    ]);
  });
});

describe('raises wait for the stations to confirm the cuts', () => {
  const allocations: AllocationResult[] = [
    { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
    { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
  ];
  const previousKw = new Map([
    ['sta_1', 10],
    ['sta_2', 20],
  ]);
  const sentTo = (): string[] =>
    pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);

  it('publishes a raise only after the station accepted the cut', async () => {
    const cut: { answer: (() => void) | null } = { answer: null };
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      pubsubState.answer(channel, message);
      const command = JSON.parse(message) as { stationId: string; commandId?: string };
      if (channel === 'ocpp_commands' && command.stationId === 'CS-002') {
        cut.answer = () => {
          const raw = JSON.stringify({
            commandId: command.commandId,
            response: { status: 'Accepted' },
          });
          for (const handler of pubsubState.handlers.get('ocpp_command_results') ?? []) {
            handler(raw);
          }
        };
      }
    });

    const send = dispatchAllocations(
      'site-1',
      allocations,
      makeLogger(),
      new Date(),
      new Map(),
      previousKw,
    );
    await vi.waitFor(() => expect(cut.answer).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sentTo()).toEqual(['CS-002']);
    cut.answer?.();
    await expect(send).resolves.toBe(true);
    expect(sentTo()).toEqual(['CS-002', 'CS-001']);
  });

  it('holds the raises back when the station refuses the cut', async () => {
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002'
        ? { response: { status: 'Rejected' } }
        : { response: { status: 'Accepted' } };
    const log = makeLogger();

    await expect(
      dispatchAllocations('site-1', allocations, log, new Date(), new Map(), previousKw),
    ).resolves.toBe(false);
    expect(sentTo()).toEqual(['CS-002']);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ raiseCount: 1 }),
      'Load management raises held back, not recorded',
    );
  });

  it('holds the raises back when the cut is not answered in time', async () => {
    vi.useFakeTimers();
    try {
      pubsubState.reply = (command) =>
        command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
      const log = makeLogger();
      const send = dispatchAllocations(
        'site-1',
        allocations,
        log,
        new Date(),
        new Map(),
        previousKw,
      );
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
      await expect(send).resolves.toBe(false);
      expect(sentTo()).toEqual(['CS-002']);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ stationId: 'CS-002' }),
        'Load management limit cut not answered in time, raises held back',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('measures the cut wait from the CALL send, not the publish (issue 76)', async () => {
    vi.useFakeTimers();
    try {
      // The cut waits 4 s behind the station's other CALLs; the station answers
      // 4.9 s after it got it, 8.9 s after the publish.
      pubsubState.timing = (command) =>
        command.stationId === 'CS-002' ? { sentAfterMs: 4_000, replyAfterMs: 4_900 } : null;
      const log = makeLogger();
      const send = dispatchAllocations(
        'site-1',
        allocations,
        log,
        new Date(),
        new Map(),
        previousKw,
      );
      await vi.advanceTimersByTimeAsync(8_900);
      await expect(send).resolves.toBe(true);
      expect(sentTo()).toEqual(['CS-002', 'CS-001']);
      const cut = pubsubState.publish.mock.calls.find(
        (c) => c[0] === 'ocpp_commands' && c[1].includes('CS-002'),
      );
      expect(JSON.parse(cut?.[1] ?? '{}')).toMatchObject({ notifySent: true, noQueue: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds the raises when the answer comes more than 5 s after the CALL send', async () => {
    vi.useFakeTimers();
    try {
      pubsubState.timing = (command) =>
        command.stationId === 'CS-002' ? { sentAfterMs: 1_000, replyAfterMs: 5_100 } : null;
      const send = dispatchAllocations(
        'site-1',
        allocations,
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      );
      await vi.advanceTimersByTimeAsync(6_001);
      await expect(send).resolves.toBe(false);
      expect(sentTo()).toEqual(['CS-002']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends the wait at the marker wait when the CALL never goes out (no sent marker)', async () => {
    vi.useFakeTimers();
    try {
      pubsubState.timing = (command) =>
        command.stationId === 'CS-002' ? { sentAfterMs: null, replyAfterMs: 0 } : null;
      let settled = false;
      const send = dispatchAllocations(
        'site-1',
        allocations,
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      ).then((ok) => {
        settled = true;
        return ok;
      });
      // No marker: the cycle stops waiting at the marker wait, never the 30 s queue timeout (M3).
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_SENT_WAIT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(send).resolves.toBe(false);
      expect(sentTo()).toEqual(['CS-002']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a first limit with the cuts: a station with no known limit is unlimited (review item 6)', async () => {
    const first: AllocationResult = {
      stationId: 'CS-003',
      stationDbId: 'sta_3',
      allocatedKw: 4.14,
      currentDrawKw: 0,
      limitedBy: 'idle',
    };
    const { cuts, raises } = splitCutsAndRaises(
      [allocations[1] as AllocationResult, first],
      previousKw,
    );
    expect(cuts.map((a) => a.stationDbId)).toEqual(['sta_2', 'sta_3']);
    expect(raises).toEqual([]);
    // Every cut goes out at once (nothing waits on them when no raise follows).
    pubsubState.reply = () => null;
    await expect(
      dispatchAllocations(
        'site-1',
        [allocations[1] as AllocationResult, first],
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      ),
    ).resolves.toBe(true);
    expect(sentTo().sort()).toEqual(['CS-002', 'CS-003']);
  });

  it('waits for no answer to a limit that lowers nothing', async () => {
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    await expect(
      dispatchAllocations(
        'site-1',
        [
          { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
          { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 20, currentDrawKw: 0 },
        ],
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      ),
    ).resolves.toBe(true);
    expect(sentTo()).toEqual(['CS-002', 'CS-001']);
  });

  it('waits for no answer when no raise follows the cuts', async () => {
    pubsubState.reply = () => null;
    await expect(
      dispatchAllocations(
        'site-1',
        [{ stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 }],
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      ),
    ).resolves.toBe(true);
    expect(sentTo()).toEqual(['CS-002']);
  });
});

describe('the old EVSE defaults of a station that moves to the Whole-Station Limit', () => {
  // Its station limit was cleared (accepted, no limit held) while it was on EVSE defaults.
  const nowMs = Date.parse('2026-12-27T12:00:00Z');
  const cleared = { state: 'accepted' as const, commandId: 'c-clear', mightKw: null };
  const old = (evseNumber: number) => ({
    evseNumber,
    unitId: null,
    kind: 'ac' as const,
    limitA: 16,
    limitKw: 11,
    rateUnit: 'A' as const,
    limit: {
      state: 'accepted' as const,
      commandId: `c-${String(evseNumber)}`,
      sentKw: 11,
      mightKw: null,
    },
  });
  const entry: AppliedAllocation = {
    stationId: 'CS-001',
    stationDbId: 'sta_1',
    allocatedKw: 22,
    limit: cleared,
    retiredDefaults: [old(1), old(2)],
  };
  const station = makeStation({ id: 'sta_1', stationId: 'CS-001', maxPowerKw: 22 });
  const actions = (): string[] =>
    pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { action: string }).action);

  async function cycle(reply: { response: { status: string } } | null): Promise<boolean> {
    // As the cycle does: the reserved stations keep their old defaults, this one is not reserved.
    const reserved = new Set(limitReservations([station], [entry], { nowMs }).keys());
    expect(reserved.size).toBe(0);
    const releases = retiredDefaultReleases(
      [entry],
      new Map([['sta_1', station]]),
      new Set(),
      nowMs,
      reserved,
    );
    expect(releases.map((r) => r.evseNumber)).toEqual([1, 2]);
    pubsubState.reply = () => reply;
    const send = prepareAllocationSend(
      [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 15, currentDrawKw: 0 }],
      new Date(nowMs),
      new Map(),
      mightMap([entry], new Map([['sta_1', entry]]), new Map(), nowMs),
      { defaultReleases: releases },
    );
    return (await dispatchAllocationSend('site-1', send, makeLogger())).sent;
  }

  it('are cleared only after the station accepted its new limit', async () => {
    expect(await cycle({ response: { status: 'Accepted' } })).toBe(true);
    expect(actions()).toEqual([
      'SetChargingProfile',
      'ClearChargingProfile',
      'ClearChargingProfile',
    ]);
  });

  it('stay when the station refuses the new limit', async () => {
    expect(await cycle({ response: { status: 'Rejected' } })).toBe(false);
    expect(actions()).toEqual(['SetChargingProfile']);
  });

  it('stay when the new limit is not answered', async () => {
    vi.useFakeTimers();
    try {
      const sent = cycle(null);
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
      expect(await sent).toBe(false);
      expect(actions()).toEqual(['SetChargingProfile']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('send ordering on the enforced limit (review items 1, 2, 4, 7, 8)', () => {
  const sentTo = (): string[] =>
    pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);
  const cutAndRaise: AllocationResult[] = [
    { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
    { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
  ];
  const previous = new Map([
    ['sta_1', 10],
    ['sta_2', 20],
  ]);

  it('holds the raise when the site lock is lost while the cut is pending (item 4)', async () => {
    const cut: { answer: (() => void) | null } = { answer: null };
    pubsubState.reply = () => null;
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      const command = JSON.parse(message) as { stationId: string; commandId?: string };
      if (channel === 'ocpp_commands' && command.stationId === 'CS-002') {
        cut.answer = () => {
          const raw = JSON.stringify({
            commandId: command.commandId,
            response: { status: 'Accepted' },
          });
          for (const handler of pubsubState.handlers.get('ocpp_command_results') ?? [])
            handler(raw);
        };
      }
    });
    const log = makeLogger();
    const send = dispatchAllocationSend(
      'site-1',
      prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous),
      log,
      // The raise claim of runLimitSend is fenced: it records nothing once another worker holds the site.
      { beforeRaises: () => Promise.resolve(dbState.fence.holds) },
    );
    await vi.waitFor(() => expect(cut.answer).not.toBeNull());
    // Another worker took the site (cycle_fence bumped) while the cut was pending.
    dbState.fence.holds = false;
    cut.answer?.();
    const outcome = await send;
    expect(sentTo()).toEqual(['CS-002']);
    expect(outcome.sent).toBe(false);
    expect(outcome.heldCommandIds.map((h) => h.stationDbId)).toEqual(['sta_1']);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Load management raises held back, not recorded',
    );
  });

  it('awaits no cut of a station counted at its reservation (item 7)', async () => {
    // The station refuses every limit and never answers: the raise still goes out.
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    const outcome = await dispatchAllocationSend(
      'site-1',
      prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous, {
        reserved: new Set(['sta_2']),
      }),
      makeLogger(),
    );
    expect(outcome).toMatchObject({ sent: true, failures: [], heldCommandIds: [] });
    expect(sentTo()).toEqual(['CS-002', 'CS-001']);
  });

  // Issue 76 queue fix, L1: a newer limit replaced the cut in the OCPP server's
  // queue before it was sent. Its record belongs to the newer send: no failure
  // (never lost, no backoff, nothing for R7), and this send's raises still wait.
  it('L1: a cut replaced before it was sent is no failure, and the raises wait', async () => {
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002'
        ? { error: 'replaced by a newer SetChargingProfile', replaced: true }
        : { response: { status: 'Accepted' } };
    const outcome = await dispatchAllocationSend(
      'site-1',
      prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous),
      makeLogger(),
    );
    expect(outcome.failures).toEqual([]);
    expect(outcome.sent).toBe(false);
    expect(outcome.heldCommandIds.map((h) => h.stationDbId)).toEqual(['sta_1']);
    expect(sentTo()).toEqual(['CS-002']);
  });

  // L2: the reply wait starts at the sent marker; the time the cut waited in
  // the station's queue (40 s here, behind a full round of limits) never counts.
  it('L2: a cut sent 40 s after its publish and answered 1 s later is confirmed', async () => {
    vi.useFakeTimers();
    try {
      pubsubState.timing = (command) =>
        command.stationId === 'CS-002' ? { sentAfterMs: 40_000, replyAfterMs: 1_000 } : null;
      const sending = dispatchAllocationSend(
        'site-1',
        prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous),
        makeLogger(),
      );
      await vi.advanceTimersByTimeAsync(41_001);
      const outcome = await sending;
      expect(outcome).toMatchObject({ sent: true, failures: [], heldCommandIds: [] });
      expect(sentTo()).toEqual(['CS-002', 'CS-001']);
      // Every limit goes out with its replace key: the id of the profile it sets (D7).
      const published = pubsubState.publish.mock.calls
        .filter((c) => c[0] === 'ocpp_commands')
        .map((c) => JSON.parse(c[1]) as { replaceKey?: string });
      expect(published.map((p) => p.replaceKey)).toEqual([
        `lm:profile:${String(LOAD_MANAGEMENT_PROFILE_ID)}`,
        `lm:profile:${String(LOAD_MANAGEMENT_PROFILE_ID)}`,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends the cut unconfirmed when replies cannot be received, and holds the raise (item 8)', async () => {
    pubsubState.subscribeFails = true;
    const log = makeLogger();
    const outcome = await dispatchAllocationSend(
      'site-1',
      prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous),
      log,
    );
    expect(sentTo()).toEqual(['CS-002']);
    expect(outcome.sent).toBe(false);
    expect(outcome.failures).toEqual([
      expect.objectContaining({
        stationDbId: 'sta_2',
        target: 'station',
        commandId: expect.any(String),
      }),
    ]);
    expect(outcome.heldCommandIds.map((h) => h.stationDbId)).toEqual(['sta_1']);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'CS-002' }),
      'Load management limit cut replies cannot be received, the cut is sent unconfirmed',
    );
  });
});

describe('clears that can remove the load management limit (review 8)', () => {
  const none: {
    chargingProfilePurpose: string | null;
    stackLevel: number | null;
    evseId: number | null;
  } = { chargingProfilePurpose: null, stackLevel: null, evseId: null };

  it('matches the station limit and credit ids only, never an EVSE limit TxProfile id', () => {
    const profileId = LOAD_MANAGEMENT_PROFILE_ID + 50;
    const byId = (id: number) =>
      clearRemovesLoadManagementProfile({ ...none, chargingProfileId: id }, profileId);
    expect(byId(profileId)).toBe(true);
    expect(byId(profileId + 1)).toBe(true);
    expect(byId(LOAD_MANAGEMENT_PROFILE_ID)).toBe(false);
    expect(byId(chargingNeedsProfileId('CS-001', 'tx-1'))).toBe(false);
  });

  it('matches criteria a station max profile at stack level 1 or 2 on EVSE 0 meets', () => {
    const rule = (c: Partial<typeof none>) =>
      clearRemovesLoadManagementProfile(
        { ...none, chargingProfileId: null, ...c },
        LOAD_MANAGEMENT_PROFILE_ID,
      );
    expect(rule({})).toBe(true);
    expect(rule({ chargingProfilePurpose: 'ChargePointMaxProfile', stackLevel: 2 })).toBe(true);
    expect(rule({ chargingProfilePurpose: 'TxProfile' })).toBe(false);
    expect(rule({ stackLevel: 0 })).toBe(false);
    expect(rule({ evseId: 1 })).toBe(false);
  });
});

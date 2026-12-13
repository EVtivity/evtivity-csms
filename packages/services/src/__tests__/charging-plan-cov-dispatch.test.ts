// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The stored plan as the plan profile clear reads it: invalid entries and
// profile states are dropped, the plan sends no TxProfile of its own, a plan
// TxProfile held from before is cleared once, and a failed restore after a
// failed clear is logged.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSubClient, ServiceLogger } from '@evtivity/lib';
import type { PlanSessionRow } from '@evtivity/database';
import type { StationPowerInfo } from '@evtivity/load-rules/load-management-model';

const dbMock = vi.hoisted(() => ({
  getSitePlan: vi.fn(),
  listPlanSessions: vi.fn(),
  isFleetChargingEnabled: vi.fn(),
  patchSitePlanEntries: vi.fn(),
  /** Results of the next db.select().from().where() reads, in order. */
  selectResults: [] as unknown[][],
}));

vi.mock('@evtivity/database', () => {
  const chain = (): unknown => {
    const c: Record<string, unknown> = {};
    c['from'] = () => c;
    c['where'] = () => Promise.resolve(dbMock.selectResults.shift() ?? []);
    return c;
  };
  return {
    db: { select: () => chain() },
    chargingStations: { id: {}, stationId: {}, ocppProtocol: {} },
    evChargingNeeds: {},
    stationConfigurations: {},
    isOperatorStation: vi.fn(),
    getSitePlan: dbMock.getSitePlan,
    listPlanSessions: dbMock.listPlanSessions,
    isFleetChargingEnabled: dbMock.isFleetChargingEnabled,
    patchSitePlanEntries: dbMock.patchSitePlanEntries,
    applyStationLimitEvent: vi.fn().mockResolvedValue(true),
    client: {},
  };
});

const { clearSitePlanProfiles, clearDepotPlanProfiles, planOwnedSessionIds } =
  await import('../charging-plan-dispatch.js');

const NOW = Date.UTC(2026, 10, 2, 1, 0, 0);
const MIN = 60_000;
const slotStarts = [NOW, NOW + 15 * MIN, NOW + 30 * MIN].map((ms) => new Date(ms).toISOString());

const station: StationPowerInfo = {
  id: 'sta_a',
  stationId: 'DEPOT-01',
  circuitId: 'cir_a',
  currentDrawKw: 0,
  phasePowerKw: null,
  maxPowerKw: 100,
  loadPriority: 5,
  isOnline: true,
  hasActiveSession: true,
  departureTime: null,
  minPowerKw: 0,
  rateUnit: 'W',
  profileId: 1_000_000_000,
};

const session: PlanSessionRow = {
  id: 'ses_1',
  stationDbId: 'sta_a',
  evseDbId: 'evs_1',
  vehicleId: 'veh_1',
  transactionId: 'tx-1',
  energyDeliveredWh: 0,
  lastSocPercent: null,
  lastSocAt: null,
  evseMaxKw: 100,
  acCharging: false,
  evseNumber: 1,
};

const liveProfile = {
  id: 42,
  hash: 'h',
  slotStartMs: NOW,
  state: 'accepted',
  sentAt: new Date(NOW).toISOString(),
};

function plan(entries: unknown) {
  return {
    computedAt: new Date(NOW),
    staleAt: null,
    trigger: 'slot_boundary',
    slotStarts,
    plan: entries,
  };
}

function makeLogger(): ServiceLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

let publish: ReturnType<typeof vi.fn>;
let pubsub: PubSubClient;

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.selectResults = [];
  dbMock.isFleetChargingEnabled.mockResolvedValue(true);
  dbMock.listPlanSessions.mockResolvedValue([session]);
  dbMock.patchSitePlanEntries.mockResolvedValue(1);
  publish = vi.fn(() => Promise.resolve());
  pubsub = { publish, subscribe: vi.fn(), close: vi.fn() } as unknown as PubSubClient;
});

function published(): Array<{ action: string; payload: Record<string, unknown> }> {
  return publish.mock.calls.map(
    (c) => JSON.parse(c[1] as string) as { action: string; payload: Record<string, unknown> },
  );
}

describe('stored plan entries read by the clear', () => {
  it('drops entries that are not plan entries and profiles that are not profile states', async () => {
    dbMock.getSitePlan.mockResolvedValue(
      plan([
        null,
        'junk',
        { departureId: 'd', sessionId: 's', stationDbId: 'x' },
        {
          departureId: 'dep_bad',
          sessionId: 'ses_bad',
          stationDbId: 'sta_a',
          powerKw: [1],
          profile: { ...liveProfile, state: 'unknown' },
        },
        {
          departureId: 'dep_str',
          sessionId: 'ses_str',
          stationDbId: 'sta_a',
          powerKw: [1],
          profile: 'accepted',
        },
        {
          departureId: 'dep_1',
          sessionId: 'ses_1',
          stationDbId: 'sta_a',
          powerKw: [1],
          profile: {
            ...liveProfile,
            state: 'rejected',
            repliedAt: 'r',
            rejectedAt: 'j',
            clearedAt: 'old',
            rejectedUnits: ['A', 'X', 'W'],
          },
        },
      ]),
    );
    dbMock.selectResults.push([{ id: 'sta_a', stationId: 'DEPOT-01' }]);
    const cleared = await clearSitePlanProfiles('sit_1', makeLogger(), { pubsub, nowMs: NOW });
    expect(cleared).toBe(1);
    expect(dbMock.patchSitePlanEntries).toHaveBeenCalledWith('sit_1', [
      {
        sessionId: 'ses_1',
        patch: {
          profile: {
            id: 42,
            hash: 'h',
            slotStartMs: NOW,
            state: 'cleared',
            sentAt: liveProfile.sentAt,
            repliedAt: 'r',
            rejectedAt: 'j',
            rejectedUnits: ['A', 'W'],
            clearedAt: new Date(NOW).toISOString(),
          },
        },
      },
    ]);
  });

  it('reads a plan that is not a list as no entries', async () => {
    dbMock.getSitePlan.mockResolvedValue(plan({ not: 'a list' }));
    expect(await clearSitePlanProfiles('sit_1', makeLogger(), { pubsub, nowMs: NOW })).toBe(0);
    expect(dbMock.patchSitePlanEntries).not.toHaveBeenCalled();
  });

  it('logs when the state cannot be put back after a failed clear', async () => {
    dbMock.getSitePlan.mockResolvedValue(
      plan([
        {
          departureId: 'd',
          sessionId: 'ses_1',
          stationDbId: 'sta_a',
          powerKw: [1],
          profile: liveProfile,
        },
      ]),
    );
    dbMock.selectResults.push([{ id: 'sta_a', stationId: 'DEPOT-01' }]);
    publish.mockRejectedValueOnce(new Error('redis down'));
    dbMock.patchSitePlanEntries
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('db down'));
    const log = makeLogger();
    expect(await clearSitePlanProfiles('sit_1', log, { pubsub, nowMs: NOW })).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'sit_1' }),
      'Plan profile state not restored after a failed clear',
    );
  });
});

describe('clearDepotPlanProfiles with the stored plan', () => {
  const ctx = (log: ServiceLogger = makeLogger()) => ({
    siteId: 'sit_1',
    stations: [station],
    log,
    nowMs: NOW + MIN,
    pubsub,
  });

  it('sends nothing without a stored plan', async () => {
    dbMock.getSitePlan.mockResolvedValueOnce(null);
    expect(await clearDepotPlanProfiles(ctx())).toBe(0);
    expect(publish).not.toHaveBeenCalled();
  });

  it('sends a planned session no TxProfile: its slot power goes into load management', async () => {
    dbMock.getSitePlan.mockResolvedValue(
      plan([
        {
          departureId: 'dep_1',
          sessionId: 'ses_1',
          stationDbId: 'sta_a',
          evseDbId: 'evs_1',
          minKw: 0,
          powerKw: [20, 20, 20],
          preconditioning: [true, true, true],
        },
      ]),
    );
    expect(await clearDepotPlanProfiles(ctx())).toBe(0);
    expect(publish).not.toHaveBeenCalled();
    expect(dbMock.patchSitePlanEntries).not.toHaveBeenCalled();
  });

  it('clears a plan TxProfile held from before once, state first, never sending a new one', async () => {
    dbMock.getSitePlan.mockResolvedValue(
      plan([
        {
          departureId: 'dep_1',
          sessionId: 'ses_1',
          stationDbId: 'sta_a',
          powerKw: [20, 20, 20],
          profile: liveProfile,
        },
      ]),
    );
    expect(await clearDepotPlanProfiles(ctx())).toBe(1);
    expect(published()).toHaveLength(1);
    expect(published()[0]).toMatchObject({
      stationId: 'DEPOT-01',
      action: 'ClearChargingProfile',
      payload: { chargingProfileId: 42 },
    });
    expect(dbMock.patchSitePlanEntries).toHaveBeenCalledWith('sit_1', [
      {
        sessionId: 'ses_1',
        patch: { profile: expect.objectContaining({ state: 'cleared' }) },
      },
    ]);
    expect(dbMock.patchSitePlanEntries.mock.invocationCallOrder[0]).toBeLessThan(
      publish.mock.invocationCallOrder[0] ?? 0,
    );
  });
});

describe('planOwnedSessionIds', () => {
  const entries = [
    { departureId: 'd1', sessionId: 'ses_planned', stationDbId: 'sta_a', powerKw: [1] },
    {
      departureId: 'd2',
      sessionId: 'ses_left_live',
      stationDbId: 'sta_a',
      powerKw: [1],
      left: true,
      profile: liveProfile,
    },
    {
      departureId: 'd3',
      sessionId: 'ses_left_cleared',
      stationDbId: 'sta_a',
      powerKw: [1],
      left: true,
      profile: { ...liveProfile, state: 'cleared' },
    },
  ];

  it('names only the sessions whose plan profile is still due a clear, planned or not', async () => {
    dbMock.getSitePlan.mockResolvedValue(plan(entries));
    expect([...(await planOwnedSessionIds('sit_1'))]).toEqual(['ses_left_live']);
    dbMock.isFleetChargingEnabled.mockResolvedValue(false);
    expect([...(await planOwnedSessionIds('sit_1'))]).toEqual(['ses_left_live']);
  });

  it('is empty without a plan', async () => {
    dbMock.getSitePlan.mockResolvedValue(null);
    expect((await planOwnedSessionIds('sit_1')).size).toBe(0);
  });
});

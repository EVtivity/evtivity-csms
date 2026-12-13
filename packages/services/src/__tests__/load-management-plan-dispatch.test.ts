// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PubSubClient, ServiceLogger } from '@evtivity/lib';

const dbMock = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    getSitePlan: vi.fn(),
    listPlanSessions: vi.fn(),
    isFleetChargingEnabled: vi.fn(),
    patchSitePlanEntries: vi.fn(async () => {
      calls.push('patch');
      return 1;
    }),
    applyStationLimitEvent: vi.fn(async (_sql: unknown, _id: string, event: { type: string }) => {
      calls.push(event.type);
      return true;
    }),
    select: vi.fn(),
    /** Results of the next db.select().from().where() reads, in order. */
    selectResults: [] as unknown[][],
  };
});

vi.mock('@evtivity/database', () => {
  const chain = (): unknown => {
    const c: Record<string, unknown> = {};
    c['from'] = () => c;
    c['where'] = () => Promise.resolve(dbMock.selectResults.shift() ?? []);
    return c;
  };
  dbMock.select.mockImplementation(() => chain());
  return {
    db: { select: dbMock.select },
    chargingStations: { id: {}, stationId: {} },
    evChargingNeeds: {},
    stationConfigurations: {},
    isOperatorStation: vi.fn(),
    getSitePlan: dbMock.getSitePlan,
    listPlanSessions: dbMock.listPlanSessions,
    isFleetChargingEnabled: dbMock.isFleetChargingEnabled,
    patchSitePlanEntries: dbMock.patchSitePlanEntries,
    applyStationLimitEvent: dbMock.applyStationLimitEvent,
    client: {},
  };
});

import { clearDepotPlanProfiles, clearSitePlanProfiles } from '../charging-plan-dispatch.js';
import { withRejectedProfiles } from '../charging-plan.service.js';
import { type StoredPlanEntry } from '../charging-plan-stored.js';
import type { StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import type { PlanSessionRow } from '@evtivity/database';

const NOW = Date.UTC(2026, 10, 2, 1, 0, 0);
const MIN = 60_000;

const station: StationPowerInfo = {
  id: 'sta_a',
  stationId: 'DEPOT-01',
  circuitId: 'cir_a',
  currentDrawKw: 0,
  phasePowerKw: null,
  maxPowerKw: 50,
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
  evseMaxKw: 50,
  acCharging: false,
  evseNumber: 1,
};

const slotStarts = [NOW, NOW + 15 * MIN, NOW + 30 * MIN].map((ms) => new Date(ms).toISOString());

function entry(overrides: Partial<StoredPlanEntry> = {}): StoredPlanEntry {
  return {
    departureId: 'vdp_1',
    vehicleId: 'veh_1',
    sessionId: 'ses_1',
    stationDbId: 'sta_a',
    evseDbId: 'evs_1',
    minKw: 0,
    powerKw: [20, 20, 40],
    ...overrides,
  };
}

function makeLogger(): ServiceLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

describe('withRejectedProfiles', () => {
  it('marks the departure of a refused profile at risk', () => {
    const writes = withRejectedProfiles(
      [
        {
          departureId: 'vdp_1',
          readiness: 'on_track',
          readinessReason: null,
          plannedKwh: 10,
          deliveredKwh: 0,
          shortfallKwh: 0,
          predictedReadyAt: null,
        },
      ],
      [
        entry({
          profile: {
            id: 1,
            hash: 'h',
            slotStartMs: NOW,
            state: 'rejected',
            sentAt: new Date(NOW).toISOString(),
          },
        }),
      ],
    );
    expect(writes[0]).toMatchObject({ readiness: 'at_risk', readinessReason: 'profile_rejected' });
  });
});

describe('clearDepotPlanProfiles: the plan sends no TxProfile, only clears', () => {
  let publish: ReturnType<typeof vi.fn>;
  let pubsub: PubSubClient;
  const sentProfile = {
    id: 42,
    hash: 'h',
    slotStartMs: NOW,
    state: 'accepted' as const,
    sentAt: new Date(NOW).toISOString(),
  };

  beforeEach(() => {
    dbMock.calls.length = 0;
    dbMock.selectResults = [];
    dbMock.isFleetChargingEnabled.mockResolvedValue(true);
    dbMock.listPlanSessions.mockResolvedValue([session]);
    publish = vi.fn(async () => {
      dbMock.calls.push('publish');
    });
    pubsub = { publish, subscribe: vi.fn(), close: vi.fn() } as unknown as PubSubClient;
  });

  const ctx = () => ({
    siteId: 'sit_1',
    stations: [station],
    log: makeLogger(),
    nowMs: NOW + MIN,
    pubsub,
  });
  const plan = (entries: unknown[]) => ({
    computedAt: new Date(NOW),
    staleAt: null,
    trigger: 'slot_boundary',
    slotStarts,
    plan: entries,
  });

  it('sends a planned session no TxProfile in any slot', async () => {
    dbMock.getSitePlan.mockResolvedValue(plan([entry()]));
    for (const nowMs of [NOW + MIN, NOW + 16 * MIN, NOW + 31 * MIN]) {
      expect(await clearDepotPlanProfiles({ ...ctx(), nowMs })).toBe(0);
    }
    expect(dbMock.select).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(dbMock.patchSitePlanEntries).not.toHaveBeenCalled();
  });

  it('clears the plan TxProfile a planned session holds from before once, state first', async () => {
    // Load management sends the session its own TxProfile with the same id: the old one goes.
    dbMock.getSitePlan.mockResolvedValue(plan([entry({ profile: sentProfile })]));
    expect(await clearDepotPlanProfiles(ctx())).toBe(1);
    expect(dbMock.calls.slice(0, 2)).toEqual(['patch', 'publish']);
    const messages = publish.mock.calls.map(
      (c) => JSON.parse(c[1] as string) as { action: string },
    );
    expect(messages.map((m) => m.action)).toEqual(['ClearChargingProfile']);
  });

  it('clears the profile of a session that left the plan once, state first', async () => {
    dbMock.getSitePlan.mockResolvedValue(
      plan([entry({ profile: sentProfile, left: true }), entry({ sessionId: 'ses_2' })]),
    );
    expect(await clearDepotPlanProfiles(ctx())).toBe(1);
    expect(dbMock.calls.slice(0, 2)).toEqual(['patch', 'publish']);
    expect(dbMock.patchSitePlanEntries).toHaveBeenNthCalledWith(1, 'sit_1', [
      {
        sessionId: 'ses_1',
        patch: { profile: expect.objectContaining({ id: 42, state: 'cleared' }) },
      },
    ]);
    const [, message] = publish.mock.calls[0] as [string, string];
    expect(JSON.parse(message)).toMatchObject({
      stationId: 'DEPOT-01',
      action: 'ClearChargingProfile',
      payload: { chargingProfileId: 42 },
    });
  });

  it('sends a station on EVSE defaults no plan profile and clears one it holds', async () => {
    const onDefaults = { ...station, limitMethod: 'evse_defaults_l0' as const };
    // Nothing held: nothing sent at all.
    dbMock.getSitePlan.mockResolvedValue(plan([entry()]));
    expect(await clearDepotPlanProfiles({ ...ctx(), stations: [onDefaults] })).toBe(0);
    expect(publish).not.toHaveBeenCalled();
    // A plan profile sent before the method changed is cleared once, state first.
    dbMock.getSitePlan.mockResolvedValue(plan([entry({ profile: sentProfile })]));
    expect(await clearDepotPlanProfiles({ ...ctx(), stations: [onDefaults] })).toBe(1);
    const messages = publish.mock.calls.map(
      (c) => JSON.parse(c[1] as string) as { action: string },
    );
    expect(messages.map((m) => m.action)).toEqual(['ClearChargingProfile']);
  });

  it('marks the profile of an ended session cleared without a clear', async () => {
    dbMock.listPlanSessions.mockResolvedValue([]);
    dbMock.getSitePlan.mockResolvedValue(plan([entry({ profile: sentProfile, left: true })]));
    expect(await clearDepotPlanProfiles(ctx())).toBe(0);
    expect(dbMock.patchSitePlanEntries).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it('puts the state back when the clear cannot be published', async () => {
    publish.mockRejectedValueOnce(new Error('redis down'));
    dbMock.getSitePlan.mockResolvedValue(plan([entry({ profile: sentProfile, left: true })]));
    expect(await clearDepotPlanProfiles(ctx())).toBe(0);
    expect(dbMock.patchSitePlanEntries).toHaveBeenLastCalledWith('sit_1', [
      { sessionId: 'ses_1', patch: { profile: sentProfile } },
    ]);
  });

  it('clears every live plan profile of a site whose load management was turned off', async () => {
    dbMock.getSitePlan.mockResolvedValue(plan([entry({ profile: sentProfile })]));
    dbMock.selectResults.push([{ id: 'sta_a', stationId: 'DEPOT-01' }]);
    expect(await clearSitePlanProfiles('sit_1', makeLogger(), { pubsub, nowMs: NOW })).toBe(1);
    expect(dbMock.calls).toEqual(['patch', 'publish']);
    const [, message] = publish.mock.calls[0] as [string, string];
    expect(JSON.parse(message)).toMatchObject({
      stationId: 'DEPOT-01',
      action: 'ClearChargingProfile',
      payload: { chargingProfileId: 42 },
    });
    // Nothing live, nothing read or sent.
    dbMock.getSitePlan.mockResolvedValue(plan([entry()]));
    expect(await clearSitePlanProfiles('sit_1', makeLogger(), { pubsub, nowMs: NOW })).toBe(0);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('clears every live plan profile while fleet charging is off', async () => {
    dbMock.isFleetChargingEnabled.mockResolvedValue(false);
    dbMock.getSitePlan.mockResolvedValue(plan([entry({ profile: sentProfile })]));
    expect(await clearDepotPlanProfiles(ctx())).toBe(1);
    const [, message] = publish.mock.calls[0] as [string, string];
    expect(JSON.parse(message)).toMatchObject({ action: 'ClearChargingProfile' });
  });
});

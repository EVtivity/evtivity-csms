// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PubSubClient } from '@evtivity/lib';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import type { TxProfileStation } from '@evtivity/services/iso15118-send-decision';

const fleetMock = vi.hoisted(() => ({
  isFleetChargingEnabled: vi.fn(() => Promise.resolve(false)),
  isIso15118Enabled: vi.fn(() => Promise.resolve(true)),
  markSitePlanStale: vi.fn(() => Promise.resolve(true)),
  markLoadManagementStale: vi.fn(() => Promise.resolve(true)),
  requestLoadManagementRecompute: vi.fn(() => Promise.resolve()),
  applyStationLimitEvent: vi.fn((): Promise<boolean> => Promise.resolve(true)),
}));

vi.mock('@evtivity/database', async (importOriginal) => ({
  getDefaultMaxPowerW: vi.fn(() => Promise.resolve(11000)),
  isFleetChargingEnabled: fleetMock.isFleetChargingEnabled,
  isIso15118Enabled: fleetMock.isIso15118Enabled,
  markSitePlanStale: fleetMock.markSitePlanStale,
  markLoadManagementStale: fleetMock.markLoadManagementStale,
  requestLoadManagementRecompute: fleetMock.requestLoadManagementRecompute,
  applyStationLimitEvent: fleetMock.applyStationLimitEvent,
  operatorStationSql: (await importOriginal<typeof import('@evtivity/database')>())
    .operatorStationSql,
}));

const capMock = vi.hoisted(() => {
  const capKwMock = vi.fn((): Promise<number | null> => Promise.resolve(null));
  return {
    capKwMock,
    sessionProfileCap: vi.fn(async (stationUuid: string, transactionId: string) => ({
      capKw: await (capKwMock as (...args: unknown[]) => Promise<number | null>)(
        stationUuid,
        transactionId,
      ),
      perEvse: false,
      station: null as TxProfileStation | null,
    })),
  };
});
vi.mock('@evtivity/services/session-profile-cap', () => capMock);

import {
  computeAndSendChargingProfile,
  departurePlanSiteId,
  renegotiateChargingNeedsProfile,
} from '../services/charging-profile-computer.js';
import { evMaxPowerW, requestedEnergyWh } from '@evtivity/lib/ev-charging-needs-limit';

const sqlCalls: string[] = [];
const sqlValues: unknown[][] = [];
let sqlResults: unknown[][] = [];

function createSqlMock(...results: unknown[][]): unknown {
  sqlCalls.length = 0;
  sqlValues.length = 0;
  sqlResults = results;
  let index = 0;
  const fn = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    sqlCalls.push(strings.join('?'));
    sqlValues.push(values);
    const result = sqlResults[index] ?? [];
    index++;
    return Promise.resolve(result);
  };
  return Object.assign(fn, {
    json: (v: unknown) => v,
    unsafe: (text: string) => ({ unsafe: text }),
  });
}

const NOW = new Date('2026-10-13T10:00:00.000Z');

function sentCommand(pubsub: PubSubClient): Record<string, unknown> {
  const call = vi.mocked(pubsub.publish).mock.calls.find((c) => c[0] === 'ocpp_commands');
  return JSON.parse(call?.[1] as string) as Record<string, unknown>;
}

describe('evMaxPowerW', () => {
  it('multiplies AC current and voltage, by three for three-phase', () => {
    const ac = { evMaxCurrent: 16, evMaxVoltage: 230, energyAmount: 1, evMinCurrent: 6 };
    expect(
      evMaxPowerW({ requestedEnergyTransfer: 'AC_single_phase', acChargingParameters: ac }, 0),
    ).toBe(3680);
    expect(
      evMaxPowerW({ requestedEnergyTransfer: 'AC_three_phase', acChargingParameters: ac }, 0),
    ).toBe(11040);
  });

  it('uses DC evMaxPower, else current times voltage', () => {
    expect(
      evMaxPowerW(
        {
          requestedEnergyTransfer: 'DC',
          dcChargingParameters: { evMaxCurrent: 200, evMaxVoltage: 400, evMaxPower: 50000 },
        },
        0,
      ),
    ).toBe(50000);
    expect(
      evMaxPowerW(
        {
          requestedEnergyTransfer: 'DC',
          dcChargingParameters: { evMaxCurrent: 100, evMaxVoltage: 400 },
        },
        0,
      ),
    ).toBe(40000);
  });

  it('uses the ISO 15118-20 maxChargePower for any transfer mode', () => {
    expect(
      evMaxPowerW(
        { requestedEnergyTransfer: 'AC_BPT', v2xChargingParameters: { maxChargePower: 6000 } },
        0,
      ),
    ).toBe(6000);
  });

  it('falls back to the configured default without EV parameters', () => {
    expect(evMaxPowerW({ requestedEnergyTransfer: 'AC_single_phase' }, 7400)).toBe(7400);
  });
});

describe('requestedEnergyWh', () => {
  it('reads energyAmount of the AC and DC parameters and the V2X target', () => {
    expect(requestedEnergyWh({ acChargingParameters: { energyAmount: 5000 } })).toBe(5000);
    expect(requestedEnergyWh({ dcChargingParameters: { energyAmount: 20000 } })).toBe(20000);
    expect(requestedEnergyWh({ v2xChargingParameters: { evTargetEnergyRequest: 8000 } })).toBe(
      8000,
    );
    expect(requestedEnergyWh({ energyAmount: 5000 })).toBeNull();
  });
});

describe('computeAndSendChargingProfile', () => {
  let pubsub: PubSubClient;

  beforeEach(() => {
    pubsub = {
      publish: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
      close: vi.fn().mockResolvedValue(undefined),
    };
  });

  it('sends a TxProfile for the transaction with startSchedule and the departure rate', async () => {
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: {
          requestedEnergyTransfer: 'AC_three_phase',
          departureTime: '2026-10-13T12:00:00.000Z',
          acChargingParameters: {
            energyAmount: 5000,
            evMinCurrent: 6,
            evMaxCurrent: 32,
            evMaxVoltage: 230,
          },
        },
        maxScheduleTuples: 3,
      },
      NOW,
    );

    const command = sentCommand(pubsub);
    expect(command.action).toBe('SetChargingProfile');
    // Recorded on the station entry, so never queued for a later reconnect (review M2).
    expect(command.noQueue).toBe(true);
    const id = chargingNeedsProfileId('CS-1', 'tx-1');
    expect(command.payload).toEqual({
      evseId: 1,
      chargingProfile: {
        id,
        stackLevel: 1,
        chargingProfilePurpose: 'TxProfile',
        chargingProfileKind: 'Absolute',
        transactionId: 'tx-1',
        chargingSchedule: [
          {
            id,
            startSchedule: NOW.toISOString(),
            chargingRateUnit: 'W',
            chargingSchedulePeriod: [{ startPeriod: 0, limit: 2500 }],
          },
        ],
      },
    });
    // The CSMS schedule is not stored as an EV charging schedule, but kept on
    // the needs row to check the EV schedule against (K15.FR.11/12).
    expect(sqlCalls.some((q) => q.includes('ev_charging_schedules'))).toBe(false);
    const storeIndex = sqlCalls.findIndex((q) => q.includes('SET csms_charging_profile'));
    expect(sqlValues[storeIndex]?.[0]).toEqual({ payload: command.payload, renegotiations: 0 });
  });

  it('sends no profile when its EVSE limit record cannot be written (review 10)', async () => {
    fleetMock.applyStationLimitEvent.mockRejectedValueOnce(new Error('database down'));
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: {
          requestedEnergyTransfer: 'AC_three_phase',
          acChargingParameters: { evMinCurrent: 6, evMaxCurrent: 32, evMaxVoltage: 230 },
        },
        maxScheduleTuples: 3,
      },
      NOW,
    );
    // Unrecorded, the TxProfile could hold more than load management counts.
    const published = (pubsub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[0] === 'ocpp_commands',
    );
    expect(published).toHaveLength(0);
  });

  it('records the TxProfile by its profile id and command id before it goes out (I8d)', async () => {
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: {
          requestedEnergyTransfer: 'AC_three_phase',
          acChargingParameters: { evMinCurrent: 6, evMaxCurrent: 32, evMaxVoltage: 230 },
        },
        maxScheduleTuples: 3,
      },
      NOW,
    );
    const command = sentCommand(pubsub);
    const recorded = fleetMock.applyStationLimitEvent.mock.calls.map(
      (c) => (c as unknown[])[2] as Record<string, unknown>,
    );
    expect(recorded).toContainEqual(
      expect.objectContaining({
        type: 'txProfileSent',
        evseNumber: 1,
        profileId: chargingNeedsProfileId('CS-1', 'tx-1'),
        transactionId: 'tx-1',
        commandId: command.commandId,
      }),
    );
  });

  it('sends no profile when its TxProfile record cannot be written', async () => {
    fleetMock.applyStationLimitEvent
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('database down'));
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: {
          requestedEnergyTransfer: 'AC_three_phase',
          acChargingParameters: { evMinCurrent: 6, evMaxCurrent: 32, evMaxVoltage: 230 },
        },
        maxScheduleTuples: 3,
      },
      NOW,
    );
    const published = (pubsub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[0] === 'ocpp_commands',
    );
    expect(published).toHaveLength(0);
  });

  it('sends a load-managed station on any method no TxProfile and asks for a recompute', async () => {
    for (const loadLimitMethod of ['station_max', 'evse_defaults_l1', 'evse_defaults_l0']) {
      vi.mocked(pubsub.publish).mockClear();
      fleetMock.requestLoadManagementRecompute.mockClear();
      capMock.sessionProfileCap.mockResolvedValueOnce({
        capKw: 7,
        perEvse: true,
        station: { managed: true, loadManagementEnabled: true, loadLimitMethod },
      });
      const sql = createSqlMock([{ max_power_kw: 22 }], []);
      await computeAndSendChargingProfile(
        sql as never,
        pubsub,
        {
          stationUuid: 'sta_1',
          stationOcppId: 'CS-1',
          evseId: 1,
          transactionId: 'tx-1',
          chargingNeeds: {
            requestedEnergyTransfer: 'AC_three_phase',
            acChargingParameters: { evMinCurrent: 6, evMaxCurrent: 32, evMaxVoltage: 230 },
          },
          maxScheduleTuples: 3,
        },
        NOW,
      );
      const published = (pubsub.publish as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => c[0] === 'ocpp_commands',
      );
      expect(published, loadLimitMethod).toHaveLength(0);
      expect(fleetMock.applyStationLimitEvent).not.toHaveBeenCalled();
      expect(fleetMock.requestLoadManagementRecompute).toHaveBeenCalledWith(
        sql,
        { stationOcppId: 'CS-1' },
        'iso15118_needs',
      );
    }
  });

  it('sends nothing once the ISO 15118 setting is off', async () => {
    fleetMock.isIso15118Enabled.mockResolvedValueOnce(false);
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_single_phase' },
        maxScheduleTuples: 3,
      },
      NOW,
    );
    expect(vi.mocked(pubsub.publish)).not.toHaveBeenCalled();
    expect(fleetMock.applyStationLimitEvent).not.toHaveBeenCalled();
    expect(fleetMock.requestLoadManagementRecompute).not.toHaveBeenCalled();
  });

  it('never allows more than the EVSE limit or the tariff limit of the session', async () => {
    capMock.capKwMock.mockResolvedValueOnce(4.1404);
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_three_phase' },
      },
      NOW,
    );
    expect(capMock.capKwMock).toHaveBeenCalledWith('sta_1', 'tx-1');
    const payload = sentCommand(pubsub).payload as {
      chargingProfile: { chargingSchedule: Array<{ chargingSchedulePeriod: unknown[] }> };
    };
    expect(payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod).toEqual([
      { startPeriod: 0, limit: 4140 },
    ]);
  });

  it('sends the lower limit at once when a cut landed between the cap read and the send', async () => {
    capMock.capKwMock.mockResolvedValueOnce(11).mockResolvedValueOnce(4.1404);
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_three_phase' },
      },
      NOW,
    );
    const limits = vi
      .mocked(pubsub.publish)
      .mock.calls.filter((c) => c[0] === 'ocpp_commands')
      .map((c) => {
        const cmd = JSON.parse(c[1]) as {
          payload: {
            chargingProfile: { chargingSchedule: Array<{ chargingSchedulePeriod: unknown[] }> };
          };
        };
        return cmd.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod;
      });
    expect(limits).toEqual([[{ startPeriod: 0, limit: 11000 }], [{ startPeriod: 0, limit: 4140 }]]);
    const stores = sqlCalls.filter((q) => q.includes('SET csms_charging_profile'));
    expect(stores).toHaveLength(2);
  });

  it('keeps the sent profile and asks load management to resend when the second cap read fails (third review 5)', async () => {
    capMock.capKwMock
      .mockResolvedValueOnce(4.1404)
      .mockRejectedValueOnce(new Error('database down'));
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_three_phase' },
      },
      NOW,
    );
    const sends = vi.mocked(pubsub.publish).mock.calls.filter((c) => c[0] === 'ocpp_commands');
    expect(sends).toHaveLength(1);
    // The profile may have replaced an EVSE limit the failed read would have shown.
    expect(fleetMock.markLoadManagementStale).toHaveBeenCalledWith(sql, 'CS-1');
    expect(fleetMock.requestLoadManagementRecompute).toHaveBeenCalledWith(
      sql,
      { stationOcppId: 'CS-1' },
      'iso15118_profile',
    );
  });

  it('sends the profile once when the cap did not fall after the send', async () => {
    capMock.capKwMock.mockResolvedValueOnce(4.1404).mockResolvedValueOnce(4.1404);
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_three_phase' },
      },
      NOW,
    );
    const sends = vi.mocked(pubsub.publish).mock.calls.filter((c) => c[0] === 'ocpp_commands');
    expect(sends).toHaveLength(1);
    // Not limited per EVSE: the profile replaced no EVSE limit, so nothing is resent.
    expect(fleetMock.markLoadManagementStale).not.toHaveBeenCalled();
  });

  it('asks load management to resend the EVSE limit the profile replaced on a station limited per EVSE', async () => {
    const perEvse = { capKw: 6.9, perEvse: true, station: null };
    capMock.sessionProfileCap.mockResolvedValueOnce(perEvse).mockResolvedValueOnce(perEvse);
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_three_phase' },
      },
      NOW,
    );
    expect(fleetMock.markLoadManagementStale).toHaveBeenCalledWith(sql, 'CS-1');
    expect(fleetMock.requestLoadManagementRecompute).toHaveBeenCalledWith(
      sql,
      { stationOcppId: 'CS-1' },
      'iso15118_profile',
    );
  });

  it('sends 0 W while load management pauses the EVSE', async () => {
    capMock.capKwMock.mockResolvedValueOnce(0);
    const sql = createSqlMock([{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_three_phase' },
      },
      NOW,
    );
    const payload = sentCommand(pubsub).payload as {
      chargingProfile: { chargingSchedule: Array<{ chargingSchedulePeriod: unknown[] }> };
    };
    expect(payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod).toEqual([
      { startPeriod: 0, limit: 0 },
    ]);
  });

  it('sends dynamic control needs one TxProfile schedule within maxScheduleTuples (K19.FR.07)', async () => {
    const sql = createSqlMock([], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: {
          requestedEnergyTransfer: 'AC_BPT',
          controlMode: 'DynamicControl',
          v2xChargingParameters: { maxChargePower: 5000, maxDischargePower: 5000 },
        },
        maxScheduleTuples: 1,
      },
      NOW,
    );
    const payload = sentCommand(pubsub).payload as {
      evseId: number;
      chargingProfile: {
        chargingProfilePurpose: string;
        transactionId: string;
        chargingSchedule: Array<Record<string, unknown>>;
      };
    };
    expect(payload.evseId).toBe(1);
    expect(payload.chargingProfile.chargingProfilePurpose).toBe('TxProfile');
    expect(payload.chargingProfile.transactionId).toBe('tx-1');
    expect(payload.chargingProfile.chargingSchedule).toHaveLength(1);
    const schedule = payload.chargingProfile.chargingSchedule[0]!;
    expect(schedule['chargingSchedulePeriod']).toEqual([{ startPeriod: 0, limit: 5000 }]);
    // No price schedule, so no list can exceed maxScheduleTuples (K17.FR.19).
    expect(schedule['absolutePriceSchedule']).toBeUndefined();
    expect(schedule['priceLevelSchedule']).toBeUndefined();
  });

  it('uses the configured default power for an EV without parameters', async () => {
    const sql = createSqlMock([], []);
    await computeAndSendChargingProfile(
      sql as never,
      pubsub,
      {
        stationUuid: 'sta_1',
        stationOcppId: 'CS-1',
        evseId: 1,
        transactionId: 'tx-1',
        chargingNeeds: { requestedEnergyTransfer: 'AC_single_phase' },
      },
      NOW,
    );
    const profile = (sentCommand(pubsub).payload as Record<string, unknown>).chargingProfile as {
      chargingSchedule: Array<{ chargingSchedulePeriod: unknown[] }>;
    };
    expect(profile.chargingSchedule[0]?.chargingSchedulePeriod).toEqual([
      { startPeriod: 0, limit: 11000 },
    ]);
  });
});

describe('renegotiateChargingNeedsProfile', () => {
  const pubsub = (): PubSubClient => ({
    publish: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
    close: vi.fn().mockResolvedValue(undefined),
  });
  const input = { stationUuid: 'sta_1', stationOcppId: 'CS-1', evseId: 1 };

  it('sends the stored profile again while renegotiations remain', async () => {
    const payload = { evseId: 1, chargingProfile: { id: 7, transactionId: 'tx-1' } };
    const sql = createSqlMock([{ csms_charging_profile: { payload, renegotiations: 1 } }]);
    const ps = pubsub();
    await expect(renegotiateChargingNeedsProfile(sql as never, ps, input)).resolves.toBe(true);
    expect(sentCommand(ps)).toMatchObject({ action: 'SetChargingProfile', payload });
    expect(sqlCalls[0]).toContain("'{renegotiations}'");
  });

  it('sends nothing when the limit is reached or no profile is stored', async () => {
    const sql = createSqlMock([]);
    const ps = pubsub();
    await expect(renegotiateChargingNeedsProfile(sql as never, ps, input)).resolves.toBe(false);
    expect(ps.publish).not.toHaveBeenCalled();
  });
});

describe('a session the depot plan charges', () => {
  const input = {
    stationUuid: 'sta_1',
    stationOcppId: 'CS-1',
    evseId: 1,
    transactionId: 'tx-1',
    chargingNeeds: { requestedEnergyTransfer: 'DC' },
    maxScheduleTuples: 3,
  };
  let pubsub: PubSubClient;

  beforeEach(() => {
    fleetMock.isFleetChargingEnabled.mockResolvedValue(true);
    pubsub = {
      publish: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
      close: vi.fn().mockResolvedValue(undefined),
    };
  });

  it('sends no profile and marks the site plan stale at a Departure Aware site', async () => {
    const sql = createSqlMock([{ site_id: 'sit_depot' }]);
    await computeAndSendChargingProfile(sql as never, pubsub, input, NOW);
    expect(pubsub.publish).not.toHaveBeenCalled();
    expect(fleetMock.markSitePlanStale).toHaveBeenCalledWith(
      'sit_depot',
      'charging_needs',
      undefined,
      { departureAwareOnly: true },
    );
    expect(sqlCalls).toHaveLength(1);
    expect(sqlCalls[0]).toContain("strategy = 'departure_aware'");
    expect(sqlCalls[0]).toContain('is_enabled = true');
    // Only a session the plan holds or a bound departure yields.
    expect(sqlCalls[0]).toContain('vehicle_departures');
    expect(sqlCalls[0]).toContain("e->>'sessionId' = s.id");
    expect(sqlValues[0]).toEqual(['sta_1', 'tx-1']);
  });

  it('computes the profile as before for an unplanned session or another strategy', async () => {
    const sql = createSqlMock([], [{ max_power_kw: 22 }], []);
    await computeAndSendChargingProfile(sql as never, pubsub, input, NOW);
    expect(fleetMock.markSitePlanStale).not.toHaveBeenCalled();
    expect(sentCommand(pubsub).action).toBe('SetChargingProfile');
  });

  it('reads no site while fleet charging is off', async () => {
    fleetMock.isFleetChargingEnabled.mockResolvedValue(false);
    const sql = createSqlMock();
    expect(await departurePlanSiteId(sql as never, 'sta_1', 'tx-1')).toBeNull();
    expect(sqlCalls).toHaveLength(0);
  });
});

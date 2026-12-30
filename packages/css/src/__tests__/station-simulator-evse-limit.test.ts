// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// An AC EVSE cannot charge below 6 A per phase (IEC 61851-1): under a lower limit it
// draws nothing and reports SuspendedEVSE once, and charges again at 6 A or more.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { StationConfig } from '../station-simulator.js';
import { defaultResponse, liveHarness, priv, silenceConsole, type Harness } from './sim-harness.js';

const T0 = Date.parse('2026-11-01T02:00:00.000Z');

beforeEach(() => {
  silenceConsole();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function powerW(h: Harness, evseId = 1): number {
  return (
    (priv(h, 'meterGens') as Map<number, { currentPowerW: number }>).get(evseId)?.currentPowerW ?? 0
  );
}

function chargingStates(h: Harness): unknown[] {
  return h
    .sent('TransactionEvent')
    .filter((e) => e['triggerReason'] === 'ChargingStateChanged')
    .map((e) => (e['transactionInfo'] as Record<string, unknown>)['chargingState']);
}

function statuses(h: Harness): unknown[] {
  return h.sent('StatusNotification').map((s) => s['status']);
}

function txProfile21(txId: string, limitA: number): Record<string, unknown> {
  return {
    evseId: 1,
    chargingProfile: {
      id: 3000,
      stackLevel: 1,
      chargingProfilePurpose: 'TxProfile',
      chargingProfileKind: 'Absolute',
      transactionId: txId,
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: 'A',
          startSchedule: new Date(T0).toISOString(),
          chargingSchedulePeriod: [{ startPeriod: 0, limit: limitA }],
        },
      ],
    },
  };
}

function txProfile16(limitA: number): Record<string, unknown> {
  return {
    connectorId: 1,
    csChargingProfiles: {
      chargingProfileId: 30,
      stackLevel: 1,
      chargingProfilePurpose: 'TxProfile',
      chargingProfileKind: 'Absolute',
      chargingSchedule: {
        chargingRateUnit: 'A',
        startSchedule: new Date(T0).toISOString(),
        chargingSchedulePeriod: [{ startPeriod: 0, limit: limitA }],
      },
    },
  };
}

async function charging(h: Harness): Promise<string> {
  await h.sim.plugIn(1);
  const txId = await h.sim.startCharging(1, 'CARD-1');
  await vi.advanceTimersByTimeAsync(10_000);
  return txId;
}

describe('AC EVSE below 6 A (2.1)', () => {
  it('draws 0 and reports SuspendedEVSE once, then resumes at 6 A', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await charging(h);
    expect(powerW(h)).toBeGreaterThan(0);
    h.sendCall.mockClear();

    await h.invoke('SetChargingProfile', txProfile21(txId, 5));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(powerW(h)).toBe(0);
    expect(chargingStates(h)).toEqual(['SuspendedEVSE']);
    const periodic = h
      .sent('TransactionEvent')
      .filter((e) => e['triggerReason'] === 'MeterValuePeriodic')
      .at(-1);
    expect((periodic?.['transactionInfo'] as Record<string, unknown>)['chargingState']).toBe(
      'SuspendedEVSE',
    );

    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile21(txId, 6));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chargingStates(h)).toEqual(['Charging']);
    expect(powerW(h)).toBeGreaterThan(0);
    // 6 A x 230 V x 3 phases.
    expect(powerW(h)).toBeLessThanOrEqual(4140);
  });

  it('pauses at a 0 A limit', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await charging(h);
    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile21(txId, 0));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(powerW(h)).toBe(0);
    expect(chargingStates(h)).toEqual(['SuspendedEVSE']);
  });

  it('keeps a manual EVSE suspension when the limit rises again', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await charging(h);
    await h.invoke('SetChargingProfile', txProfile21(txId, 5));
    await vi.advanceTimersByTimeAsync(10_000);
    await h.sim.suspendCharging(1, 'EVSE');
    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile21(txId, 16));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chargingStates(h)).toEqual([]);
    expect(powerW(h)).toBe(0);
  });

  it('stays paused by its limit after a fault, and charges once the limit rises', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await charging(h);
    await h.invoke('SetChargingProfile', txProfile21(txId, 5));
    await vi.advanceTimersByTimeAsync(10_000);
    h.sendCall.mockClear();
    await h.sim.injectFault(1, 'GroundFailure', 'suspend');
    await h.sim.clearFault(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chargingStates(h)).toEqual([]);
    expect(powerW(h)).toBe(0);

    await h.invoke('SetChargingProfile', txProfile21(txId, 16));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chargingStates(h)).toEqual(['Charging']);
    expect(powerW(h)).toBeGreaterThan(0);
  });

  it('takes a limit that rose during the fault only once the fault is cleared', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await charging(h);
    await h.invoke('SetChargingProfile', txProfile21(txId, 5));
    await vi.advanceTimersByTimeAsync(10_000);
    await h.sim.injectFault(1, 'GroundFailure', 'suspend');
    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile21(txId, 16));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chargingStates(h)).toEqual([]);
    await h.sim.clearFault(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chargingStates(h)).toEqual(['Charging']);
    expect(powerW(h)).toBeGreaterThan(0);
  });

  it('never pauses a DC EVSE on a low limit', async () => {
    const h = await liveHarness('ocpp2.1');
    (h.p['config'] as StationConfig).evses = [
      {
        evseId: 1,
        connectorId: 1,
        connectorType: 'dc_ccs2',
        maxPowerW: 150000,
        phases: 3,
        voltage: 400,
      },
    ];
    const txId = await charging(h);
    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile21(txId, 5));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(chargingStates(h)).toEqual([]);
  });
});

describe('AC EVSE below 6 A (1.6)', () => {
  it('reports SuspendedEVSE as connector status, then Charging at 6 A', async () => {
    const h = await liveHarness('ocpp1.6');
    await charging(h);
    h.sendCall.mockClear();

    await h.invoke('SetChargingProfile', txProfile16(5.9));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(powerW(h)).toBe(0);
    expect(statuses(h)).toEqual(['SuspendedEVSE']);

    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile16(6));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(statuses(h)).toEqual(['Charging']);
    expect(powerW(h)).toBeGreaterThan(0);
  });
});

function limitFor(h: Harness, evseId = 1): number | null {
  return (h.p['powerLimitFor'] as (id: number) => number | null).call(h.sim, evseId);
}

function periodicCurrents(h: Harness): Array<Record<string, unknown>> {
  const event = h
    .sent('TransactionEvent')
    .filter((e) => e['triggerReason'] === 'MeterValuePeriodic')
    .at(-1);
  const meterValue = (event?.['meterValue'] as Array<Record<string, unknown>> | undefined) ?? [];
  const sampled =
    (meterValue[0]?.['sampledValue'] as Array<Record<string, unknown>> | undefined) ?? [];
  return sampled.filter((sv) => sv['measurand'] === 'Current.Import');
}

async function chargingEv(h: Harness, evPhases?: 1 | 3): Promise<string> {
  await h.sim.plugIn(1, evPhases != null ? { evPhases } : {});
  const txId = await h.sim.startCharging(1, 'CARD-1');
  await vi.advanceTimersByTimeAsync(10_000);
  return txId;
}

describe('Single-phase EVs and numberPhases (2.1)', () => {
  it('draws on L1 only and reports one phase used', async () => {
    const h = await liveHarness('ocpp2.1');
    await chargingEv(h, 1);
    // 22 kW three-phase EVSE: one phase gives at most a third.
    expect(powerW(h)).toBeGreaterThan(0);
    expect(powerW(h)).toBeLessThanOrEqual(22000 / 3);
    const currents = periodicCurrents(h);
    expect(currents).toHaveLength(1);
    expect(currents[0]?.['phase']).toBe('L1');
    const updated = h.sent('TransactionEvent').filter((e) => e['eventType'] === 'Updated');
    expect(updated.at(-1)?.['numberOfPhasesUsed']).toBe(1);
  });

  it('reports three phases for a three-phase EV and no phase on Current.Import', async () => {
    const h = await liveHarness('ocpp2.1');
    await chargingEv(h);
    const started = h.sent('TransactionEvent').find((e) => e['eventType'] === 'Started');
    expect(started?.['numberOfPhasesUsed']).toBe(3);
    expect(periodicCurrents(h)[0]?.['phase']).toBeUndefined();
  });

  it('limits a single-phase EV to the amps of one phase', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingEv(h, 1);
    await h.invoke('SetChargingProfile', txProfile21(txId, 16));
    // 16 A x 230 V on one phase.
    expect(limitFor(h)).toBe(3680);
  });

  it('pauses a single-phase EV only below 6 A on its phase', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingEv(h, 1);
    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile21(txId, 6));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chargingStates(h)).toEqual([]);
    expect(powerW(h)).toBeGreaterThan(0);
  });

  it('follows the schedule numberPhases of a three-phase EV', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingEv(h);
    const profile = txProfile21(txId, 10);
    const schedule = (
      (profile['chargingProfile'] as Record<string, unknown>)['chargingSchedule'] as Array<
        Record<string, unknown>
      >
    )[0]!;
    schedule['chargingSchedulePeriod'] = [{ startPeriod: 0, limit: 10, numberPhases: 1 }];
    await h.invoke('SetChargingProfile', profile);
    expect(limitFor(h)).toBe(2300);
    await vi.advanceTimersByTimeAsync(10_000);
    const updated = h.sent('TransactionEvent').filter((e) => e['eventType'] === 'Updated');
    expect(updated.at(-1)?.['numberOfPhasesUsed']).toBe(1);
  });
});

function withPhaseChoice(
  profile: Record<string, unknown>,
  numberPhases: number,
  phaseToUse: number,
): Record<string, unknown> {
  const schedule = (
    (profile['chargingProfile'] as Record<string, unknown>)['chargingSchedule'] as Array<
      Record<string, unknown>
    >
  )[0]!;
  schedule['chargingSchedulePeriod'] = [{ startPeriod: 0, limit: 16, numberPhases, phaseToUse }];
  return profile;
}

describe('Phase selection (2.1, K01.FR.19, K01.FR.20, K01.FR.46)', () => {
  it('reports ACPhaseSwitchingSupported, SupplyPhases and PhaseRotation per EVSE', async () => {
    const h = await liveHarness('ocpp2.1');
    const value = (key: string): string | undefined =>
      (h.p['getConfigValue'] as (k: string) => string | undefined).call(h.sim, key);
    expect(value('SmartChargingCtrlr[1].ACPhaseSwitchingSupported')).toBe('true');
    expect(value('EVSE[1].SupplyPhases')).toBe('3');
    expect(value('EVSE[1].PhaseRotation')).toBe('RST');
  });

  it('moves a single-phase car to the phase the TxProfile names', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingEv(h, 1);
    const reply = await h.invoke(
      'SetChargingProfile',
      withPhaseChoice(txProfile21(txId, 16), 1, 2),
    );
    expect(reply['status']).toBe('Accepted');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(periodicCurrents(h)[0]?.['phase']).toBe('L2');
    // 16 A on the one phase it uses.
    expect(limitFor(h)).toBe(3680);
  });

  it('keeps a three-phase car on three phases when a period names no single phase', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingEv(h);
    await h.invoke('SetChargingProfile', txProfile21(txId, 16));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(periodicCurrents(h)[0]?.['phase']).toBeUndefined();
  });

  it('refuses phaseToUse with numberPhases other than 1', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingEv(h, 1);
    const reply = await h.invoke(
      'SetChargingProfile',
      withPhaseChoice(txProfile21(txId, 16), 3, 2),
    );
    expect(reply).toMatchObject({
      status: 'Rejected',
      statusInfo: { reasonCode: 'InvalidSchedule' },
    });
  });

  it('refuses phaseToUse on an EVSE without phase switching', async () => {
    const h = await liveHarness('ocpp2.1', undefined, {
      configOverrides: { 'SmartChargingCtrlr[1].ACPhaseSwitchingSupported': 'false' },
    });
    const txId = await chargingEv(h, 1);
    const reply = await h.invoke(
      'SetChargingProfile',
      withPhaseChoice(txProfile21(txId, 16), 1, 2),
    );
    expect(reply).toMatchObject({
      status: 'Rejected',
      statusInfo: { reasonCode: 'InvalidSchedule' },
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(periodicCurrents(h)[0]?.['phase']).toBe('L1');
  });
});

describe('Single-phase charger (2.1)', () => {
  const singlePhase = {
    evses: [
      {
        evseId: 1,
        connectorId: 1,
        connectorType: 'ac_type2' as const,
        maxPowerW: 7400,
        phases: 1,
        voltage: 230,
      },
    ],
  };

  it('draws a three-phase car on its one phase and reports no phase switching', async () => {
    const h = await liveHarness('ocpp2.1', undefined, singlePhase);
    const value = (key: string): string | undefined =>
      (h.p['getConfigValue'] as (k: string) => string | undefined).call(h.sim, key);
    expect(value('EVSE[1].SupplyPhases')).toBe('1');
    expect(value('SmartChargingCtrlr[1].ACPhaseSwitchingSupported')).toBe('false');
    await chargingEv(h);
    expect(periodicCurrents(h)[0]?.['phase']).toBe('L1');
    const updated = h.sent('TransactionEvent').filter((e) => e['eventType'] === 'Updated');
    expect(updated.at(-1)?.['numberOfPhasesUsed']).toBe(1);
  });
});

describe('Single-phase EVs (1.6)', () => {
  it('reports Current.Import on L1 only', async () => {
    const h = await liveHarness('ocpp1.6', (action) =>
      action === 'ChangeConfiguration' ? { status: 'Accepted' } : undefined,
    );
    await h.invoke('ChangeConfiguration', {
      key: 'MeterValuesSampledData',
      value: 'Energy.Active.Import.Register,Current.Import',
    });
    await chargingEv(h, 1);
    const mv = h.sent('MeterValues').at(-1);
    const sampled = (
      (mv?.['meterValue'] as Array<Record<string, unknown>>)[0]?.['sampledValue'] as Array<
        Record<string, unknown>
      >
    ).filter((sv) => sv['measurand'] === 'Current.Import');
    expect(sampled).toHaveLength(1);
    expect(sampled[0]?.['phase']).toBe('L1');
  });
});

async function chargingCar(h: Harness, ev: Record<string, unknown>): Promise<string> {
  await h.sim.plugIn(1, ev);
  const txId = await h.sim.startCharging(1, 'CARD-1');
  await vi.advanceTimersByTimeAsync(10_000);
  return txId;
}

const DC_EVSE: Partial<StationConfig> = {
  evses: [
    {
      evseId: 1,
      connectorId: 1,
      connectorType: 'dc_ccs2',
      maxPowerW: 150000,
      phases: 3,
      voltage: 400,
    },
  ],
};

describe('Car charge limit', () => {
  it('a 16 A car under a 32 A limit draws at most 16 A (2.1)', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingCar(h, { maxAcCurrentA: 16 });
    await h.invoke('SetChargingProfile', txProfile21(txId, 32));
    await vi.advanceTimersByTimeAsync(20_000);
    // 16 A x 230 V on three phases; the station still allows 32 A.
    expect(powerW(h)).toBeGreaterThan(0);
    expect(powerW(h)).toBeLessThanOrEqual(16 * 230 * 3);
    expect(limitFor(h)).toBe(32 * 230 * 3);
  });

  it('a 16 A car under a 32 A limit draws at most 16 A (1.6)', async () => {
    const h = await liveHarness('ocpp1.6', (action) =>
      action === 'SetChargingProfile' ? { status: 'Accepted' } : undefined,
    );
    await chargingCar(h, { maxAcCurrentA: 16 });
    await h.invoke('SetChargingProfile', txProfile16(32));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(powerW(h)).toBeGreaterThan(0);
    expect(powerW(h)).toBeLessThanOrEqual(16 * 230 * 3);
  });

  it('a lower station limit still wins over the car limit', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await chargingCar(h, { maxAcCurrentA: 32 });
    await h.invoke('SetChargingProfile', txProfile21(txId, 10));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(powerW(h)).toBeLessThanOrEqual(10 * 230 * 3);
  });

  it('a 50 kW DC car under a 150 kW EVSE draws at most 50 kW', async () => {
    const h = await liveHarness('ocpp2.1', undefined, DC_EVSE);
    await chargingCar(h, { maxDcPowerKw: 50, socPercent: 20 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(powerW(h)).toBeGreaterThan(40_000);
    expect(powerW(h)).toBeLessThanOrEqual(50_000);
  });

  it('a DC car tapers below its own limit above 80 % state of charge', async () => {
    const h = await liveHarness('ocpp2.1', undefined, DC_EVSE);
    await chargingCar(h, { maxDcPowerKw: 50, socPercent: 95, batteryKwh: 2000 });
    await vi.advanceTimersByTimeAsync(20_000);
    // At 95 % the curve gives at most 0.4375 x 1.05 of the car's 50 kW.
    expect(powerW(h)).toBeGreaterThan(0);
    expect(powerW(h)).toBeLessThan(50_000 * 0.4375 * 1.05);
  });

  it('a limit out of range sets no car limit', async () => {
    const h = await liveHarness('ocpp2.1');
    await chargingCar(h, { maxAcCurrentA: 5 });
    // 22 kW EVSE, no car limit: above what 5 A would allow.
    expect(powerW(h)).toBeGreaterThan(5 * 230 * 3);
  });
});

// A charger changes its pilot signal within seconds of accepting a profile: the
// limit applies at once, not at the next meter reading (60 s apart here, as on the LAN).
describe('A limit change applies at once', () => {
  const TICK_MS = 60_000;
  // 11.5 A x 230 V x 3 phases.
  const W_11_5_A = 7935;

  type Protocol = 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1';

  function slowMeter(h: Harness, protocol: Protocol): void {
    const key =
      protocol === 'ocpp1.6' ? 'MeterValueSampleInterval' : 'SampledDataCtrlr.TxUpdatedInterval';
    (priv(h, 'configVariables') as Map<string, { value: string; readonly: boolean }>).set(key, {
      value: String(TICK_MS / 1000),
      readonly: false,
    });
  }

  function energyWh(h: Harness, evseId = 1): number {
    return (priv(h, 'meterGens') as Map<number, { energyWh: number }>).get(evseId)?.energyWh ?? 0;
  }

  function readings(h: Harness): number {
    return (
      h.sent('MeterValues').length +
      h.sent('TransactionEvent').filter((e) => e['triggerReason'] === 'MeterValuePeriodic').length
    );
  }

  async function startSlow(h: Harness, protocol: Protocol): Promise<string> {
    slowMeter(h, protocol);
    await h.sim.plugIn(1);
    const txId = await h.sim.startCharging(1, 'CARD-1');
    await vi.advanceTimersByTimeAsync(1_000);
    return txId;
  }

  /** Lets the accepted reply go out and the recheck run, long before the next meter tick. */
  async function afterReply(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
  }

  it.each(['ocpp2.0.1', 'ocpp2.1'] as const)(
    '%s: pauses at 0 A and charges at 11.5 A right after the reply, once each',
    async (protocol) => {
      const h = await liveHarness(protocol);
      const txId = await startSlow(h, protocol);
      h.sendCall.mockClear();

      expect(await h.invoke('SetChargingProfile', txProfile21(txId, 0))).toEqual({
        status: 'Accepted',
      });
      await afterReply();
      expect(chargingStates(h)).toEqual(['SuspendedEVSE']);
      expect(powerW(h)).toBe(0);

      const energyBefore = energyWh(h);
      await h.invoke('SetChargingProfile', txProfile21(txId, 11.5));
      await afterReply();
      expect(chargingStates(h)).toEqual(['SuspendedEVSE', 'Charging']);
      expect(powerW(h)).toBeGreaterThan(0.96 * W_11_5_A);
      expect(powerW(h)).toBeLessThanOrEqual(W_11_5_A);
      // No meter tick ran: no reading sent and the energy register unchanged.
      expect(readings(h)).toBe(0);
      expect(energyWh(h)).toBe(energyBefore);

      // The next periodic reading carries the new power and repeats no state.
      await vi.advanceTimersByTimeAsync(TICK_MS);
      expect(readings(h)).toBe(1);
      expect(chargingStates(h)).toEqual(['SuspendedEVSE', 'Charging']);
      expect(powerW(h)).toBeGreaterThan(0.96 * W_11_5_A);
      expect(h.violations).toEqual([]);
    },
  );

  it('1.6: reports SuspendedEVSE and Charging right after the reply, once each', async () => {
    const h = await liveHarness('ocpp1.6');
    await startSlow(h, 'ocpp1.6');
    h.sendCall.mockClear();

    await h.invoke('SetChargingProfile', txProfile16(0));
    await afterReply();
    expect(statuses(h)).toEqual(['SuspendedEVSE']);
    expect(powerW(h)).toBe(0);

    await h.invoke('SetChargingProfile', txProfile16(11.5));
    await afterReply();
    expect(statuses(h)).toEqual(['SuspendedEVSE', 'Charging']);
    expect(powerW(h)).toBeGreaterThan(0.96 * W_11_5_A);
    expect(powerW(h)).toBeLessThanOrEqual(W_11_5_A);
    expect(readings(h)).toBe(0);

    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(readings(h)).toBe(1);
    expect(statuses(h)).toEqual(['SuspendedEVSE', 'Charging']);
  });

  it('2.1: a cut to 3 A pauses at once, and the same profile again reports nothing', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await startSlow(h, 'ocpp2.1');
    expect(powerW(h)).toBeGreaterThan(0);
    h.sendCall.mockClear();

    await h.invoke('SetChargingProfile', txProfile21(txId, 3));
    await afterReply();
    expect(chargingStates(h)).toEqual(['SuspendedEVSE']);
    expect(powerW(h)).toBe(0);

    await h.invoke('SetChargingProfile', txProfile21(txId, 3));
    await afterReply();
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(chargingStates(h)).toEqual(['SuspendedEVSE']);
  });

  it('2.1: a ClearChargingProfile of the limiting profile resumes at once', async () => {
    const h = await liveHarness('ocpp2.1');
    const txId = await startSlow(h, 'ocpp2.1');
    await h.invoke('SetChargingProfile', txProfile21(txId, 3));
    await afterReply();
    h.sendCall.mockClear();

    expect(await h.invoke('ClearChargingProfile', { chargingProfileId: 3000 })).toEqual({
      status: 'Accepted',
    });
    await afterReply();
    expect(chargingStates(h)).toEqual(['Charging']);
    expect(powerW(h)).toBeGreaterThan(0);
    expect(readings(h)).toBe(0);
  });

  it('1.6: a ClearChargingProfile of the limiting profile resumes at once', async () => {
    const h = await liveHarness('ocpp1.6');
    await startSlow(h, 'ocpp1.6');
    await h.invoke('SetChargingProfile', txProfile16(3));
    await afterReply();
    h.sendCall.mockClear();

    expect(await h.invoke('ClearChargingProfile', { id: 30 })).toEqual({ status: 'Accepted' });
    await afterReply();
    expect(statuses(h)).toEqual(['Charging']);
    expect(powerW(h)).toBeGreaterThan(0);
  });

  it('2.1: never pauses a DC EVSE, and its power follows the cut at once', async () => {
    const h = await liveHarness('ocpp2.1');
    (h.p['config'] as StationConfig).evses = [
      {
        evseId: 1,
        connectorId: 1,
        connectorType: 'dc_ccs2',
        maxPowerW: 150000,
        phases: 3,
        voltage: 400,
      },
    ];
    const txId = await startSlow(h, 'ocpp2.1');
    const before = powerW(h);
    h.sendCall.mockClear();
    await h.invoke('SetChargingProfile', txProfile21(txId, 5));
    await afterReply();
    expect(chargingStates(h)).toEqual([]);
    expect(powerW(h)).toBeGreaterThan(0);
    expect(powerW(h)).toBeLessThan(before);
    expect(powerW(h)).toBeLessThanOrEqual(limitFor(h) ?? Infinity);
  });

  describe('abl_em4 box of two EVSEs (1.6)', () => {
    const BOX_W = 32 * 230 * 3;

    async function em4(): Promise<Harness> {
      // Each StartTransaction gets its own id, as from a real Central System.
      let nextTxId = 100;
      const respond = (action: string): unknown =>
        action === 'StartTransaction'
          ? { transactionId: nextTxId++, idTagInfo: { status: 'Accepted' } }
          : defaultResponse(action);
      const h = await liveHarness('ocpp1.6', respond, {
        deviceProfile: 'abl_em4',
        evses: [1, 2, 3, 4].map((n) => ({
          evseId: n,
          connectorId: n,
          connectorType: 'ac_type2' as const,
          maxPowerW: 22000,
          phases: 3,
          voltage: 230,
        })),
      });
      slowMeter(h, 'ocpp1.6');
      return h;
    }

    async function charge(h: Harness, evseId: number): Promise<void> {
      await h.sim.plugIn(evseId);
      await h.sim.startCharging(evseId, `CARD-${String(evseId)}`);
      await vi.advanceTimersByTimeAsync(1_000);
    }

    function connectorStatuses(h: Harness, connectorId: number): unknown[] {
      return h
        .sent('StatusNotification')
        .filter((s) => s['connectorId'] === connectorId)
        .map((s) => s['status']);
    }

    function defaultProfile(limitA: number): Record<string, unknown> {
      return {
        connectorId: 0,
        csChargingProfiles: {
          chargingProfileId: 50,
          stackLevel: 0,
          chargingProfilePurpose: 'TxDefaultProfile',
          chargingProfileKind: 'Relative',
          chargingSchedule: {
            chargingRateUnit: 'A',
            chargingSchedulePeriod: [{ startPeriod: 0, limit: limitA }],
          },
        },
      };
    }

    it('halves the first EVSE at once when the second of its box starts, and leaves the other box', async () => {
      const h = await em4();
      await charge(h, 1);
      await charge(h, 3);
      const otherBox = powerW(h, 3);
      expect(powerW(h, 1)).toBeGreaterThan(BOX_W / 2);

      await h.sim.plugIn(2);
      await h.sim.startCharging(2, 'CARD-2');
      await afterReply();
      expect(powerW(h, 1)).toBeLessThanOrEqual(BOX_W / 2);
      expect(powerW(h, 1)).toBeGreaterThan(0.96 * (BOX_W / 2));
      expect(powerW(h, 3)).toBe(otherBox);

      // The second one stops: the first gets the whole box again at once.
      await h.sim.stopCharging(2);
      await afterReply();
      expect(powerW(h, 1)).toBeGreaterThan(BOX_W / 2);
    });

    it('pauses and resumes both EVSEs of the box at once on a connector 0 TxDefaultProfile', async () => {
      const h = await em4();
      await charge(h, 1);
      await charge(h, 2);
      h.sendCall.mockClear();

      expect(await h.invoke('SetChargingProfile', defaultProfile(5))).toEqual({
        status: 'Accepted',
      });
      await afterReply();
      expect(connectorStatuses(h, 1)).toEqual(['SuspendedEVSE']);
      expect(connectorStatuses(h, 2)).toEqual(['SuspendedEVSE']);
      expect(powerW(h, 1)).toBe(0);
      expect(powerW(h, 2)).toBe(0);

      await h.invoke('SetChargingProfile', defaultProfile(11.5));
      await afterReply();
      expect(connectorStatuses(h, 1)).toEqual(['SuspendedEVSE', 'Charging']);
      expect(connectorStatuses(h, 2)).toEqual(['SuspendedEVSE', 'Charging']);
      expect(powerW(h, 1)).toBeGreaterThan(0.96 * W_11_5_A);
      expect(powerW(h, 2)).toBeLessThanOrEqual(W_11_5_A);

      await vi.advanceTimersByTimeAsync(TICK_MS);
      expect(connectorStatuses(h, 1)).toEqual(['SuspendedEVSE', 'Charging']);
      expect(connectorStatuses(h, 2)).toEqual(['SuspendedEVSE', 'Charging']);
    });
  });
});

// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Device profiles change how a station answers limits; a station without one follows
// the OCPP specification of its version. The eM4 profile answers like the master and
// extender system a tester reported (GitHub discussion 64).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { StationConfig } from '../station-simulator.js';
import { logger } from '../lib/logger.js';
import { call, liveHarness, silenceConsole, type Harness } from './sim-harness.js';

const T0 = Date.parse('2026-11-26T08:00:00.000Z');
const VOLTAGE = 230;

beforeEach(() => {
  silenceConsole();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

/** Two boxes of two 22 kW three-phase Type 2 EVSEs; 1.6 numbers each EVSE as its connector. */
function fourEvses(): StationConfig['evses'] {
  return [1, 2, 3, 4].map((n) => ({
    evseId: n,
    connectorId: n,
    connectorType: 'ac_type2' as const,
    maxPowerW: 22000,
    phases: 3,
    voltage: VOLTAGE,
  }));
}

function em4(): Promise<Harness> {
  return liveHarness('ocpp1.6', undefined, { deviceProfile: 'abl_em4', evses: fourEvses() });
}

function standard16(): Promise<Harness> {
  return liveHarness('ocpp1.6', undefined, { evses: fourEvses() });
}

function profile16(
  connectorId: number,
  purpose: string,
  opts: {
    id?: number;
    stackLevel?: number;
    limit?: number;
    unit?: string;
    txId?: number;
    kind?: 'Absolute' | 'Relative';
  } = {},
): Record<string, unknown> {
  return {
    connectorId,
    csChargingProfiles: {
      chargingProfileId: opts.id ?? 100,
      stackLevel: opts.stackLevel ?? 0,
      chargingProfilePurpose: purpose,
      chargingProfileKind: opts.kind ?? 'Relative',
      ...(opts.txId != null ? { transactionId: opts.txId } : {}),
      chargingSchedule: {
        ...(opts.kind === 'Absolute' ? { startSchedule: new Date(T0).toISOString() } : {}),
        chargingRateUnit: opts.unit ?? 'A',
        chargingSchedulePeriod: [{ startPeriod: 0, limit: opts.limit ?? 16 }],
      },
    },
  };
}

function profile2x(
  evseId: number,
  purpose: string,
  opts: { id?: number; stackLevel?: number; limit?: number; txId?: string } = {},
): Record<string, unknown> {
  return {
    evseId,
    chargingProfile: {
      id: opts.id ?? 100,
      stackLevel: opts.stackLevel ?? 0,
      chargingProfilePurpose: purpose,
      chargingProfileKind: 'Absolute',
      ...(opts.txId != null ? { transactionId: opts.txId } : {}),
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: 'A',
          startSchedule: new Date(T0).toISOString(),
          chargingSchedulePeriod: [{ startPeriod: 0, limit: opts.limit ?? 16 }],
        },
      ],
    },
  };
}

function limitW(h: Harness, evseId: number): number | null {
  return (call(h, 'evseLimit', evseId) as { limitW: number | null }).limitW;
}

function cachedIds(h: Harness): number[] {
  return [...(h.p['chargingProfilesCache'] as Map<number, unknown>).keys()];
}

async function charge(h: Harness, evseId: number): Promise<string> {
  await h.sim.plugIn(evseId);
  const txId = await h.sim.startCharging(evseId, `CARD-${String(evseId)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  return txId;
}

const SMART_CHARGING_KEYS = [
  'SupportedFeatureProfiles',
  'ChargingScheduleAllowedChargingRateUnit',
  'ChargeProfileMaxStackLevel',
  'ChargingScheduleMaxPeriods',
  'MaxChargingProfilesInstalled',
];

describe('eM4 device profile: SetChargingProfile', () => {
  it('rejects a ChargePointMaxProfile and stores nothing', async () => {
    const h = await em4();
    const reply = await h.invoke('SetChargingProfile', profile16(0, 'ChargePointMaxProfile'));
    expect(reply).toEqual({ status: 'Rejected' });
    expect(cachedIds(h)).toEqual([]);
  });

  it('accepts a TxDefaultProfile at stack level 0 on connector 0 and per connector', async () => {
    const h = await em4();
    expect(
      await h.invoke('SetChargingProfile', profile16(0, 'TxDefaultProfile', { id: 1 })),
    ).toEqual({ status: 'Accepted' });
    expect(
      await h.invoke('SetChargingProfile', profile16(2, 'TxDefaultProfile', { id: 2 })),
    ).toEqual({ status: 'Accepted' });
    expect(cachedIds(h).sort()).toEqual([1, 2]);
  });

  it('rejects an Absolute TxDefaultProfile and accepts a Relative one at stack level 0 (tester reply 2026-11-26)', async () => {
    const h = await em4();
    expect(
      await h.invoke(
        'SetChargingProfile',
        profile16(1, 'TxDefaultProfile', { id: 3, kind: 'Absolute' }),
      ),
    ).toEqual({ status: 'Rejected' });
    expect(cachedIds(h)).toEqual([]);
    expect(
      await h.invoke(
        'SetChargingProfile',
        profile16(1, 'TxDefaultProfile', { id: 4, kind: 'Relative' }),
      ),
    ).toEqual({ status: 'Accepted' });
    expect(cachedIds(h)).toEqual([4]);
    // A station without the device profile follows the specification and takes it.
    const standard = await standard16();
    expect(
      await standard.invoke(
        'SetChargingProfile',
        profile16(1, 'TxDefaultProfile', { id: 3, kind: 'Absolute' }),
      ),
    ).toEqual({ status: 'Accepted' });
  });

  it('rejects a TxDefaultProfile above stack level 0', async () => {
    const h = await em4();
    const reply = await h.invoke(
      'SetChargingProfile',
      profile16(1, 'TxDefaultProfile', { stackLevel: 1 }),
    );
    expect(reply).toEqual({ status: 'Rejected' });
    expect(cachedIds(h)).toEqual([]);
  });

  it('leaves a standard 1.6 station accepting both', async () => {
    const h = await standard16();
    expect(await h.invoke('SetChargingProfile', profile16(0, 'ChargePointMaxProfile'))).toEqual({
      status: 'Accepted',
    });
    expect(
      await h.invoke(
        'SetChargingProfile',
        profile16(1, 'TxDefaultProfile', { id: 5, stackLevel: 3 }),
      ),
    ).toEqual({ status: 'Accepted' });
  });
});

describe('eM4 device profile: GetConfiguration', () => {
  it('leaves the smart charging keys out of the full list', async () => {
    const h = await em4();
    const reply = await h.invoke('GetConfiguration', {});
    const keys = (reply['configurationKey'] as Array<{ key: string }>).map((k) => k.key);
    for (const key of SMART_CHARGING_KEYS) expect(keys).not.toContain(key);
    expect(keys).toContain('HeartbeatInterval');
  });

  it('answers them as unknown keys when asked by name', async () => {
    const h = await em4();
    const reply = await h.invoke('GetConfiguration', {
      key: [...SMART_CHARGING_KEYS, 'HeartbeatInterval'],
    });
    expect(reply['unknownKey']).toEqual(SMART_CHARGING_KEYS);
    expect((reply['configurationKey'] as Array<{ key: string }>).map((k) => k.key)).toEqual([
      'HeartbeatInterval',
    ]);
  });

  it('leaves a standard 1.6 station reporting them', async () => {
    const h = await standard16();
    const reply = await h.invoke('GetConfiguration', {});
    const keys = (reply['configurationKey'] as Array<{ key: string }>).map((k) => k.key);
    for (const key of SMART_CHARGING_KEYS) expect(keys).toContain(key);
  });
});

describe('eM4 device profile: GetCompositeSchedule', () => {
  function periods(reply: Record<string, unknown>): Array<Record<string, unknown>> {
    return (reply['chargingSchedule'] as { chargingSchedulePeriod: Array<Record<string, unknown>> })
      .chargingSchedulePeriod;
  }

  it('rejects connector 0', async () => {
    const h = await em4();
    expect(
      await h.invoke('GetCompositeSchedule', {
        connectorId: 0,
        duration: 3600,
        chargingRateUnit: 'A',
      }),
    ).toEqual({ status: 'Rejected' });
  });

  it('answers -1 before any profile and the TxDefaultProfile limit after one, in A and W', async () => {
    const h = await em4();
    const before = await h.invoke('GetCompositeSchedule', {
      connectorId: 1,
      duration: 3600,
      chargingRateUnit: 'A',
    });
    expect(before['status']).toBe('Accepted');
    expect(before['connectorId']).toBe(1);
    expect(periods(before)).toEqual([{ startPeriod: 0, limit: -1 }]);

    await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { limit: 16 }));
    const amps = await h.invoke('GetCompositeSchedule', {
      connectorId: 1,
      duration: 3600,
      chargingRateUnit: 'A',
    });
    expect(periods(amps)).toEqual([{ startPeriod: 0, limit: 16, numberPhases: 3 }]);
    const watts = await h.invoke('GetCompositeSchedule', {
      connectorId: 1,
      duration: 3600,
      chargingRateUnit: 'W',
    });
    expect(periods(watts)).toEqual([{ startPeriod: 0, limit: 16 * VOLTAGE * 3, numberPhases: 3 }]);
    // Connector 2 has no profile of its own and none on connector 0.
    const other = await h.invoke('GetCompositeSchedule', {
      connectorId: 2,
      duration: 3600,
      chargingRateUnit: 'A',
    });
    expect(periods(other)).toEqual([{ startPeriod: 0, limit: -1 }]);
  });

  it('gives a standard 1.6 station the composite of its stored profiles (7.13)', async () => {
    const h = await standard16();
    const idle = await h.invoke('GetCompositeSchedule', {
      connectorId: 1,
      duration: 3600,
      chargingRateUnit: 'A',
    });
    expect(idle['status']).toBe('Accepted');
    // No profile: the connector hardware limit, 22 kW at 230 V on three phases.
    expect(periods(idle)).toEqual([{ startPeriod: 0, limit: 32, numberPhases: 3 }]);
    expect(
      await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { id: 7, limit: 16 })),
    ).toEqual({ status: 'Accepted' });
    const limited = await h.invoke('GetCompositeSchedule', {
      connectorId: 1,
      duration: 3600,
      chargingRateUnit: 'A',
    });
    expect(periods(limited)).toEqual([{ startPeriod: 0, limit: 16, numberPhases: 3 }]);
    // An update with the same id replaces the limit (3.13.2).
    await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { id: 7, limit: 10 }));
    const updated = await h.invoke('GetCompositeSchedule', {
      connectorId: 1,
      duration: 3600,
      chargingRateUnit: 'A',
    });
    expect(periods(updated)).toEqual([{ startPeriod: 0, limit: 10, numberPhases: 3 }]);
    // The station limit on connector 0 caps the station composite.
    await h.invoke(
      'SetChargingProfile',
      profile16(0, 'ChargePointMaxProfile', { id: 8, stackLevel: 1, limit: 40, kind: 'Absolute' }),
    );
    const station = await h.invoke('GetCompositeSchedule', {
      connectorId: 0,
      duration: 3600,
      chargingRateUnit: 'A',
    });
    expect(periods(station)).toEqual([{ startPeriod: 0, limit: 40, numberPhases: 3 }]);
  });
});

describe('eM4 device profile: box fuse', () => {
  const boxW = 32 * VOLTAGE * 3;

  it('gives one charging EVSE of a box the whole 32 A, two charging EVSEs half each', async () => {
    const h = await em4();
    await charge(h, 1);
    expect(limitW(h, 1)).toBe(boxW);
    await charge(h, 2);
    expect(limitW(h, 1)).toBe(boxW / 2);
    expect(limitW(h, 2)).toBe(boxW / 2);
  });

  it('keeps the boxes apart', async () => {
    const h = await em4();
    await charge(h, 1);
    await charge(h, 3);
    expect(limitW(h, 1)).toBe(boxW);
    expect(limitW(h, 3)).toBe(boxW);
  });

  it('takes the lower of the box share and the connector default', async () => {
    const h = await em4();
    await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { limit: 10 }));
    await charge(h, 1);
    await charge(h, 2);
    expect(limitW(h, 1)).toBe(10 * VOLTAGE * 3);
    expect(limitW(h, 2)).toBe(boxW / 2);
  });

  it('never draws past the box share under a profile follow error', async () => {
    const h = await liveHarness('ocpp1.6', undefined, {
      deviceProfile: 'abl_em4',
      evses: fourEvses(),
      profileFollowError: 0.1,
    });
    await charge(h, 1);
    expect(call(h, 'powerLimitFor', 1)).toBe(boxW);
    // Below the fuse the follow error still applies to the profile limit.
    await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { limit: 10 }));
    expect(call(h, 'powerLimitFor', 1)).toBeCloseTo(10 * VOLTAGE * 3 * 1.1, 6);
  });

  it('leaves a standard station without a box limit', async () => {
    const h = await standard16();
    await charge(h, 1);
    await charge(h, 2);
    expect(limitW(h, 1)).toBeNull();
  });
});

describe('eM4 device profile on another OCPP version', () => {
  it('is ignored with one warning: the station follows the specification', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const h = await liveHarness('ocpp2.1', undefined, { deviceProfile: 'abl_em4' });
    expect(
      await h.invoke('SetChargingProfile', profile2x(0, 'ChargingStationMaxProfile', { id: 7 })),
    ).toEqual({ status: 'Accepted' });
    await charge(h, 1);
    expect(limitW(h, 1)).toBe(16 * VOLTAGE * 3);
    const warnings = warn.mock.calls.filter((c) => String(c[1]).includes('device profile'));
    expect(warnings).toHaveLength(1);
  });
});

describe('a running transaction follows an updated TxDefaultProfile', () => {
  it('on OCPP 1.6 (errata 3.8), and a TxProfile wins over it', async () => {
    const h = await standard16();
    await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { id: 9, limit: 16 }));
    const txId = await charge(h, 1);
    expect(limitW(h, 1)).toBe(16 * VOLTAGE * 3);
    await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { id: 9, limit: 10 }));
    expect(limitW(h, 1)).toBe(10 * VOLTAGE * 3);
    await h.invoke(
      'SetChargingProfile',
      profile16(1, 'TxProfile', { id: 20, stackLevel: 0, limit: 8, txId: Number(txId) }),
    );
    expect(limitW(h, 1)).toBe(8 * VOLTAGE * 3);
  });

  it('on OCPP 2.1 (K01.FR.32), and a TxProfile wins over it', async () => {
    const h = await liveHarness('ocpp2.1');
    await h.invoke('SetChargingProfile', profile2x(1, 'TxDefaultProfile', { id: 9, limit: 16 }));
    const txId = await charge(h, 1);
    expect(limitW(h, 1)).toBe(16 * VOLTAGE * 3);
    await h.invoke('SetChargingProfile', profile2x(1, 'TxDefaultProfile', { id: 9, limit: 10 }));
    expect(limitW(h, 1)).toBe(10 * VOLTAGE * 3);
    await h.invoke('SetChargingProfile', profile2x(1, 'TxProfile', { id: 20, limit: 8, txId }));
    expect(limitW(h, 1)).toBe(8 * VOLTAGE * 3);
  });
});

describe('TxDefaultProfile on EVSE 0 and on an EVSE at one stack level (K01.FR.52, K01.FR.53)', () => {
  const duplicate = { status: 'Rejected', statusInfo: { reasonCode: 'DuplicateProfile' } };

  for (const protocol of ['ocpp2.1', 'ocpp2.0.1'] as const) {
    it(`${protocol}: refuses a per-EVSE one while EVSE 0 holds one, and the reverse`, async () => {
      const h = await liveHarness(protocol);
      expect(
        await h.invoke('SetChargingProfile', profile2x(0, 'TxDefaultProfile', { id: 10 })),
      ).toEqual({ status: 'Accepted' });
      expect(
        await h.invoke('SetChargingProfile', profile2x(1, 'TxDefaultProfile', { id: 11 })),
      ).toEqual(duplicate);
      // Another stack level, and the same profile id again, are no conflict.
      expect(
        await h.invoke(
          'SetChargingProfile',
          profile2x(1, 'TxDefaultProfile', { id: 12, stackLevel: 1 }),
        ),
      ).toEqual({ status: 'Accepted' });
      expect(
        await h.invoke(
          'SetChargingProfile',
          profile2x(0, 'TxDefaultProfile', { id: 10, limit: 20 }),
        ),
      ).toEqual({ status: 'Accepted' });
      expect(
        await h.invoke(
          'SetChargingProfile',
          profile2x(0, 'TxDefaultProfile', { id: 13, stackLevel: 1 }),
        ),
      ).toEqual(duplicate);
      expect(cachedIds(h).sort()).toEqual([10, 12]);
    });
  }

  it('ocpp2.1: an EVSE 0 default invalidated after an offline period blocks no per-EVSE one', async () => {
    const h = await liveHarness('ocpp2.1');
    await h.invoke('SetChargingProfile', profile2x(0, 'TxDefaultProfile', { id: 10 }));
    const cache = h.p['chargingProfilesCache'] as Map<number, Record<string, unknown>>;
    cache.set(10, { ...cache.get(10), _invalidated: true });
    expect(
      await h.invoke('SetChargingProfile', profile2x(1, 'TxDefaultProfile', { id: 11 })),
    ).toEqual({ status: 'Accepted' });
  });

  it('ocpp1.6: has no such rule', async () => {
    const h = await standard16();
    expect(
      await h.invoke('SetChargingProfile', profile16(0, 'TxDefaultProfile', { id: 10 })),
    ).toEqual({ status: 'Accepted' });
    expect(
      await h.invoke('SetChargingProfile', profile16(1, 'TxDefaultProfile', { id: 11 })),
    ).toEqual({ status: 'Accepted' });
  });
});

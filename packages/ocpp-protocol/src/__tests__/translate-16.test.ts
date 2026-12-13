// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  mapClearChargingProfile16,
  mapGetCompositeSchedule16,
  mapGetCompositeScheduleResponse16,
  mapSetChargingProfile16,
} from '../translate-16.js';
import { ActionRegistry as ActionRegistry16 } from '../generated/v1_6/registry.js';

function profile21(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    evseId: 2,
    chargingProfile: {
      id: 900,
      stackLevel: 9,
      chargingProfilePurpose: 'ChargingStationMaxProfile',
      chargingProfileKind: 'Absolute',
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: 'A',
          startSchedule: '2026-12-12T00:00:00.000Z',
          chargingSchedulePeriod: [{ startPeriod: 0, limit: 16.04, numberPhases: 3 }],
          minChargingRate: 5.96,
        },
      ],
      ...overrides,
    },
  };
}

describe('mapSetChargingProfile16', () => {
  it('maps a 2.1 station limit to a valid 1.6 ChargePointMaxProfile', () => {
    const out = mapSetChargingProfile16(profile21());
    expect(out).toEqual({
      connectorId: 2,
      csChargingProfiles: {
        chargingProfileId: 900,
        stackLevel: 9,
        chargingProfilePurpose: 'ChargePointMaxProfile',
        chargingProfileKind: 'Absolute',
        chargingSchedule: {
          startSchedule: '2026-12-12T00:00:00.000Z',
          chargingRateUnit: 'A',
          chargingSchedulePeriod: [{ startPeriod: 0, limit: 16, numberPhases: 3 }],
          minChargingRate: 6,
        },
      },
    });
    expect(ActionRegistry16.SetChargingProfile.validateRequest(out)).toBe(true);
  });

  it('turns a numeric string transactionId into a number and refuses any other', () => {
    const ok = mapSetChargingProfile16(
      profile21({ chargingProfilePurpose: 'TxProfile', transactionId: '42' }),
    );
    expect((ok.csChargingProfiles as Record<string, unknown>).transactionId).toBe(42);
    expect(() =>
      mapSetChargingProfile16(
        profile21({ chargingProfilePurpose: 'TxProfile', transactionId: 'a1' }),
      ),
    ).toThrow(/Invalid transactionId/);
  });

  it('refuses what 1.6 cannot hold', () => {
    expect(() => mapSetChargingProfile16({ evseId: 0 })).toThrow(/no chargingProfile/);
    expect(() => mapSetChargingProfile16(profile21({ chargingProfileKind: 'Dynamic' }))).toThrow(
      /Dynamic/,
    );
    expect(() =>
      mapSetChargingProfile16(profile21({ chargingProfilePurpose: 'PriorityCharging' })),
    ).toThrow(/not supported on ocpp1.6/);
    const two = profile21();
    const cp = two.chargingProfile as Record<string, unknown>;
    cp.chargingSchedule = [
      ...(cp.chargingSchedule as unknown[]),
      ...(cp.chargingSchedule as unknown[]),
    ];
    expect(() => mapSetChargingProfile16(two)).toThrow(/exactly one charging schedule/);
  });

  it('defaults a missing evseId to connector 0', () => {
    const { evseId: _evseId, ...noEvse } = profile21();
    void _evseId;
    expect(mapSetChargingProfile16(noEvse).connectorId).toBe(0);
  });
});

describe('mapClearChargingProfile16', () => {
  it('flattens the 2.1 criteria and renames the id, EVSE and purpose', () => {
    const out = mapClearChargingProfile16({
      chargingProfileId: 7,
      chargingProfileCriteria: {
        evseId: 1,
        chargingProfilePurpose: 'TxDefaultProfile',
        stackLevel: 3,
        customData: { vendorId: 'x' },
      },
    });
    expect(out).toEqual({
      id: 7,
      connectorId: 1,
      chargingProfilePurpose: 'TxDefaultProfile',
      stackLevel: 3,
    });
    expect(ActionRegistry16.ClearChargingProfile.validateRequest(out)).toBe(true);
  });
});

describe('GetCompositeSchedule', () => {
  it('maps the request to connectorId and the 1.6 reply back to the 2.1 shape', () => {
    expect(mapGetCompositeSchedule16({ evseId: 3, duration: 60, customData: {} })).toEqual({
      connectorId: 3,
      duration: 60,
    });
    expect(
      mapGetCompositeScheduleResponse16(
        {
          status: 'Accepted',
          connectorId: 3,
          scheduleStart: '2026-12-12T00:00:00.000Z',
          chargingSchedule: {
            chargingRateUnit: 'W',
            chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
          },
        },
        { evseId: 3, duration: 60 },
      ),
    ).toEqual({
      status: 'Accepted',
      schedule: {
        evseId: 3,
        duration: 60,
        scheduleStart: '2026-12-12T00:00:00.000Z',
        chargingRateUnit: 'W',
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
      },
    });
    expect(mapGetCompositeScheduleResponse16({ status: 'Rejected' }, {})).toEqual({
      status: 'Rejected',
    });
  });
});

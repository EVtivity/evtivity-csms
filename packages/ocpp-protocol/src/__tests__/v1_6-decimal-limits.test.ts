// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The generated OCPP 1.6 validators accept every multiple of 0.1 the schemas
// allow (`multipleOf: 0.1`), floating point included: 6.1 / 0.1 is not an
// exact integer in binary, and a plain check refused a 6.1 A limit.

import { describe, expect, it } from 'vitest';
import { ActionRegistry as ActionRegistry16 } from '../generated/v1_6/registry.js';

function setChargingProfile(limit: number, minChargingRate?: number): Record<string, unknown> {
  return {
    connectorId: 1,
    csChargingProfiles: {
      chargingProfileId: 1,
      stackLevel: 1,
      chargingProfilePurpose: 'TxDefaultProfile',
      chargingProfileKind: 'Relative',
      chargingSchedule: {
        chargingRateUnit: 'A',
        chargingSchedulePeriod: [{ startPeriod: 0, limit }],
        ...(minChargingRate == null ? {} : { minChargingRate }),
      },
    },
  };
}

const VALID = [6.1, 16.1, 0.3, 7.7, 32.7, 2.3, 11.1, 6, 0, 838861.2, 999999.9, 22000.3];
const INVALID = [6.15, 6.05, 16.11, 6.100000001, 6.1000000001];

describe('OCPP 1.6 decimal limits', () => {
  it.each(VALID)('SetChargingProfile accepts %s as limit and minChargingRate', (value) => {
    expect(
      ActionRegistry16.SetChargingProfile.validateRequest(setChargingProfile(value, value)),
    ).toBe(true);
  });

  it.each(INVALID)('SetChargingProfile refuses limit %s, no multiple of 0.1', (value) => {
    expect(ActionRegistry16.SetChargingProfile.validateRequest(setChargingProfile(value))).toBe(
      false,
    );
  });

  it('RemoteStartTransaction accepts a 6.1 A profile limit', () => {
    const { csChargingProfiles } = setChargingProfile(6.1) as { csChargingProfiles: object };
    expect(
      ActionRegistry16.RemoteStartTransaction.validateRequest({
        idTag: 'TAG1',
        connectorId: 1,
        chargingProfile: { ...csChargingProfiles, chargingProfilePurpose: 'TxProfile' },
      }),
    ).toBe(true);
  });
});

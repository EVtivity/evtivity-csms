// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  limitMethodLabel,
  limitMethodScheduleHint,
  limitMethodStackLevel,
  stationMaxProfileName,
} from '../limit-method-label';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts == null ? key : `${key}:${JSON.stringify(opts)}`) as unknown as TFunction;

describe('limit method labels', () => {
  it('names the station profile by protocol', () => {
    expect(stationMaxProfileName(false)).toBe('ChargingStationMaxProfile');
    expect(stationMaxProfileName(true)).toBe('ChargePointMaxProfile');
  });

  it('labels the whole-station method by protocol and balancing mode', () => {
    expect(limitMethodLabel(t, 'station_max', { ocpp16: false, perEvse: false })).toBe(
      'ChargingStationMaxProfile',
    );
    expect(limitMethodLabel(t, null, { ocpp16: true, perEvse: false })).toBe(
      'ChargePointMaxProfile',
    );
    expect(limitMethodLabel(t, 'station_max', { ocpp16: true, perEvse: true })).toBe(
      'loadManagement.limitMethodPerEvse:{"profile":"ChargePointMaxProfile"}',
    );
    expect(limitMethodLabel(t, 'station_max', { ocpp16: false, perEvse: true })).toBe(
      'loadManagement.limitMethodPerEvse:{"profile":"ChargingStationMaxProfile"}',
    );
  });

  it('labels the EVSE default methods by stack level, whatever the protocol and balancing', () => {
    for (const ctx of [
      { ocpp16: false, perEvse: false },
      { ocpp16: true, perEvse: true },
    ]) {
      expect(limitMethodLabel(t, 'evse_defaults_l1', ctx)).toBe(
        'loadManagement.limitMethodTxDefault:{"level":1}',
      );
      expect(limitMethodLabel(t, 'evse_defaults_l0', ctx)).toBe(
        'loadManagement.limitMethodTxDefault:{"level":0}',
      );
    }
  });

  it('puts Absolute on level 1 and Relative on level 0 in the tooltip', () => {
    expect(limitMethodStackLevel('evse_defaults_l1')).toBe(1);
    expect(limitMethodStackLevel('evse_defaults_l0')).toBe(0);
    expect(limitMethodStackLevel('station_max')).toBeNull();
    expect(limitMethodScheduleHint(t, 'evse_defaults_l1', true)).toBe(
      'loadManagement.limitMethodAbsoluteHint',
    );
    expect(limitMethodScheduleHint(t, 'evse_defaults_l0', true)).toBe(
      'loadManagement.limitMethodRelativeHint',
    );
    expect(limitMethodScheduleHint(t, 'station_max', false)).toBe(
      'loadManagement.limitMethodStationHint',
    );
    expect(limitMethodScheduleHint(t, 'station_max', true)).toBe(
      'loadManagement.limitMethodStationPerEvseHint',
    );
  });
});

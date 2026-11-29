// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { departureRateW, evNeedsLimitW } from '../ev-charging-needs-limit.js';

const NOW = Date.parse('2026-11-26T10:00:00Z');

describe('evNeedsLimitW', () => {
  it('is the EV maximum without a departure', () => {
    const needs = {
      requestedEnergyTransfer: 'AC_three_phase',
      acChargingParameters: { evMaxCurrent: 16, evMaxVoltage: 230 },
    };
    expect(evNeedsLimitW(needs, NOW)).toBe(16 * 230 * 3);
  });

  it('is the rate that meets the departure when it is lower', () => {
    const needs = {
      requestedEnergyTransfer: 'DC',
      departureTime: '2026-11-26T14:00:00Z',
      dcChargingParameters: { evMaxPower: 50_000, energyAmount: 20_000 },
    };
    expect(evNeedsLimitW(needs, NOW)).toBe(5000);
  });

  it('is null when the needs give neither a maximum nor a departure rate', () => {
    expect(evNeedsLimitW({ requestedEnergyTransfer: 'DC' }, NOW)).toBeNull();
  });

  it('divides by at least a minute once the departure is near or past', () => {
    expect(departureRateW(1000, '2026-11-26T09:00:00Z', NOW)).toBe(60_000);
    expect(departureRateW(1000, null, NOW)).toBeNull();
    expect(departureRateW(null, '2026-11-26T14:00:00Z', NOW)).toBeNull();
  });
});

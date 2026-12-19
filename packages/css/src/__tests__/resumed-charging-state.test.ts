// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { resumedChargingState } from '../lib/resumed-charging-state.js';

describe('resumedChargingState', () => {
  it('keeps Charging when energy transfer may resume', () => {
    expect(resumedChargingState('Charging', true)).toBe('Charging');
  });

  it('turns Charging into SuspendedEVSE when energy transfer may not resume', () => {
    expect(resumedChargingState('Charging', false)).toBe('SuspendedEVSE');
  });

  it('keeps a suspension by the EV or the EVSE', () => {
    expect(resumedChargingState('SuspendedEV', true)).toBe('SuspendedEV');
    expect(resumedChargingState('SuspendedEV', false)).toBe('SuspendedEV');
    expect(resumedChargingState('SuspendedEVSE', true)).toBe('SuspendedEVSE');
  });

  it('treats an unknown state as Charging', () => {
    expect(resumedChargingState(null, true)).toBe('Charging');
    expect(resumedChargingState(undefined, false)).toBe('SuspendedEVSE');
  });
});

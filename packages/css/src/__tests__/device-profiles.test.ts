// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { SIMULATOR_DEVICE_PROFILE_IDS } from '@evtivity/lib/simulator-device-profiles';
import { DEVICE_PROFILES, boxOf, resolveDeviceProfile } from '../device-profiles.js';

describe('DEVICE_PROFILES', () => {
  it('holds exactly the ids the css_stations CHECK allows, each under its own id', () => {
    expect(Object.keys(DEVICE_PROFILES).sort()).toEqual([...SIMULATOR_DEVICE_PROFILE_IDS].sort());
    for (const [key, profile] of Object.entries(DEVICE_PROFILES)) expect(profile.id).toBe(key);
  });

  it('names a source for every profile', () => {
    for (const profile of Object.values(DEVICE_PROFILES)) {
      expect(profile.sources.length).toBeGreaterThan(0);
    }
  });
});

describe('resolveDeviceProfile', () => {
  it('follows the specification without a profile', () => {
    expect(resolveDeviceProfile(null, 'ocpp1.6')).toEqual({ profile: null, problem: null });
    expect(resolveDeviceProfile(undefined, 'ocpp2.1')).toEqual({ profile: null, problem: null });
  });

  it('resolves a profile for a protocol it lists', () => {
    expect(resolveDeviceProfile('abl_em4', 'ocpp1.6').profile?.id).toBe('abl_em4');
  });

  it('ignores a profile on another protocol and an unknown id', () => {
    expect(resolveDeviceProfile('abl_em4', 'ocpp2.1')).toEqual({
      profile: null,
      problem: 'protocol',
    });
    expect(resolveDeviceProfile('nope', 'ocpp1.6')).toEqual({ profile: null, problem: 'unknown' });
  });
});

describe('boxOf', () => {
  it('puts EVSEs 2n-1 and 2n in box n', () => {
    expect([1, 2, 3, 4, 15, 16].map((e) => boxOf(e, 2))).toEqual([1, 1, 2, 2, 8, 8]);
  });
});

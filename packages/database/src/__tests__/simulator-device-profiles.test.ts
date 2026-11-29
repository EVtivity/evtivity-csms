// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { SIMULATOR_DEVICE_PROFILE_IDS } from '@evtivity/lib/simulator-device-profiles';

const release = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '0492_release_0_1_53.sql'),
  'utf8',
);

describe('SIMULATOR_DEVICE_PROFILE_IDS', () => {
  it('is the id list of the css_stations device profile CHECK', () => {
    const check =
      /"css_stations_device_profile_check"\s+CHECK \("device_profile" IS NULL OR "device_profile" IN \(([^)]*)\)\)/.exec(
        release,
      );
    expect(check?.[1]).toBeDefined();
    const migrated = [...(check?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(migrated).toEqual([...SIMULATOR_DEVICE_PROFILE_IDS]);
  });

  it('fits the device_profile column', () => {
    for (const id of SIMULATOR_DEVICE_PROFILE_IDS) expect(id.length).toBeLessThanOrEqual(40);
  });
});

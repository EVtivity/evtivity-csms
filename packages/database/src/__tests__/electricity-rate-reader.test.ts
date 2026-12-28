// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';

const { rows } = vi.hoisted(() => ({ rows: { current: [] as unknown[] } }));

vi.mock('../config.js', () => ({
  db: { select: () => ({ from: () => ({ where: () => Promise.resolve(rows.current) }) }) },
}));

import { loadElectricityRatePeriodsForSite } from '../lib/electricity-rate.js';

const rate = (ratePerKwh: string): Record<string, unknown> => ({
  id: 1,
  siteId: 'sit_1',
  name: 'Flat',
  ratePerKwh,
  restrictions: null,
  priority: 0,
  isDefault: true,
});

// The API saves a rate and the OCPP server prices the next session with it: a copy
// kept in the process priced sessions of the next minute with the old rate.
describe('the electricity rates of a site', () => {
  it('are the ones stored now, also right after a change', async () => {
    rows.current = [rate('0.200000')];
    expect((await loadElectricityRatePeriodsForSite('sit_1'))[0]?.ratePerKwh).toBe('0.200000');
    rows.current = [rate('0.350000')];
    expect((await loadElectricityRatePeriodsForSite('sit_1'))[0]?.ratePerKwh).toBe('0.350000');
  });
});

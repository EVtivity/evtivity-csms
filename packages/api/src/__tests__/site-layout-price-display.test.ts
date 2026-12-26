// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ tariffs: vi.fn() }));

vi.mock('@evtivity/database', () => ({
  getCompanyCurrency: () => Promise.resolve('EUR'),
  getCompanyPriceDisplay: () => Promise.resolve('gross'),
  getCompanyTaxBasis: () => Promise.resolve('net'),
}));
vi.mock('../lib/site-layout-screen-message.js', () => ({
  layoutIdleTariffs: mocks.tariffs,
}));

import { resolveLayoutPriceDisplays } from '../lib/site-layout-price-display.js';

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };

function tariff(over: Record<string, string | null> = {}) {
  return {
    pricePerKwh: '0.50',
    pricePerMinute: '0.10',
    pricePerSession: null,
    idleFeePricePerMinute: null,
    taxRate: '0.19',
    ...over,
  };
}

beforeEach(() => {
  mocks.tariffs.mockReset();
});

describe('resolveLayoutPriceDisplays', () => {
  it('shows the walk-up tariff per kWh and per minute in the company currency and price display', async () => {
    mocks.tariffs.mockResolvedValue(new Map([['sta_1', { tariff: tariff(), byKind: null }]]));
    const out = await resolveLayoutPriceDisplays(['sta_1'], log);
    // Net prices shown gross: 0.50 and 0.10 with 19 percent tax.
    expect(out.get('sta_1')?.currency).toBe('EUR');
    expect(out.get('sta_1')?.pricePerKwh).toBeCloseTo(0.595, 9);
    expect(out.get('sta_1')?.pricePerMinute).toBeCloseTo(0.119, 9);
  });

  it('shows the DC tariff of a station whose AC and DC prices differ', async () => {
    const ac = tariff({ pricePerKwh: '0.40' });
    const dc = tariff({ pricePerKwh: '0.70', pricePerMinute: null });
    mocks.tariffs.mockResolvedValue(new Map([['sta_1', { tariff: ac, byKind: { ac, dc } }]]));
    const out = await resolveLayoutPriceDisplays(['sta_1'], log);
    expect(out.get('sta_1')?.pricePerKwh).toBeCloseTo(0.833, 9);
    // No time price: that row shows dashes.
    expect(out.get('sta_1')?.pricePerMinute).toBeNull();
  });

  it('leaves out a station without a tariff (its display shows dashes) and reads nothing for none', async () => {
    mocks.tariffs.mockResolvedValue(new Map([['sta_1', { tariff: null, byKind: null }]]));
    expect((await resolveLayoutPriceDisplays(['sta_1', 'sta_2'], log)).size).toBe(0);
    mocks.tariffs.mockClear();
    expect((await resolveLayoutPriceDisplays([], log)).size).toBe(0);
    expect(mocks.tariffs).not.toHaveBeenCalled();
  });
});

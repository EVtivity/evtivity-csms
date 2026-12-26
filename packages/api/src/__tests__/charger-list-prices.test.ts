// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which kind of connector a price of the charger list is for, and when a charger is free.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupTariff, StationPricing } from '@evtivity/database';

const chains = vi.hoisted(() => ({ current: new Map<string, unknown[]>() }));
vi.mock('@evtivity/database', async () => {
  const { pickFromChain } = await vi.importActual<
    typeof import('../../../database/src/lib/tariff-resolution.js')
  >('../../../database/src/lib/tariff-resolution.js');
  return {
    client: {},
    pickFromChain,
    loadStationPricingChains: () => Promise.resolve(chains.current),
    getPricingHolidays: () => Promise.resolve([]),
    getCompanyCurrency: () => Promise.resolve('EUR'),
    getCompanyTaxBasis: () => Promise.resolve('net'),
  };
});

import { withListPrices } from '../lib/charger-list-prices.js';

type Kind = 'ac' | 'dc' | 'mixed' | null;

function tariff(chargingType: 'ac' | 'dc' | 'both', pricePerKwh: string): GroupTariff {
  return {
    id: `trf_${chargingType}`,
    name: '',
    pricePerKwh,
    pricePerMinute: null,
    pricePerSession: null,
    idleFeePricePerMinute: null,
    reservationFeePerMinute: null,
    taxRate: null,
    maxCurrentA: null,
    loadPriority: null,
    restrictions: null,
    priority: 0,
    isDefault: chargingType === 'both',
    chargingType,
    siteIds: null,
  };
}

const TYPES = { ac: 'Type2', dc: 'CCS2' } as const;

/** The pricing of a charger with one EVSE of each kind. */
async function priced(evseKinds: Kind[], tariffs: GroupTariff[]) {
  const chain: StationPricing = {
    group: { id: 'pgr_1', name: 'Group', source: 'site' },
    timezone: 'UTC',
    siteId: null,
    tariffs,
  };
  chains.current = new Map([['sta_1', [chain]]]);
  const connectors = evseKinds
    .flatMap((kind) => (kind === 'mixed' ? (['ac', 'dc'] as const) : [kind]))
    .map((kind) => ({ connectorType: kind == null ? null : TYPES[kind], maxPowerKw: null }));
  const [row] = await withListPrices(
    [{ stationUuid: 'sta_1', freeVend: false, connectors, evseKinds }],
    null,
  );
  expect(row).not.toHaveProperty('evseKinds');
  const pricing = row?.pricing;
  return pricing == null
    ? null
    : {
        isFree: pricing.isFree,
        prices: pricing.prices.map((p) => `${p.chargingKind ?? 'all'} ${String(p.pricePerKwh)}`),
      };
}

beforeEach(() => {
  chains.current = new Map();
});

describe('the prices of a charger with AC and DC', () => {
  it.each<Kind[][]>([[['ac', 'dc']], [['mixed']]])(
    'names the one kind that has a price: %j',
    async (kinds) => {
      expect(await priced(kinds, [tariff('ac', '0.40')])).toEqual({
        isFree: false,
        prices: ['ac 0.40'],
      });
      expect(await priced(kinds, [tariff('dc', '0.60')])).toEqual({
        isFree: false,
        prices: ['dc 0.60'],
      });
    },
  );

  it('is free only when every kind is', async () => {
    const free = tariff('ac', '0');
    expect(await priced(['ac', 'dc'], [free])).toEqual({ isFree: false, prices: ['ac 0'] });
    expect(await priced(['ac', 'dc'], [free, tariff('dc', '0.60')])).toEqual({
      isFree: false,
      prices: ['ac 0', 'dc 0.60'],
    });
    expect(await priced(['ac', 'dc'], [tariff('both', '0')])).toEqual({
      isFree: true,
      prices: ['all 0'],
    });
  });

  it('names no kind where every kind has the same price', async () => {
    expect(await priced(['ac', 'dc'], [tariff('both', '0.50')])).toEqual({
      isFree: false,
      prices: ['all 0.50'],
    });
  });
});

describe('a port whose connector type is not known', () => {
  it('leaves the price of the known kind to that kind', async () => {
    const both = tariff('both', '0.50');
    expect(await priced(['ac', null], [both, tariff('ac', '0.40')])).toEqual({
      isFree: false,
      prices: ['ac 0.40'],
    });
    expect(await priced(['ac', null], [both, tariff('ac', '0')])).toEqual({
      isFree: false,
      prices: ['ac 0'],
    });
    expect(await priced(['ac', 'dc', null], [both, tariff('dc', '0.60')])).toEqual({
      isFree: false,
      prices: ['ac 0.50', 'dc 0.60'],
    });
    // AC and DC agree, the unknown one does not: neither price is the whole charger's.
    expect(
      await priced(['ac', 'dc', null], [both, tariff('ac', '0.40'), tariff('dc', '0.40')]),
    ).toEqual({ isFree: false, prices: ['ac 0.40', 'dc 0.40'] });
  });

  it('changes nothing where the price is the same for it', async () => {
    expect(await priced(['ac', null], [tariff('both', '0.50')])).toEqual({
      isFree: false,
      prices: ['all 0.50'],
    });
    expect(await priced([null], [tariff('both', '0.50')])).toEqual({
      isFree: false,
      prices: ['all 0.50'],
    });
  });
});

it('says nothing where no kind has a price', async () => {
  expect(await priced([null], [tariff('ac', '0.40')])).toBeNull();
  expect(await priced(['ac', 'dc'], [])).toBeNull();
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const holidays = vi.hoisted(() => ({ dates: [] as Date[] }));
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  getIdlingGracePeriodMinutes: () => Promise.resolve(30),
  getPricingHolidays: () => Promise.resolve(holidays.dates),
}));

import type { GroupTariff, StationTariff } from '@evtivity/database';
import { chargePriceDetails, reachableTariffIds, type ShownPrice } from '../lib/charge-prices.js';

const ZONE = 'America/Denver';
const tariff = (id: string, over: Partial<GroupTariff> = {}): GroupTariff => ({
  id,
  name: id,
  pricePerKwh: '0.50',
  pricePerMinute: null,
  pricePerSession: null,
  idleFeePricePerMinute: null,
  reservationFeePerMinute: null,
  taxRate: null,
  maxCurrentA: null,
  loadPriority: null,
  restrictions: null,
  priority: 0,
  isDefault: false,
  chargingType: 'both',
  siteIds: null,
  ...over,
});
const base = tariff('base', { isDefault: true });
const evening = tariff('evening', {
  pricePerKwh: '0.68',
  priority: 20,
  restrictions: {
    daysOfWeek: [1, 2, 3, 4, 5],
    timeRange: { startTime: '17:00', endTime: '20:00' },
  },
});
const block = (
  now: GroupTariff,
  all: GroupTariff[],
  chargingKind: ShownPrice['chargingKind'] = null,
): ShownPrice => ({
  tariff: { ...now, timezone: ZONE } as unknown as StationTariff,
  groupTariffs: all,
  chargingKind,
});
// Thursday; Denver is UTC-7.
const denver = (time: string): Date => new Date(`2026-12-24T${time}:00-07:00`);

const at = (now: Date, forDriver = false) => ({ siteId: null, splitBilling: true, forDriver, now });

beforeEach(() => {
  holidays.dates = [];
});

describe('the prices that follow within the next hours', () => {
  it('names the evening price from 5 PM, and in the evening the base price from 8 PM', async () => {
    const all = [base, evening];
    const day = await chargePriceDetails([block(base, all)], at(denver('09:00')));
    expect(day.nextPrices).toEqual([
      expect.objectContaining({
        pricePerKwh: '0.68',
        chargingKind: null,
        startsAt: denver('17:00'),
      }),
    ]);
    expect(day.otherPrices).toEqual([
      expect.objectContaining({ pricePerKwh: '0.68', isNext: true }),
    ]);
    const later = await chargePriceDetails([block(evening, all)], at(denver('18:00')));
    expect(later.nextPrices).toEqual([
      expect.objectContaining({ pricePerKwh: '0.50', startsAt: denver('20:00') }),
    ]);
  });

  it('names nothing beyond 12 hours, and nothing for a change without another price', async () => {
    const early = await chargePriceDetails([block(base, [base, evening])], at(denver('04:59')));
    expect(early.nextPrices).toEqual([]);
    expect(early.otherPrices).toEqual([expect.objectContaining({ isNext: false })]);
    const same = tariff('same', { priority: 10, restrictions: evening.restrictions });
    const none = await chargePriceDetails([block(base, [base, same])], at(denver('09:00')));
    expect(none.nextPrices).toEqual([]);
  });

  it('knows a holiday that starts at midnight, over the evening price', async () => {
    holidays.dates = [new Date('2026-12-25T00:00:00Z')];
    const holiday = tariff('holiday', {
      pricePerKwh: '0.40',
      priority: 40,
      restrictions: { holidays: true },
    });
    const all = [base, evening, holiday];
    const night = await chargePriceDetails([block(base, all)], at(denver('21:00')));
    expect(night.nextPrices).toEqual([
      expect.objectContaining({ pricePerKwh: '0.40', startsAt: new Date('2026-12-25T07:00:00Z') }),
    ]);
  });

  it('names a change for AC and DC once when it is the same, else per kind', async () => {
    const all = [base, evening];
    const both = await chargePriceDetails(
      [block(base, all, 'ac'), block(base, all, 'dc')],
      at(denver('09:00')),
    );
    expect(both.nextPrices).toEqual([expect.objectContaining({ chargingKind: null })]);
    const dcEvening = tariff('dc', {
      ...evening,
      id: 'dc',
      pricePerKwh: '0.90',
      chargingType: 'dc',
    });
    const split = await chargePriceDetails(
      [block(base, all, 'ac'), block(base, [...all, dcEvening], 'dc')],
      at(denver('09:00')),
    );
    expect(split.nextPrices).toEqual([
      expect.objectContaining({ chargingKind: 'ac', pricePerKwh: '0.68' }),
      expect.objectContaining({ chargingKind: 'dc', pricePerKwh: '0.90' }),
    ]);
  });

  it('counts another reservation fee as another price, for a driver only', async () => {
    const dear = tariff('dear', {
      ...evening,
      id: 'dear',
      pricePerKwh: '0.50',
      reservationFeePerMinute: '1.00',
    });
    const blocks = [block(base, [base, dear])];
    const driver = await chargePriceDetails(blocks, at(denver('09:00'), true));
    expect(driver.nextPrices).toEqual([
      expect.objectContaining({ reservationFeePerMinute: '1.00' }),
    ]);
    expect(driver.otherPrices).toEqual([
      expect.objectContaining({ reservationFeePerMinute: '1.00' }),
    ]);
    const guest = await chargePriceDetails(blocks, at(denver('09:00')));
    expect(guest).toMatchObject({ nextPrices: [], otherPrices: [] });
  });
});

describe('prices that never apply are not named', () => {
  const ac = tariff('ac', { pricePerKwh: '0.39', chargingType: 'ac' });
  const dc = tariff('dc', { pricePerKwh: '0.79', chargingType: 'dc' });
  const times = (startTime: string, endTime: string) => ({ timeRange: { startTime, endTime } });
  const prices = async (blocks: ShownPrice[], over: object = {}): Promise<unknown[]> =>
    (await chargePriceDetails(blocks, { ...at(denver('09:00')), ...over })).otherPrices.map(
      (p) => p.pricePerKwh,
    );

  it('leaves out the base price beside an AC and a DC price without times', async () => {
    const all = [base, ac, dc];
    expect(await prices([block(ac, all, 'ac'), block(dc, all, 'dc')])).toEqual([]);
    expect(await prices([block(dc, all, 'dc')])).toEqual([]);
    // With an AC price only, DC is charged at the base price.
    expect(await prices([block(ac, [base, ac], 'ac'), block(base, [base, ac], 'dc')])).toEqual([]);
  });

  it('leaves out the base price when the times fill the day, and keeps it when they do not', async () => {
    const day = tariff('day', {
      pricePerKwh: '0.60',
      priority: 10,
      restrictions: times('06:00', '22:00'),
    });
    const night = tariff('night', {
      pricePerKwh: '0.20',
      priority: 10,
      restrictions: times('22:00', '06:00'),
    });
    expect(await prices([block(day, [base, day, night])])).toEqual(['0.20']);
    expect(await prices([block(day, [base, day])])).toEqual(['0.50']);
  });

  it('knows a season, a holiday and an energy step behind the prices of now', async () => {
    const all = tariff('always', {
      pricePerKwh: '0.55',
      priority: 20,
      restrictions: { daysOfWeek: [0, 1, 2, 3, 4, 5, 6] },
    });
    const summer = tariff('summer', {
      pricePerKwh: '0.30',
      priority: 30,
      restrictions: { dateRange: { startDate: '12-28', endDate: '01-02' } },
    });
    const step = tariff('step', {
      pricePerKwh: '0.90',
      priority: 50,
      restrictions: { energyThresholdKwh: 40 },
    });
    const holiday = tariff('holiday', {
      pricePerKwh: '0.40',
      priority: 40,
      restrictions: { holidays: true },
    });
    const group = [base, all, summer, step, holiday];
    // No holiday is entered, so its price never applies either.
    expect(await prices([block(all, group)])).toEqual(['0.90', '0.30']);
    expect(await prices([block(all, group)], { splitBilling: false })).toEqual(['0.30']);
    holidays.dates = [new Date('2027-07-04T00:00:00Z')];
    expect(await prices([block(all, group)])).toEqual(['0.90', '0.40', '0.30']);
  });

  it('keeps the base price where a port charges at it: its kind is unknown or both', async () => {
    const all = [base, dc];
    expect(await prices([block(dc, all, 'dc')])).toEqual([]);
    expect(await prices([block(dc, all, 'dc')], { kindMayBeUnknown: true })).toEqual(['0.50']);
  });

  it('answers a group with many tariffs at once', async () => {
    const pad = (n: number): string => String(n).padStart(2, '0');
    const group = [
      base,
      ac,
      dc,
      ...Array.from({ length: 12 }, (_, i) =>
        tariff(`time-${String(i)}`, {
          pricePerKwh: `1.${pad(i)}`,
          priority: 20,
          restrictions: {
            daysOfWeek: [i % 7],
            ...times(`${pad(i)}:15`, `${pad(i + 8)}:45`),
          },
        }),
      ),
      ...Array.from({ length: 12 }, (_, i) =>
        tariff(`season-${String(i)}`, {
          pricePerKwh: `2.${pad(i)}`,
          priority: 30,
          restrictions: {
            dateRange: { startDate: `${pad(i + 1)}-05`, endDate: `${pad(i + 1)}-15` },
          },
        }),
      ),
      ...Array.from({ length: 9 }, (_, i) =>
        tariff(`step-${String(i)}`, {
          pricePerKwh: `3.${pad(i)}`,
          priority: 50,
          restrictions: { energyThresholdKwh: 10 * (i + 1) },
        }),
      ),
    ];
    expect(group).toHaveLength(36);
    const blocks = [block(ac, group, 'ac'), block(dc, group, 'dc')];
    const now = denver('09:00');
    const began = performance.now();
    const ids = reachableTariffIds(blocks, null, true, now, []);
    // About 10 ms. A formatter for every question took more than a second.
    expect(performance.now() - began).toBeLessThan(200);
    expect(ids.has('base')).toBe(false);
    expect(ids.size).toBe(35);
  });
});

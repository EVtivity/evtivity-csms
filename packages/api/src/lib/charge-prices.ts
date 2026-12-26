// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import {
  client,
  getIdlingGracePeriodMinutes,
  getPricingHolidays,
  pickTariff,
} from '@evtivity/database';
import type { GroupTariff, StationTariff } from '@evtivity/database';
import { fromZonedInput, zonedDay } from '@evtivity/lib/timezone';

/** How far ahead the next price is named: a session started now ends within it. */
export const LOOK_AHEAD_HOURS = 12;

const priceParts = {
  pricePerKwh: z.string().nullable().describe('Energy price per kWh'),
  pricePerMinute: z.string().nullable().describe('Time price per minute'),
  pricePerSession: z.string().nullable().describe('Flat fee per session'),
  idleFeePricePerMinute: z.string().nullable().describe('Idle fee per minute'),
  reservationFeePerMinute: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Reservation fee per minute of a reservation made at these prices, for drivers; a guest never pays it',
    ),
  taxRate: z.string().nullable().describe('Sales tax rate as a decimal'),
  chargingKind: z
    .enum(['ac', 'dc'])
    .nullable()
    .describe('AC or DC when the prices are for one of them, else null'),
};

/**
 * The parts of a charger's price beside the prices of now, on the guest and the driver
 * page alike: when the idle fee starts and the prices of other times. The tariffs come
 * from the resolver that also bills the session (`resolveStationPricing`).
 */
export const chargePriceFields = {
  idleGraceMinutes: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Minutes after charging ended before the idle fee starts (0: at once)'),
  priceChangesDuringSession: z
    .boolean()
    .optional()
    .describe(
      'True when split billing is on and the pricing group has tariffs with restrictions: the price can change while the session charges. False: the price at the start applies to the whole session',
    ),
  nextPrices: z
    .array(
      z
        .object({
          ...priceParts,
          startsAt: z.coerce.date().describe('When these prices follow the prices of now'),
        })
        .loose(),
    )
    .optional()
    .describe(
      `The prices that follow the prices of now within ${String(LOOK_AHEAD_HOURS)} hours, at most one per charging kind. Empty when nothing changes until then`,
    ),
  otherPrices: z
    .array(
      z
        .object({
          ...priceParts,
          restrictions: z
            .unknown()
            .nullable()
            .describe('When these prices apply; null for every other time'),
          isNext: z.boolean().describe('True for prices nextPrices lists too: show them once'),
        })
        .loose(),
    )
    .optional()
    .describe(
      'The prices of other times, days, seasons or energy amounts that differ from the prices above and can apply to a session here, the most specific first. A price from an energy amount on is left out while the price at the start applies to the whole session',
    ),
};

interface PriceParts {
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  idleFeePricePerMinute: string | null;
  /** Absent for a guest, who cannot reserve. */
  reservationFeePerMinute?: string | null;
  taxRate: string | null;
  chargingKind: 'ac' | 'dc' | null;
}

/** The price columns a tariff has. */
export type TariffPrices = Pick<
  GroupTariff,
  | 'pricePerKwh'
  | 'pricePerMinute'
  | 'pricePerSession'
  | 'idleFeePricePerMinute'
  | 'reservationFeePerMinute'
  | 'taxRate'
>;

export interface ChargePriceDetails {
  idleGraceMinutes: number;
  priceChangesDuringSession: boolean;
  nextPrices: Array<PriceParts & { startsAt: Date }>;
  otherPrices: Array<PriceParts & { restrictions: GroupTariff['restrictions']; isNext: boolean }>;
}

/** One price block of the page: the tariff of now, and every tariff that can follow it. */
export interface ShownPrice {
  tariff: StationTariff;
  groupTariffs: ReadonlyArray<GroupTariff>;
  chargingKind: 'ac' | 'dc' | null;
}

const partsOf = (
  t: TariffPrices,
  chargingKind: 'ac' | 'dc' | null,
  forDriver: boolean,
): PriceParts => ({
  pricePerKwh: t.pricePerKwh,
  pricePerMinute: t.pricePerMinute,
  pricePerSession: t.pricePerSession,
  idleFeePricePerMinute: t.idleFeePricePerMinute,
  ...(forDriver ? { reservationFeePerMinute: t.reservationFeePerMinute } : {}),
  taxRate: t.taxRate,
  chargingKind,
});

/** Two tariffs with the same key read the same to this visitor. */
export const priceKeyFor =
  (forDriver: boolean) =>
  (t: TariffPrices): string =>
    [
      t.pricePerKwh,
      t.pricePerMinute,
      t.pricePerSession,
      t.idleFeePricePerMinute,
      forDriver ? t.reservationFeePerMinute : null,
      t.taxRate,
    ]
      .map((value) => String(Number(value ?? 0)))
      .join('|');

/**
 * The first tariff with other prices that follows within `LOOK_AHEAD_HOURS`, resolved as the
 * billing resolves it. A tariff can only change at a midnight of the site or at the start or
 * end of a time window, so only those instants are asked.
 */
function nextTariff(
  shown: ShownPrice,
  siteId: string | null,
  now: Date,
  holidays: Date[],
  priceKey: (t: TariffPrices) => string,
): { tariff: GroupTariff; startsAt: Date } | null {
  const { timezone } = shown.tariff;
  const until = now.getTime() + LOOK_AHEAD_HOURS * 60 * 60_000;
  const times = new Set(['00:00']);
  for (const { restrictions } of shown.groupTariffs) {
    if (restrictions?.timeRange == null) continue;
    times.add(restrictions.timeRange.startTime);
    times.add(restrictions.timeRange.endTime);
  }
  const days = new Set([zonedDay(now, timezone), zonedDay(new Date(until), timezone)]);
  const instants = [...days]
    .flatMap((day) => [...times].map((time) => fromZonedInput(`${day}T${time}`, timezone)))
    .filter((at) => at.getTime() > now.getTime() && at.getTime() <= until)
    .sort((a, b) => a.getTime() - b.getTime());
  for (const startsAt of instants) {
    const tariff = pickTariff(
      [...shown.groupTariffs],
      { at: startsAt, timezone, chargingKind: shown.chargingKind, siteId },
      holidays,
    );
    if (tariff != null && priceKey(tariff) !== priceKey(shown.tariff)) return { tariff, startsAt };
  }
  return null;
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * The tariffs of the shown blocks that can price a session at all within a year, found by asking
 * the resolver for every kind of day (weekday, season, holiday), time window and energy amount.
 * A base price never applies beside an AC and a DC price without times, nor beside prices whose
 * times fill the week. The zone plays no part: every time is read on the same clock.
 */
export function reachableTariffIds(
  shown: ReadonlyArray<ShownPrice>,
  siteId: string | null,
  splitBilling: boolean,
  now: Date,
  holidays: Date[],
  kindMayBeUnknown = false,
): Set<string> {
  const reachable = new Set<string>();
  for (const { groupTariffs, chargingKind } of shown) {
    const tariffs = [...groupTariffs];
    const restrictions = tariffs.flatMap((t) => (t.restrictions != null ? [t.restrictions] : []));
    const times = new Set(['00:00']);
    for (const { timeRange } of restrictions) {
      if (timeRange != null) times.add(timeRange.startTime).add(timeRange.endTime);
    }
    const days = kindsOfDay(restrictions, now, holidays);
    for (const kind of new Set(kindMayBeUnknown ? [chargingKind, null] : [chargingKind])) {
      const ask = (at: Date, sessionEnergyKwh: number): GroupTariff | null => {
        const tariff = pickTariff(
          tariffs,
          { at, timezone: 'UTC', sessionEnergyKwh, chargingKind: kind, siteId },
          holidays,
        );
        if (tariff != null) reachable.add(tariff.id);
        return tariff;
      };
      for (const day of days) {
        for (const time of times) {
          const rule = ask(new Date(`${day}T${time}:00Z`), 0)?.restrictions;
          // A holiday or season price lasts the whole day, before every price with times.
          if (rule?.holidays === true || rule?.dateRange != null) break;
        }
      }
      // An energy step goes before every other price, on any day and at any time.
      if (!splitBilling) continue;
      for (const { energyThresholdKwh } of restrictions) {
        if (energyThresholdKwh != null) ask(now, energyThresholdKwh);
      }
    }
  }
  return reachable;
}

/** One day of the coming year for each kind of day: its weekday, seasons, and holiday or not. */
function kindsOfDay(
  restrictions: ReadonlyArray<NonNullable<GroupTariff['restrictions']>>,
  now: Date,
  holidays: Date[],
): string[] {
  const seasons = restrictions.flatMap((r) => (r.dateRange != null ? [r.dateRange] : []));
  const holidayDays = new Set(holidays.map((h) => h.toISOString().slice(0, 10)));
  const days = new Map<string, string>();
  for (let offset = 0; offset < 366; offset++) {
    const at = new Date(now.getTime() + offset * DAY_MS);
    const day = at.toISOString().slice(0, 10);
    const kind = [
      at.getUTCDay(),
      holidayDays.has(day),
      ...seasons.map((range) => inSeason(day.slice(5), range)),
    ].join('|');
    if (!days.has(kind)) days.set(kind, day);
  }
  return [...days.values()];
}

/** `MM-DD` within a season, which may cross the new year. */
function inSeason(
  day: string,
  { startDate, endDate }: { startDate: string; endDate: string },
): boolean {
  return startDate <= endDate
    ? day >= startDate && day <= endDate
    : day >= startDate || day <= endDate;
}

/** `shown` are the price blocks of the page, one per charging kind when AC and DC differ. */
export async function chargePriceDetails(
  shown: ReadonlyArray<ShownPrice>,
  options: {
    siteId: string | null;
    splitBilling: boolean;
    /** A driver can reserve, so the reservation fee is part of the prices. */
    forDriver: boolean;
    /** A port has no known kind, or both: a start there may be priced at the prices for both. */
    kindMayBeUnknown?: boolean;
    now?: Date;
  },
): Promise<ChargePriceDetails> {
  const { siteId, splitBilling, forDriver, kindMayBeUnknown, now = new Date() } = options;
  const priceKey = priceKeyFor(forDriver);
  const idleGraceMinutes = await getIdlingGracePeriodMinutes();
  const holidays = await getPricingHolidays(client);
  const next = shown.flatMap((block) => {
    const found = nextTariff(block, siteId, now, holidays, priceKey);
    return found == null ? [] : [{ ...found, chargingKind: block.chargingKind }];
  });
  // One change for every kind reads as one, without naming the kinds.
  const oneChange =
    next.length === shown.length &&
    new Set(next.map((n) => `${String(n.startsAt.getTime())}|${priceKey(n.tariff)}`)).size === 1;
  const nextIds = new Set(next.map((n) => n.tariff.id));
  const shownIds = new Set(shown.map((block) => block.tariff.id));
  const shownPrices = new Set(shown.map((block) => priceKey(block.tariff)));
  const byId = new Map(shown.flatMap((block) => block.groupTariffs.map((t) => [t.id, t] as const)));
  const different = [...byId.values()].filter(
    (t) => !shownIds.has(t.id) && !(shownPrices.size === 1 && shownPrices.has(priceKey(t))),
  );
  const reachable =
    different.length > 0
      ? reachableTariffIds(shown, siteId, splitBilling, now, holidays, kindMayBeUnknown)
      : new Set<string>();
  const others = different
    .filter((t) => reachable.has(t.id))
    .sort((a, b) => Number(a.isDefault) - Number(b.isDefault) || b.priority - a.priority);
  return {
    idleGraceMinutes,
    priceChangesDuringSession: splitBilling && [...byId.values()].some((t) => t.priority > 0),
    nextPrices: (oneChange ? next.slice(0, 1) : next).map((n) => ({
      ...partsOf(n.tariff, oneChange ? null : n.chargingKind, forDriver),
      startsAt: n.startsAt,
    })),
    otherPrices: others.map((t) => ({
      ...partsOf(t, t.chargingType === 'both' ? null : t.chargingType, forDriver),
      restrictions: t.restrictions ?? null,
      isNext: nextIds.has(t.id),
    })),
  };
}

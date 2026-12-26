// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import {
  client,
  getCompanyCurrency,
  getCompanyTaxBasis,
  getPricingHolidays,
  loadStationPricingChains,
  pickFromChain,
  type StationPricing,
} from '@evtivity/database';
import { isTariffFree, TAX_BASES, type ChargingKind } from '@evtivity/lib';
import { chargingKindsOf } from '@evtivity/lib/tariff-scope';
import { priceKeyFor, type TariffPrices } from './charge-prices.js';

/** What a session costs now at a charger of a list (search, nearby). */
export const listPricingField = z
  .object({
    currency: z.string().length(3).describe('Company currency (ISO 4217) of the prices'),
    taxBasis: z
      .enum(TAX_BASES)
      .describe('How the prices are entered: net (tax is added) or gross (tax is included)'),
    isFree: z
      .boolean()
      .describe(
        'Charging costs nothing at any connector: free vend, or every kind has a price and none is above 0',
      ),
    prices: z
      .array(
        z
          .object({
            chargingKind: z
              .enum(['ac', 'dc'])
              .nullable()
              .describe(
                'The connectors these prices are for: AC or DC, or null for all of them. Named where the prices of the charger differ, and where a kind has no price',
              ),
            pricePerKwh: z.string().nullable().describe('Energy price per kWh'),
            pricePerMinute: z.string().nullable().describe('Time price per minute'),
            pricePerSession: z.string().nullable().describe('Flat fee per session'),
            idleFeePricePerMinute: z.string().nullable().describe('Idle fee per minute'),
            taxRate: z.string().nullable().describe('Sales tax rate as a decimal'),
          })
          .loose(),
      )
      .describe(
        'The prices of now: one entry, or one each for AC and DC. A kind without a price has none. Empty at free vend',
      ),
  })
  .loose()
  .nullable()
  .describe(
    'The prices of now, for the signed-in driver when the request carries a driver token, else the public ones. Null when no price is set for the charger',
  );

export type ListPricing = z.infer<typeof listPricingField>;

interface ListedCharger {
  stationUuid: string;
  freeVend: boolean;
  /** The kind of every EVSE of the charger, null for one without a connector type. */
  evseKinds: ReadonlyArray<ChargingKind | 'mixed' | null>;
}

interface ListedPrices {
  isFree: boolean;
  prices: Array<{ chargingKind: ChargingKind | null; tariff: TariffPrices }>;
}

/**
 * The prices of a charger by the kinds of its EVSEs. An EVSE of unknown kind counts as a kind
 * of its own: it is charged the tariffs for both, so an AC price is not its price. One price
 * stands for the whole charger only when every kind has it.
 */
function pricesOf(
  chain: StationPricing[],
  evseKinds: ListedCharger['evseKinds'],
  now: Date,
  holidays: Date[],
): ListedPrices | null {
  const known = chargingKindsOf(evseKinds);
  const kinds: Array<ChargingKind | null> =
    known.length === 0 || evseKinds.includes(null) ? [...known, null] : known;
  const found = kinds.flatMap((chargingKind) => {
    const picked = pickFromChain(chain, { at: now, chargingKind }, holidays);
    return picked == null ? [] : [{ chargingKind, tariff: picked.tariff }];
  });
  const [first] = found;
  if (first == null) return null;
  const everyKind = found.length === kinds.length;
  const key = priceKeyFor(false);
  const onePrice = everyKind && found.every((f) => key(f.tariff) === key(first.tariff));
  return {
    isFree: everyKind && found.every((f) => isTariffFree(f.tariff)),
    prices: onePrice
      ? [{ chargingKind: null, tariff: first.tariff }]
      : // The price of an unknown kind has no name a driver could read.
        found.filter((f) => f.chargingKind != null),
  };
}

/**
 * Adds `pricing` to the chargers of a list and takes the internal fields off. The number of
 * queries does not depend on the number of chargers.
 */
export async function withListPrices<T extends ListedCharger>(
  chargers: readonly T[],
  driverId: string | null,
): Promise<Array<Omit<T, keyof ListedCharger> & { pricing: ListPricing }>> {
  if (chargers.length === 0) return [];
  const stationUuids = [...new Set(chargers.filter((c) => !c.freeVend).map((c) => c.stationUuid))];
  const [chains, holidays, currency, taxBasis] = await Promise.all([
    loadStationPricingChains({ stationUuids, driverUuid: driverId }, client),
    getPricingHolidays(client),
    getCompanyCurrency(),
    getCompanyTaxBasis(),
  ]);
  const now = new Date();
  return chargers.map(({ stationUuid, freeVend, evseKinds, ...charger }) => {
    if (freeVend) {
      return { ...charger, pricing: { currency, taxBasis, isFree: true, prices: [] } };
    }
    const found = pricesOf(chains.get(stationUuid) ?? [], evseKinds, now, holidays);
    if (found == null) return { ...charger, pricing: null };
    return {
      ...charger,
      pricing: {
        currency,
        taxBasis,
        isFree: found.isFree,
        prices: found.prices.map(({ chargingKind, tariff }) => ({
          chargingKind,
          pricePerKwh: tariff.pricePerKwh,
          pricePerMinute: tariff.pricePerMinute,
          pricePerSession: tariff.pricePerSession,
          idleFeePricePerMinute: tariff.idleFeePricePerMinute,
          taxRate: tariff.taxRate,
        })),
      },
    };
  });
}

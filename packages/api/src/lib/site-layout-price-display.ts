// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the price display of each DC charger in the site layout shows (AFIR,
// Regulation (EU) 2023/1804, Art. 5(4): the ad hoc price per kWh and per
// minute at the charger): the station's walk-up tariff, as its idle screen
// prices it, in the company currency and the company's price display (with
// or without tax).

import { getCompanyCurrency, getCompanyPriceDisplay, getCompanyTaxBasis } from '@evtivity/database';
import { tariffPriceView, type ServiceLogger } from '@evtivity/lib';
import { layoutIdleTariffs } from './site-layout-screen-message.js';

/** The prices of one station's price display, in major units of `currency`. */
export interface LayoutPriceDisplay {
  currency: string;
  /** Per kWh, null when the tariff has no energy price. */
  pricePerKwh: number | null;
  /** Per charging minute, null when the tariff has no time price. */
  pricePerMinute: number | null;
}

/**
 * The price display of every station in `stationIds` that has a tariff: the
 * DC tariff of a station whose AC and DC prices differ (the display stands
 * on DC chargers), else the station's one walk-up tariff. A station without
 * a tariff, or whose lookup failed, has no entry (its display shows dashes).
 */
export async function resolveLayoutPriceDisplays(
  stationIds: readonly string[],
  log: ServiceLogger,
): Promise<Map<string, LayoutPriceDisplay>> {
  const result = new Map<string, LayoutPriceDisplay>();
  if (stationIds.length === 0) return result;
  const [currency, priceDisplay, taxBasis, tariffs] = await Promise.all([
    getCompanyCurrency(),
    getCompanyPriceDisplay(),
    getCompanyTaxBasis(),
    layoutIdleTariffs(stationIds, log),
  ]);
  for (const id of stationIds) {
    const pricing = tariffs.get(id);
    const tariff = pricing?.byKind?.dc ?? pricing?.tariff ?? null;
    if (tariff == null) continue;
    const view = tariffPriceView(tariff, priceDisplay, taxBasis);
    result.set(id, { currency, pricePerKwh: view.energy, pricePerMinute: view.time });
  }
  return result;
}

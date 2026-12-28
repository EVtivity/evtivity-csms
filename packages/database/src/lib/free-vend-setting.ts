// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import { db } from '../config.js';
import { chargingStations } from '../schema/assets.js';
import { sites } from '../schema/assets.js';
import { createLogger } from '@evtivity/lib';
import { StationSwitchCache } from './station-switch-cache.js';

const logger = createLogger('free-vend-setting');

const cache = new StationSwitchCache();

/**
 * Returns true when the station's site has free vend enabled.
 * Sits on the OCPP Authorize / StartTransaction / TransactionEvent.Started
 * hot path, so reads are cached per stationOcppId with a 60s TTL.
 *
 * Fails open to the previous cached value (or false) on DB errors so a
 * transient outage does not break the authorize path.
 */
export async function isSiteFreeVendEnabledByStation(stationOcppId: string): Promise<boolean> {
  return cache.read(
    stationOcppId,
    async () => {
      const [row] = await db
        .select({ freeVendEnabled: sites.freeVendEnabled })
        .from(chargingStations)
        .innerJoin(sites, eq(chargingStations.siteId, sites.id))
        .where(eq(chargingStations.stationId, stationOcppId));
      return row?.freeVendEnabled === true;
    },
    (err) => {
      logger.warn(
        { err, stationId: stationOcppId },
        'isSiteFreeVendEnabledByStation failed, using the cached value or default',
      );
    },
  );
}

/**
 * Drop every cached free-vend lookup. The toggle is per site but the cache
 * keys by stationOcppId, so a site flip would otherwise require knowing every
 * station's ocpp id at invalidation time. Dropping the whole map is simpler
 * and the cache repopulates on demand. The API clears every process with
 * `cache_invalidate` kind `free_vend` (`invalidateFreeVendCaches`), at a switch
 * and when a station moves to another site.
 */
export function clearFreeVendCache(): void {
  cache.clear();
}

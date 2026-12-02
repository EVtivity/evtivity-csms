// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, chargingStations, fleetStations, isOperatorStation, sites } from '@evtivity/database';
import { FLEET_CARD_CHARGE_SITES_MAX } from '@evtivity/lib/fleet-usage-limits';

/**
 * The sites that hold at least one station of the fleet (`fleet_stations`),
 * sorted by name then id, at most `FLEET_CARD_CHARGE_SITES_MAX`: the sites a
 * fleet user may choose for a fleet RFID card of scope `sites`. With
 * `onlySiteIds`, only those of the given sites. The one rule the card site
 * list route and the token service check share.
 */
export async function sitesOfFleetStations(
  fleetId: string,
  onlySiteIds?: readonly string[],
  conn: Pick<typeof db, 'selectDistinct'> = db,
): Promise<{ id: string; name: string }[]> {
  return conn
    .selectDistinct({ id: sites.id, name: sites.name })
    .from(fleetStations)
    .innerJoin(chargingStations, eq(fleetStations.stationId, chargingStations.id))
    .innerJoin(sites, eq(chargingStations.siteId, sites.id))
    .where(
      and(
        eq(fleetStations.fleetId, fleetId),
        isOperatorStation(),
        onlySiteIds != null ? inArray(sites.id, [...onlySiteIds]) : undefined,
      ),
    )
    .orderBy(asc(sites.name), asc(sites.id))
    .limit(FLEET_CARD_CHARGE_SITES_MAX);
}

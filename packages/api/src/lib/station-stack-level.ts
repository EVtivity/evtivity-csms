// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq } from 'drizzle-orm';
import { chargingStations, db, localControllers } from '@evtivity/database';
import { stationsWithoutStackLevel } from '@evtivity/lib/local-controller';

/**
 * Whether the online Local Controller of the station reads no highest charging profile stack
 * level from it, by the last zone status: it counts the station at its full power then.
 */
export async function stationStackLevelUnknown(station: {
  stationId: string;
  localControllerId: string | null;
}): Promise<boolean> {
  if (station.localControllerId == null) return false;
  const [controller] = await db
    .select({ zoneStatus: localControllers.zoneStatus })
    .from(localControllers)
    .innerJoin(chargingStations, eq(chargingStations.id, localControllers.stationId))
    .where(
      and(
        eq(localControllers.stationId, station.localControllerId),
        eq(chargingStations.isOnline, true),
      ),
    );
  return stationsWithoutStackLevel(controller?.zoneStatus).includes(station.stationId);
}

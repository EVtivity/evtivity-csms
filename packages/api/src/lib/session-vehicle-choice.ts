// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which vehicles an operator may set on a session by hand: a vehicle of the session's driver or of
// a driver of a fleet the session's driver belongs to; without a driver, a vehicle of a driver of
// a fleet that holds the station. One rule for the write and for the choice the CSMS offers.

import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { chargingSessions, db, vehicles } from '@evtivity/database';

function ownOrFleetVehicle(driverId: string | typeof chargingSessions.driverId): SQL | undefined {
  return or(
    sql`${vehicles.driverId} = ${driverId}`,
    sql`EXISTS (
      SELECT 1 FROM fleet_drivers owner_fd
      JOIN fleet_drivers session_fd ON session_fd.fleet_id = owner_fd.fleet_id
      WHERE owner_fd.driver_id = ${vehicles.driverId}
        AND session_fd.driver_id = ${driverId}
    )`,
  );
}

function vehicleOfStationFleet(stationId: string | typeof chargingSessions.stationId): SQL {
  return sql`EXISTS (
    SELECT 1 FROM fleet_drivers fd
    JOIN fleet_stations fs ON fs.fleet_id = fd.fleet_id
    WHERE fd.driver_id = ${vehicles.driverId} AND fs.station_id = ${stationId}
  )`;
}

/** The vehicle, when it may be set on a session of this driver at this station. */
export function assignableSessionVehicle(
  vehicleId: string,
  session: { driverId: string | null; stationId: string },
): SQL | undefined {
  return and(
    eq(vehicles.id, vehicleId),
    session.driverId != null
      ? ownOrFleetVehicle(session.driverId)
      : vehicleOfStationFleet(session.stationId),
  );
}

/** For each session, those of the vehicles that may be set on it. */
export async function assignableVehiclesOfSessions(
  sessionIds: readonly string[],
  vehicleIds: readonly string[],
): Promise<Map<string, string[]>> {
  const choices = new Map<string, string[]>();
  if (sessionIds.length === 0 || vehicleIds.length === 0) return choices;
  const rows = await db
    .select({ sessionId: chargingSessions.id, vehicleId: vehicles.id })
    .from(chargingSessions)
    .innerJoin(
      vehicles,
      or(
        and(isNotNull(chargingSessions.driverId), ownOrFleetVehicle(chargingSessions.driverId)),
        and(isNull(chargingSessions.driverId), vehicleOfStationFleet(chargingSessions.stationId)),
      ),
    )
    .where(
      and(inArray(chargingSessions.id, [...sessionIds]), inArray(vehicles.id, [...vehicleIds])),
    );
  for (const { sessionId, vehicleId } of rows) {
    choices.set(sessionId, [...(choices.get(sessionId) ?? []), vehicleId]);
  }
  return choices;
}

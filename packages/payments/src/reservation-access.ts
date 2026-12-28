// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, asc, inArray, isNull, or, sql } from 'drizzle-orm';
import { OPEN_RESERVATION_STATUSES } from '@evtivity/lib/record-status';
import { db, getReservationSettings, reservations } from '@evtivity/database';

export type ReservationRefusal = 'CONNECTOR_RESERVED' | 'RESERVATION_BUFFER_ACTIVE';

/** The starter's own reservation at the EVSE. */
export interface OwnReservation {
  id: string;
  tokenId: string | null;
  status: string;
  feeTaxBasis: string | null;
  feePerMinute: string | null;
  /** It starts within the Buffer Time; false once it has begun. */
  upcoming: boolean;
}

export interface ReservationAccess {
  /** Why the starter may not start here, else null. */
  refusal: ReservationRefusal | null;
  /** The reservation a start of this driver uses, else null. */
  own: OwnReservation | null;
}

/**
 * The one decision about who may start at an EVSE with a reservation, for the
 * portal and guest starts and their status checks. A reservation keeps the
 * connector for its driver from the Buffer Time before its start until its end:
 * its driver may start, every other driver and every guest (`driverId` null)
 * is refused. Of two that follow each other the one that has begun decides, else
 * the first to begin. The reservation row decides, never the connector status, which
 * changes the moment the holder plugs in. Judged by the clock of the database.
 */
export async function reservationAccess(
  place: { stationOcppId: string; evseId: number },
  driverId: string | null,
  executor: Pick<typeof db, 'select'> = db,
): Promise<ReservationAccess> {
  const { bufferMinutes } = await getReservationSettings();
  const startsAt = sql`COALESCE(${reservations.startsAt}, ${reservations.createdAt})`;
  const rows = await executor
    .select({
      id: reservations.id,
      driverId: reservations.driverId,
      tokenId: reservations.tokenId,
      status: reservations.status,
      feeTaxBasis: reservations.feeTaxBasis,
      feePerMinute: reservations.feePerMinute,
      upcoming: sql<boolean>`${startsAt} > now()`,
    })
    .from(reservations)
    .where(
      and(
        sql`${reservations.stationId} = (
          SELECT st.id FROM charging_stations st WHERE st.station_id = ${place.stationOcppId})`,
        or(
          isNull(reservations.evseId),
          sql`${reservations.evseId} = (
            SELECT e.id FROM evses e JOIN charging_stations st ON st.id = e.station_id
            WHERE st.station_id = ${place.stationOcppId} AND e.evse_id = ${place.evseId}
              AND e.retired_at IS NULL)`,
        ),
        inArray(reservations.status, [...OPEN_RESERVATION_STATUSES]),
        sql`${startsAt} <= now() + make_interval(secs => ${Math.max(0, bufferMinutes) * 60})`,
        sql`${reservations.expiresAt} > now()`,
      ),
    )
    .orderBy(asc(startsAt), asc(reservations.expiresAt));

  // Only reservations that follow each other can both be here (creating one
  // refuses an overlap). One that has begun decides, else the first to begin:
  // the Buffer Time of the next driver never ends the time of this one.
  const isOwn = (row: (typeof rows)[number]): boolean =>
    driverId != null && row.driverId === driverId;
  if (rows.some((row) => !row.upcoming && !isOwn(row))) {
    return { refusal: 'CONNECTOR_RESERVED', own: null };
  }
  const first = rows[0];
  if (first == null) return { refusal: null, own: null };
  return isOwn(first)
    ? { refusal: null, own: first }
    : { refusal: 'RESERVATION_BUFFER_ACTIVE', own: null };
}

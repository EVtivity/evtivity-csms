// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { reservations } from '@evtivity/database';
import { OPEN_RESERVATION_STATUSES } from '@evtivity/lib/record-status';

/**
 * The reservations that hold a port of a station right now, for a query on `reservations`: open,
 * their time has begun and not ended, for this EVSE or for the whole station. Without an EVSE every
 * one of the station. The same rule as `evseReservedSql` (lib/charger-status/sql).
 *
 * The row decides, never the connector status: that flips from reserved to preparing or occupied
 * the moment the holder plugs in, and another driver could start against the holder's plug. A
 * reservation for later holds nothing yet; one the worker has not activated in time does.
 */
export function heldNowBy(stationId: string, evseId?: string): SQL {
  return and(
    eq(reservations.stationId, stationId),
    evseId == null ? undefined : or(eq(reservations.evseId, evseId), isNull(reservations.evseId)),
    inArray(reservations.status, [...OPEN_RESERVATION_STATUSES]),
    sql`COALESCE(${reservations.startsAt}, ${reservations.createdAt}) <= NOW()`,
    sql`${reservations.expiresAt} > NOW()`,
  ) as SQL;
}

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc, sql } from 'drizzle-orm';
import { chargingStations, drivers, reservations } from '@evtivity/database';
import { defineListSort, sortablePersonName } from '../list-sort.js';

// Without a start time a reservation starts when it is made (`reservationStart`).
const shownStart = sql`coalesce(${reservations.startsAt}, ${reservations.createdAt})`;

const reservationSortOptions = {
  tieBreaker: reservations.id,
  defaultOrder: [desc(reservations.createdAt), desc(reservations.id)],
  worded: ['status' as const],
};

/**
 * The sortable columns of `GET /v1/reservations` (`api/routes.md`, "List sorting"),
 * which joins `charging_stations` and `drivers`.
 */
export const reservationListSort = defineListSort(
  {
    reservationId: reservations.reservationId,
    station: chargingStations.stationId,
    driver: sortablePersonName(drivers.firstName, drivers.lastName),
    status: reservations.status,
    startsAt: shownStart,
    expiresAt: reservations.expiresAt,
    createdAt: reservations.createdAt,
  },
  reservationSortOptions,
);

/** The sortable columns of `GET /v1/drivers/:id/reservations`, which joins no driver. */
export const driverReservationListSort = defineListSort(
  {
    reservationId: reservations.reservationId,
    station: chargingStations.stationId,
    status: reservations.status,
    startsAt: shownStart,
    expiresAt: reservations.expiresAt,
    cancellationFee: reservations.cancellationFeeCents,
  },
  reservationSortOptions,
);

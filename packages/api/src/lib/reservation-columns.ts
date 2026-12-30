// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { chargingSessions, connectors, evses, reservations } from '@evtivity/database';

// Joins and columns of the reservation routes that must give one row per reservation. The
// tables of the subqueries have aliases of their own, so the outer query keeps its names.

/**
 * The session of a reservation, at most one: the first that carries it. Two sessions can
 * (an old station that starts again under the same reservation); a list then still shows the
 * reservation once and agrees with its total.
 */
export const sessionOfReservation: SQL = sql`${chargingSessions.id} = (
  SELECT ros.id FROM charging_sessions ros
  WHERE ros.reservation_id = ${reservations.id}
  ORDER BY ros.started_at ASC NULLS LAST, ros.created_at ASC, ros.id ASC
  LIMIT 1)`;

/** One connector of the reserved EVSE: the first in use, else the first retired one. */
export const connectorOfReservation = and(
  eq(connectors.evseId, evses.id),
  sql`${connectors.id} = (
  SELECT roc.id FROM connectors roc
  WHERE roc.evse_id = ${evses.id}
  ORDER BY (roc.retired_at IS NOT NULL), roc.connector_id ASC
  LIMIT 1)`,
);

/**
 * The currency the cancellation fee was charged in: the one of its payment record, which the
 * company currency of today need not be. Null without a record.
 */
export const cancellationFeeCurrencySql = sql<string | null>`(
  SELECT rofee.currency FROM payment_records rofee
  WHERE rofee.reservation_id = ${reservations.id}
    AND rofee.charge_type = 'reservation_cancellation'
  LIMIT 1)`;

/**
 * The reservation with the number the search names, as the lists write it (`#123`) or without
 * the sign. Undefined when the text is no reservation number.
 */
export function reservationNumberMatches(search: string): SQL | undefined {
  const digits = /^#?(\d{1,10})$/.exec(search.trim())?.[1];
  if (digits == null) return undefined;
  const number = Number(digits);
  return number <= 2_147_483_647 ? eq(reservations.reservationId, number) : undefined;
}

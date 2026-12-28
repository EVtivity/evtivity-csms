// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PubSubClient, ServiceLogger } from '@evtivity/lib';
import { dispatchDriverNotification } from '@evtivity/lib';
import { reservationCancelCause } from '@evtivity/lib/reservation-cancel-cause';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { client, toDate } from '@evtivity/database';
import { ALL_TEMPLATES_DIRS } from './template-dirs.js';

/** The reservation a driver notice is about. */
export interface ReservationNoticeTarget {
  /** Internal reservation row id (`rsv_...`). */
  reservationDbId: string;
  /** The OCPP reservation id the station and the driver see. */
  reservationOcppId: number;
  /** The station's OCPP identity. */
  stationOcppId: string;
  driverId: string | null;
  /** A planned start; `reservation.Created` names it while it is ahead. */
  startsAt?: Date | string | null | undefined;
  expiresAt?: Date | string | null | undefined;
}

/** The driver notices of a reservation (`reservation.*` events). */
export type ReservationNoticeEvent =
  | 'reservation.Created'
  | 'reservation.Cancelled'
  | 'reservation.Expiring'
  | 'reservation.Expired'
  | 'reservation.StationFaulted'
  | 'reservation.TakenByOther';

/**
 * The one variable set of every reservation notice (G17): `reservationId` is
 * the OCPP reservation id everywhere (the number the station shows),
 * `stationId` the station's OCPP identity, `startsAt` (a start still ahead) and
 * `expiresAt` ISO 8601 when known.
 * `reservationDbId` lets the notification log find the reservation (the
 * Expiring warning dedups on it) and is not shown in any template.
 */
export function reservationNoticeVariables(
  target: ReservationNoticeTarget,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const expiresAt = target.expiresAt == null ? undefined : toDate(target.expiresAt).toISOString();
  const startsAt = target.startsAt == null ? undefined : toDate(target.startsAt);
  return {
    reservationId: target.reservationOcppId,
    reservationDbId: target.reservationDbId,
    stationId: target.stationOcppId,
    ...(startsAt != null && startsAt.getTime() > Date.now()
      ? { startsAt: startsAt.toISOString() }
      : {}),
    ...(expiresAt != null ? { expiresAt } : {}),
    ...extra,
  };
}

export interface ReservationNoticeOptions {
  pubsub?: PubSubClient | undefined;
  templatesDirs?: string[] | undefined;
  logger?: ServiceLogger | undefined;
}

/**
 * Sends a reservation notice to its driver. Fail-open (P9): the reservation
 * change is already stored, so a failed notice is logged and dropped.
 */
export async function notifyReservationDriver(
  eventType: ReservationNoticeEvent,
  target: ReservationNoticeTarget,
  extra: Record<string, unknown> = {},
  options: ReservationNoticeOptions = {},
): Promise<void> {
  if (target.driverId == null) return;
  try {
    await dispatchDriverNotification(
      client,
      eventType,
      target.driverId,
      reservationNoticeVariables(target, extra),
      options.templatesDirs ?? ALL_TEMPLATES_DIRS,
      options.pubsub ?? getPubSub(),
    );
  } catch (err) {
    options.logger?.warn(
      { err, eventType, reservationId: target.reservationDbId, driverId: target.driverId },
      'Reservation driver notice failed',
    );
  }
}

/**
 * The flag the `reservation.Cancelled` templates show for a cancel the driver needs explained
 * (`reservationCancelCause`): a car already stood at the port (`portInUse`), the station was
 * offline or faulted (`stationUnavailable`), did not confirm it (`stationNoResponse`), or the
 * charger was not available for another reason (`notAvailable`). None
 * carries a fee.
 */
export function cancelReasonNoticeFlags(reason: string): Record<string, boolean> {
  switch (reservationCancelCause(reason)) {
    case 'port_in_use':
      return { portInUse: true };
    case 'station_unavailable':
      return { stationUnavailable: true };
    case 'not_confirmed':
      return { stationNoResponse: true };
    case 'not_available':
    case 'maintenance':
      return { notAvailable: true };
    default:
      return {};
  }
}

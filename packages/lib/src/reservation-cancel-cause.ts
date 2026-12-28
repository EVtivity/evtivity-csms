// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Every reason a cancelled reservation can store (the database enum `reservation_cancel_reason`). */
export const RESERVATION_CANCEL_REASONS = [
  'driver_initiated',
  'operator_manual',
  'expired_no_show',
  'station_rejected_occupied',
  'station_rejected_other',
  'station_offline_at_activation',
  'evse_in_use_at_activation',
  'station_faulted_at_activation',
  'system_cleanup',
  // The station never answered ReserveNow, or went offline or faulted while it held the EVSE.
  'station_no_response',
  'station_unavailable_during_hold',
  // A maintenance window at its time (v0.1.57; older ones hold `system_cleanup`).
  'maintenance',
] as const;
export type ReservationCancelReason = (typeof RESERVATION_CANCEL_REASONS)[number];

/** Why a reservation was cancelled, as far as its driver needs to know. */
export const RESERVATION_CANCEL_CAUSES = [
  'port_in_use',
  'station_unavailable',
  'not_confirmed',
  'not_available',
  'maintenance',
  'operator',
] as const;
export type ReservationCancelCause = (typeof RESERVATION_CANCEL_CAUSES)[number];

const CAUSES: Readonly<Record<string, ReservationCancelCause>> = {
  // A car stood at the port when the reservation began, often the driver's own.
  evse_in_use_at_activation: 'port_in_use',
  station_rejected_occupied: 'port_in_use',
  station_offline_at_activation: 'station_unavailable',
  station_faulted_at_activation: 'station_unavailable',
  station_unavailable_during_hold: 'station_unavailable',
  station_rejected_other: 'not_confirmed',
  station_no_response: 'not_confirmed',
  // Dropped by the station, or cancelled by the system for a reason that is not the driver's.
  system_cleanup: 'not_available',
  maintenance: 'maintenance',
  operator_manual: 'operator',
};

/** The cause of a stored cancel reason, null for the driver's own cancel. */
export function reservationCancelCause(
  reason: string | null | undefined,
): ReservationCancelCause | null {
  return reason != null ? (CAUSES[reason] ?? null) : null;
}

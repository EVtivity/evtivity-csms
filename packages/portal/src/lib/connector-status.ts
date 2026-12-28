// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { evseDisplayStatus, isStartable } from '@evtivity/lib/charger-status';

export interface SelectableEvse {
  connectors: { status: string | null }[];
  // An active reservation holds the EVSE.
  reserved: boolean;
  // The active reservation belongs to the signed-in driver.
  reservedByMe: boolean;
  // When that reservation ends.
  reservationExpiresAt?: string | null;
}

/** Nobody uses or holds the port now. */
export function isFreeNow(evse: SelectableEvse): boolean {
  return !evse.reserved && evse.connectors.every((c) => c.status === 'available');
}

// Whether the driver can act on an EVSE in the current mode. Charge mode: online,
// a startable connector, and not reserved by another driver (a reservation flips
// the connector to a startable status the moment the holder plugs in, so without
// the reserved-by-other gate any driver could start against the holder's plug).
// Reserve mode: online, and what holds the port now is over by the chosen start, by the
// rules of the server (`assertEvseFree` and the overlap check of `createReservation`).
export function isEvseSelectable(
  evse: SelectableEvse,
  opts: {
    mode: 'charge' | 'reserve';
    isOnline: boolean;
    maintenanceActive: boolean;
    // The whole station cannot charge (disabled, firmware install, or a
    // station-level fault). Blocks charging and reserving.
    stationUnavailable: boolean;
    // Reserve mode: the chosen start (epoch ms), and the hours before a start in which the
    // server asks for a port that is free now.
    startsAt?: number;
    busyCheckHours?: number;
  },
): boolean {
  if (opts.maintenanceActive || !opts.isOnline || opts.stationUnavailable) return false;
  const connectorStatus = evseDisplayStatus(evse.connectors.map((c) => c.status));
  if (opts.mode === 'reserve') {
    if (isFreeNow(evse)) return true;
    const start = opts.startsAt;
    if (start == null || !Number.isFinite(start)) return false;
    const heldUntil =
      evse.reservationExpiresAt != null ? new Date(evse.reservationExpiresAt).getTime() : null;
    // A hold whose end is unknown is left to the server's overlap check.
    if (evse.reserved && heldUntil != null) {
      if (start < heldUntil) return false;
      // Held only by a reservation, no car at it: free from its end on.
      if (evse.connectors.every((c) => c.status === 'available' || c.status === 'reserved')) {
        return true;
      }
    }
    return start - Date.now() >= (opts.busyCheckHours ?? 0) * 3_600_000;
  }
  const reservedByOther = evse.reserved && !evse.reservedByMe;
  return !reservedByOther && (isStartable(connectorStatus) || evse.reservedByMe);
}

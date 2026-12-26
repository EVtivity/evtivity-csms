// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { evseDisplayStatus } from '@evtivity/lib/evse-status';

// OCPP 1.6: available, preparing, finishing. OCPP 2.1: available, occupied, ev_connected.
// Mirrored by `packages/api/src/routes/portal/charger.ts` and
// `packages/api/src/routes/portal/guest.ts`; backend rejects with
// `CONNECTOR_NOT_AVAILABLE` for anything outside this set.
export const STARTABLE_STATUSES = [
  'available',
  'occupied',
  'preparing',
  'ev_connected',
  'finishing',
];

export function isStartable(status: string | null | undefined): boolean {
  return status != null && STARTABLE_STATUSES.includes(status);
}

// The status a port card shows: a port that reports Available but cannot
// start (station offline, disabled, under maintenance, or the EVSE reserved)
// shows Unavailable, so the location page and the guest pages agree.
export function portDisplayStatus(status: string, available: boolean): string {
  return !available && status === 'available' ? 'unavailable' : status;
}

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
    if (evse.reserved && heldUntil != null && start < heldUntil) return false;
    return start - Date.now() >= (opts.busyCheckHours ?? 0) * 3_600_000;
  }
  const reservedByOther = evse.reserved && !evse.reservedByMe;
  return !reservedByOther && (isStartable(connectorStatus) || evse.reservedByMe);
}

export function connectorStatusVariant(): 'secondary' {
  return 'secondary';
}

export function connectorStatusClassName(status: string): string {
  switch (status) {
    case 'available':
      return 'bg-green-500 text-green-950 hover:bg-green-500/80';
    case 'finishing':
      return 'bg-violet-500 text-violet-50 hover:bg-violet-500/80';
    case 'occupied':
    case 'charging':
    case 'discharging':
      return 'bg-blue-500 text-blue-50 hover:bg-blue-500/80';
    case 'preparing':
    case 'ev_connected':
      return 'bg-cyan-500 text-cyan-950 hover:bg-cyan-500/80';
    case 'reserved':
      return 'bg-orange-500 text-orange-950 hover:bg-orange-500/80';
    case 'suspended_ev':
    case 'suspended_evse':
    case 'idle':
      return 'bg-yellow-500 text-yellow-950 hover:bg-yellow-500/80';
    case 'faulted':
    case 'unavailable':
    default:
      return 'bg-red-500 text-red-50 hover:bg-red-500/80';
  }
}

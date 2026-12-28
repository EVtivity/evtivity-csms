// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The rules of the charger status module: one status out of several connectors, and what a station
// allows. The database form of each rule that needs one is in `sql.ts`.

import {
  CABLE_ONLY_STATUSES,
  CONNECTOR_STATUS_DEFINITIONS,
  ENERGY_STATUSES,
  PAUSED_STATUSES,
  STARTABLE_STATUSES,
  isStatusIn,
  type ConnectorStatus,
} from './statuses.js';

// ---- What a driver sees ----

// The strongest first: a connector in use wins (of one EVSE only one is used at a time), then a
// reservation, then an available one. Faulted or unavailable shows only when none can serve.
const DRIVER_ORDER: readonly ConnectorStatus[] = [
  'charging',
  'discharging',
  'suspended_ev',
  'suspended_evse',
  'idle',
  'occupied',
  'ev_connected',
  'preparing',
  'finishing',
  'reserved',
  'available',
  'faulted',
  'unavailable',
];

/** The status a driver sees for one EVSE, from all of its connectors. */
export function evseDisplayStatus(statuses: readonly (string | null | undefined)[]): string {
  const known = statuses.filter((s): s is string => s != null);
  return DRIVER_ORDER.find((s) => known.includes(s)) ?? known[0] ?? 'unavailable';
}

/** A driver can start at a connector with this status. */
export function isStartable(status: string | null | undefined): boolean {
  return isStatusIn(STARTABLE_STATUSES, status);
}

/**
 * The status a port shows: one that reports Available but cannot be used (the station is offline,
 * disabled or under maintenance, or the EVSE reserved) shows Unavailable.
 */
export function portDisplayStatus(status: string, usable: boolean): string {
  return !usable && status === 'available' ? 'unavailable' : status;
}

// ---- What an operator sees ----

/** Every status a station, one of its units or an EVSE can show in the CSMS. */
export const STATION_STATUSES = [
  'charging',
  'ev_connected',
  'reserved',
  'faulted',
  'available',
  'unavailable',
  'unknown',
] as const;
export type StationStatus = (typeof STATION_STATUSES)[number];

/**
 * The status of a whole station, one of its units or an EVSE, from its connector statuses, for the
 * operator: `charging` only while a connector charges or a
 * session runs at a connector with a car on it (a session whose end never came does not hide a
 * fault), `ev_connected` while a car is only plugged in, then reserved, faulted, unknown (no
 * connector), available (a car can charge at one of them) and
 * unavailable (none is free). The database form is `stationStatusSql`.
 *
 * Leave `sessionRunning` out when it is not known: a paused connector then counts as a running
 * session.
 */
export function connectorSummaryStatus(
  statuses: readonly string[],
  sessionRunning?: boolean,
): StationStatus {
  const any = (group: readonly ConnectorStatus[]): boolean =>
    statuses.some((s) => isStatusIn(group, s));
  if (any(ENERGY_STATUSES)) return 'charging';
  if (any(PAUSED_STATUSES)) return sessionRunning === false ? 'ev_connected' : 'charging';
  if (any(CABLE_ONLY_STATUSES)) return sessionRunning === true ? 'charging' : 'ev_connected';
  if (statuses.includes('reserved')) return 'reserved';
  if (statuses.includes('faulted')) return 'faulted';
  if (statuses.length === 0) return 'unknown';
  if (statuses.includes('available')) return 'available';
  return 'unavailable';
}

// ---- The station as a whole ----

export interface StationLevelState {
  disabledReason: string | null;
  firmwareState: string | null;
  reportedStatus: string | null;
}

/**
 * The whole station cannot charge: disabled, installing or failed firmware, or it reports itself
 * unavailable or faulted. A faulted connector is not included: it only blocks that connector. The
 * database form is `stationLevelUnavailableSql`.
 */
export function isStationLevelUnavailable(state: StationLevelState): boolean {
  return (
    state.disabledReason != null ||
    state.firmwareState != null ||
    state.reportedStatus === 'unavailable' ||
    state.reportedStatus === 'faulted'
  );
}

/** Why a station is not available (`stationStatusReasonSql`). */
export type StationStatusReason =
  | 'operator_disabled'
  | 'security_disabled'
  | 'firmware_failed'
  | 'station_faulted'
  | 'connector_faulted'
  | 'firmware_installing'
  | 'station_unavailable';

// ---- What a roaming partner sees ----

const OCPI_ORDER = [
  'OUTOFORDER',
  'CHARGING',
  'BLOCKED',
  'RESERVED',
  'INOPERATIVE',
  'AVAILABLE',
] as const;

/** The OCPI status of an EVSE from its connectors, before its station and maintenance count. */
export function ocpiEvseStatus(
  statuses: readonly string[],
): (typeof OCPI_ORDER)[number] | 'UNKNOWN' {
  const known = statuses.map((s) =>
    s in CONNECTOR_STATUS_DEFINITIONS
      ? CONNECTOR_STATUS_DEFINITIONS[s as ConnectorStatus].ocpi
      : null,
  );
  return OCPI_ORDER.find((s) => known.includes(s)) ?? 'UNKNOWN';
}

// ---- What a bus depot system sees (VDV 463) ----

/** The VDV 463 status of a stored connector status. */
export function vdvConnectorStatus(
  status: string,
): 'Available' | 'Reserved' | 'Unavailable' | 'Faulted' | 'Occupied' {
  switch (status) {
    case 'available':
      return 'Available';
    case 'reserved':
      return 'Reserved';
    case 'unavailable':
      return 'Unavailable';
    case 'faulted':
      return 'Faulted';
    default:
      return 'Occupied';
  }
}

const VDV_PROCESS_STATES = {
  charging: 'Charging',
  suspended_ev: 'SuspendedEV',
  suspended_evse: 'SuspendedEVSE',
  finishing: 'Finishing',
  preparing: 'Preparing',
  ev_connected: 'Preparing',
  occupied: 'Preparing',
} as const satisfies Partial<Record<ConnectorStatus, string>>;

export type VdvProcessState = (typeof VDV_PROCESS_STATES)[keyof typeof VDV_PROCESS_STATES];

/** The VDV 463 state of a charging process, from the connectors of its EVSE. */
export function vdvProcessState(statuses: readonly string[]): VdvProcessState {
  const known: Partial<Record<string, VdvProcessState>> = VDV_PROCESS_STATES;
  return statuses.map((s) => known[s]).find((s) => s != null) ?? 'Preparing';
}

// ---- What the site layout shows ----

/** Station states of the site layout, most severe first. */
export const STATION_DISPLAY_STATES = [
  'faulted',
  'maintenance',
  'unavailable',
  'offline',
  'reserved',
  'charging',
  'ev_connected',
  'available',
  'online',
] as const;
export type StationDisplayState = (typeof STATION_DISPLAY_STATES)[number];

export interface DisplayStateInput {
  /** The station status (`connectorSummaryStatus`, with its station-level states). */
  status: string | null;
  isOnline: boolean;
  inMaintenance?: boolean | undefined;
  evses: ReadonlyArray<{ connectors: ReadonlyArray<{ status: string }> }>;
}

/**
 * The one state a station shows on the site layout (2D cards, 3D view, popup): faulted (the
 * station or any connector) > maintenance > unavailable > offline > reserved (the station or any
 * connector) > charging > ev_connected > available > online (an online station whose status is
 * unknown, such as one without connectors).
 *
 * Maintenance comes before unavailable and offline: a maintenance window sets its stations
 * Inoperative, so they report Unavailable, and a technician may power one off. Both are the
 * expected effect of the window. A fault still wins: the window does not explain it.
 */
export function stationDisplayState(station: DisplayStateInput): StationDisplayState {
  const connectorStatuses = station.evses.flatMap((e) => e.connectors.map((c) => c.status));
  if (station.status === 'faulted' || connectorStatuses.includes('faulted')) return 'faulted';
  if (station.inMaintenance === true) return 'maintenance';
  if (station.status === 'unavailable') return 'unavailable';
  if (!station.isOnline) return 'offline';
  if (station.status === 'reserved' || connectorStatuses.includes('reserved')) return 'reserved';
  if (station.status === 'charging') return 'charging';
  if (station.status === 'ev_connected') return 'ev_connected';
  if (station.status === 'available') return 'available';
  return 'online';
}

/**
 * The state one EVSE of a station shows on its 2D card, with the same markers as the station:
 * faulted > unavailable > reserved > charging > ev_connected > available > online (status unknown).
 */
export function evseDisplayState(evse: {
  connectors: ReadonlyArray<{
    status: string;
    isPluggedIn?: boolean | undefined;
    /** Set only while a session runs on the connector. */
    energyDeliveredWh?: number | null | undefined;
  }>;
}): StationDisplayState {
  const statuses = evse.connectors.map((c) => c.status.toLowerCase());
  if (statuses.includes('faulted')) return 'faulted';
  if (statuses.length > 0 && statuses.every((s) => s === 'unavailable')) return 'unavailable';
  if (statuses.includes('reserved')) return 'reserved';
  const known = evse.connectors.some((c) => c.energyDeliveredWh !== undefined);
  const summary = connectorSummaryStatus(
    statuses,
    known ? evse.connectors.some((c) => c.energyDeliveredWh != null) : undefined,
  );
  if (summary === 'charging') return 'charging';
  if (summary === 'ev_connected' || evse.connectors.some((c) => c.isPluggedIn === true)) {
    return 'ev_connected';
  }
  if (statuses.includes('available')) return 'available';
  return 'online';
}

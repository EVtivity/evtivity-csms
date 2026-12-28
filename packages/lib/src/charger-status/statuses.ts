// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The definitions of the charger status module: every connector status the CSMS stores, what it
// means and how OCPP and OCPI name it. Everything else in this folder is built from this table.

/** What a connector does, the one property every rule is made of. */
export type ConnectorPhase =
  /** Nothing plugged in, a car can charge. */
  | 'free'
  /** A car is plugged in, no energy flows and no session says it is paused. */
  | 'cable'
  /** Energy flows. */
  | 'energy'
  /** A running session is paused. */
  | 'paused'
  /** Held for a reservation. */
  | 'held'
  /** Out of service, by a fault or by choice. */
  | 'down';

interface StatusDefinition {
  phase: ConnectorPhase;
  /** The OCPP value it is stored for. */
  ocpp: string;
  /** Where that value comes from: `StatusNotification` of 1.6 or 2.x, or `chargingState` of a 2.x TransactionEvent. */
  from: readonly ('1.6' | '2.x' | 'chargingState')[];
  /** The EVSE status roaming partners get (OCPI 8.4.26). */
  ocpi: 'AVAILABLE' | 'BLOCKED' | 'CHARGING' | 'INOPERATIVE' | 'OUTOFORDER' | 'RESERVED';
}

/** `connectors.status`, in the order of the database enum. */
export const CONNECTOR_STATUS_DEFINITIONS = {
  available: { phase: 'free', ocpp: 'Available', from: ['1.6', '2.x'], ocpi: 'AVAILABLE' },
  // OCPP 2.x says no more than this about a plugged in car; chargingState refines it.
  occupied: { phase: 'cable', ocpp: 'Occupied', from: ['2.x'], ocpi: 'CHARGING' },
  reserved: { phase: 'held', ocpp: 'Reserved', from: ['1.6', '2.x'], ocpi: 'RESERVED' },
  unavailable: { phase: 'down', ocpp: 'Unavailable', from: ['1.6', '2.x'], ocpi: 'INOPERATIVE' },
  faulted: { phase: 'down', ocpp: 'Faulted', from: ['1.6', '2.x'], ocpi: 'OUTOFORDER' },
  charging: {
    phase: 'energy',
    ocpp: 'Charging',
    from: ['1.6', 'chargingState'],
    ocpi: 'CHARGING',
  },
  // Before a transaction. A plugged in car holds the EVSE for OCPI, whether or not energy flows.
  preparing: { phase: 'cable', ocpp: 'Preparing', from: ['1.6'], ocpi: 'CHARGING' },
  suspended_ev: {
    phase: 'paused',
    ocpp: 'SuspendedEV',
    from: ['1.6', 'chargingState'],
    ocpi: 'CHARGING',
  },
  suspended_evse: {
    phase: 'paused',
    ocpp: 'SuspendedEVSE',
    from: ['1.6', 'chargingState'],
    ocpi: 'CHARGING',
  },
  // After a transaction, the car is still plugged in: the EVSE is of no use until it leaves
  // (OCPI BLOCKED: "not accessible because of a physical barrier, i.e. a car").
  finishing: { phase: 'cable', ocpp: 'Finishing', from: ['1.6'], ocpi: 'BLOCKED' },
  idle: { phase: 'paused', ocpp: 'Idle', from: ['chargingState'], ocpi: 'CHARGING' },
  discharging: {
    phase: 'energy',
    ocpp: 'Discharging',
    from: ['chargingState'],
    ocpi: 'CHARGING',
  },
  ev_connected: {
    phase: 'cable',
    ocpp: 'EVConnected',
    from: ['chargingState'],
    ocpi: 'CHARGING',
  },
} as const satisfies Record<string, StatusDefinition>;

export type ConnectorStatus = keyof typeof CONNECTOR_STATUS_DEFINITIONS;

export const CONNECTOR_STATUSES = Object.keys(CONNECTOR_STATUS_DEFINITIONS) as [
  ConnectorStatus,
  ...ConnectorStatus[],
];

function inPhase(...phases: ConnectorPhase[]): readonly ConnectorStatus[] {
  return CONNECTOR_STATUSES.filter((s) => phases.includes(CONNECTOR_STATUS_DEFINITIONS[s].phase));
}

function without(
  group: readonly ConnectorStatus[],
  ...left: ConnectorStatus[]
): readonly ConnectorStatus[] {
  return group.filter((s) => !left.includes(s));
}

/** Energy flows. */
export const ENERGY_STATUSES = inPhase('energy');
/** A running session is paused, by the car, the charger or a limit. */
export const PAUSED_STATUSES = inPhase('paused');
/** The station or the car stopped the energy of a running session, and says so. */
export const SUSPENDED_STATUSES = without(inPhase('paused'), 'idle');
/** A session runs at the connector: it is in use, not broken. */
export const IN_SESSION_STATUSES = inPhase('energy', 'paused');
/** A car is plugged in, before or after a session. */
export const CABLE_ONLY_STATUSES = inPhase('cable');
/** A car is plugged in, whatever it does. */
export const PLUGGED_IN_STATUSES = inPhase('cable', 'energy', 'paused');
/** Out of service. They say nothing about a cable: the connector keeps the cable it had. */
export const DOWN_STATUSES = inPhase('down');
/**
 * A remote start works. `finishing` (1.6) counts: a real station takes a new start while the cable
 * is still in, as with 2.x `occupied`.
 */
export const STARTABLE_STATUSES = inPhase('free', 'cable');
/** An operator cannot delete or retire the connector now. After a session it is free to go. */
export const REMOVAL_BLOCKING_STATUSES = without(PLUGGED_IN_STATUSES, 'finishing');
/**
 * A transaction may still run at the station: `preparing` has none yet, `finishing` none any more.
 * The stale session cleanup leaves such a session alone, and a stuck one gets a stop suggested.
 */
export const IN_TRANSACTION_STATUSES = without(PLUGGED_IN_STATUSES, 'preparing', 'finishing');
/**
 * OCPP 1.6 after a boot: a transaction runs on the connector. 2.x `occupied` says nothing about
 * it (its TransactionEvents decide), and the other statuses do not come from a 1.6 station.
 */
export const BOOT_TRANSACTION_RUNNING_STATUSES = IN_SESSION_STATUSES.filter((s) =>
  (CONNECTOR_STATUS_DEFINITIONS[s].from as readonly string[]).includes('1.6'),
);
/**
 * The station explains why no energy flows, and it is not the car: the meter alone then starts no
 * idle time (and no idle fee).
 */
export const NOT_IDLE_BY_CAR_STATUSES: readonly ConnectorStatus[] = [
  'faulted',
  'suspended_evse',
  'finishing',
  'idle',
  'ev_connected',
];

/** Whether a status belongs to a group; an unknown or missing one never does. */
export function isStatusIn(
  group: readonly ConnectorStatus[],
  status: string | null | undefined,
): boolean {
  return status != null && (group as readonly string[]).includes(status);
}

const BY_OCPP_NAME = new Map<string, ConnectorStatus>(
  CONNECTOR_STATUSES.map((s) => [CONNECTOR_STATUS_DEFINITIONS[s].ocpp, s]),
);

/** The status stored for a connector status a station sends; a value OCPP does not know is no available connector. */
export function statusOfOcpp(value: string): ConnectorStatus {
  return BY_OCPP_NAME.get(value) ?? 'unavailable';
}

/** The status stored for the `chargingState` of a 2.x TransactionEvent; undefined when it has none. */
export function statusOfChargingState(value: string): ConnectorStatus | undefined {
  const status = BY_OCPP_NAME.get(value);
  if (status == null) return undefined;
  const from: readonly string[] = CONNECTOR_STATUS_DEFINITIONS[status].from;
  return from.includes('chargingState') ? status : undefined;
}

const BY_ANY_SPELLING = new Map<string, ConnectorStatus>(
  CONNECTOR_STATUSES.map((s) => [s.replaceAll('_', ''), s]),
);

/** A status in the stored or the OCPP spelling (`suspended_ev`, `SuspendedEV`); null for no status. */
export function parseConnectorStatus(value: string | null | undefined): ConnectorStatus | null {
  return BY_ANY_SPELLING.get((value ?? '').toLowerCase().replaceAll('_', '')) ?? null;
}

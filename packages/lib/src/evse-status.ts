// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The status a driver sees for one EVSE, from all of its connectors (an OCPP 2.x
// EVSE can hold several, such as CCS and CHAdeMO, of which one is used at a
// time). A connector in use wins, then a reservation, then an available
// connector; faulted or unavailable shows only when no connector can serve.

// Connector statuses of an EVSE in use, strongest first.
const IN_USE_ORDER = [
  'charging',
  'discharging',
  'suspended_ev',
  'suspended_evse',
  'idle',
  'occupied',
  'ev_connected',
  'preparing',
  'finishing',
] as const;

/** The EVSE status from its connector statuses (CSMS lowercase form). */
export function evseDisplayStatus(statuses: readonly (string | null | undefined)[]): string {
  const known = statuses.filter((s): s is string => s != null);
  for (const status of IN_USE_ORDER) {
    if (known.includes(status)) return status;
  }
  if (known.includes('reserved')) return 'reserved';
  if (known.includes('available')) return 'available';
  if (known.includes('faulted')) return 'faulted';
  return known.includes('unavailable') || known.length === 0
    ? 'unavailable'
    : (known[0] ?? 'unavailable');
}

const ENERGY_STATUSES = new Set(['charging', 'discharging']);
// Pauses of a running session, sent with its TransactionEvent or StatusNotification.
const PAUSED_STATUSES = new Set(['suspended_ev', 'suspended_evse', 'idle']);
const CABLE_STATUSES = new Set(['occupied', 'preparing', 'ev_connected', 'finishing']);

/**
 * The status of a whole station, one of its units or an EVSE, from its connector
 * statuses, for the operator: `charging` only while a connector charges or a session
 * runs at a connector with a vehicle on it (a session whose end never came does not hide
 * a fault), `ev_connected` while a vehicle is only plugged in (after a stop, before a start),
 * then reserved, faulted, unknown (no connector), available (every connector), unavailable.
 * The SQL form is `derivedStatusCase` in `@evtivity/services/station-derived-status`.
 *
 * Leave `sessionRunning` out when it is not known: a paused connector then counts as a
 * running session.
 */
export function connectorSummaryStatus(
  statuses: readonly string[],
  sessionRunning?: boolean,
): 'charging' | 'ev_connected' | 'reserved' | 'faulted' | 'unknown' | 'available' | 'unavailable' {
  const paused = statuses.some((s) => PAUSED_STATUSES.has(s));
  if (statuses.some((s) => ENERGY_STATUSES.has(s))) return 'charging';
  if (paused) return sessionRunning === false ? 'ev_connected' : 'charging';
  if (statuses.some((s) => CABLE_STATUSES.has(s))) {
    return sessionRunning === true ? 'charging' : 'ev_connected';
  }
  if (statuses.includes('reserved')) return 'reserved';
  if (statuses.includes('faulted')) return 'faulted';
  if (statuses.length === 0) return 'unknown';
  if (statuses.every((s) => s === 'available')) return 'available';
  return 'unavailable';
}

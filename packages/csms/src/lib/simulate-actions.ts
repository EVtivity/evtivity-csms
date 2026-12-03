// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  SECURITY_SEVERITIES,
  getSecuritySeverity,
  securityEventTypesFor,
  type SecuritySeverity,
} from '@evtivity/lib/security-severity';

/** Dashboard Simulate tab buttons. `suspendEv` and `suspendEvse` both call suspendCharging. */
export const SIMULATE_ACTIONS = [
  'plugIn',
  'unplug',
  'authorize',
  'startCharging',
  'stopCharging',
  'evFull',
  'suspendEv',
  'suspendEvse',
  'resumeCharging',
  'injectFault',
  'clearFault',
  'powerCycle',
  'goOffline',
  'comeOnline',
] as const;

export type SimulateAction = (typeof SIMULATE_ACTIONS)[number];

/** A station-wide simulator action outside the button grid: one security event. */
export type SimulateRunAction = SimulateAction | 'securityEvent';

export type FaultMode = 'end' | 'suspend';

/**
 * The faults the Simulate tab offers. HighTemperature: 1.6 StatusNotification
 * errorCode HighTemperature; 2.0.1 and 2.1 Faulted plus a NotifyEvent of the
 * EVSE TemperatureSensor Temperature (the simulator sends it).
 */
export const FAULT_CODES = ['InternalError', 'HighTemperature'] as const;
export type FaultCode = (typeof FAULT_CODES)[number];

/** The security event types of a station's OCPP version, grouped by severity, worst first. */
export function securityEventGroups(
  protocol: string | null | undefined,
): Array<{ severity: SecuritySeverity; types: string[] }> {
  const types = securityEventTypesFor(protocol);
  return SECURITY_SEVERITIES.map((severity) => ({
    severity,
    types: types.filter((type) => getSecuritySeverity(type) === severity),
  })).filter((group) => group.types.length > 0);
}

const IDLE_WITH_CABLE: SimulateAction[] = [
  'plugIn',
  'unplug',
  'authorize',
  'startCharging',
  'goOffline',
  'injectFault',
  'powerCycle',
];

const IN_SESSION: SimulateAction[] = [
  'stopCharging',
  'unplug',
  'evFull',
  'suspendEv',
  'suspendEvse',
  'resumeCharging',
  'injectFault',
  'goOffline',
  'powerCycle',
];

/**
 * Buttons that make sense for a connector status (`connectors.status`, lowercase CSMS
 * form). Mirrors the chaos VALID_BY_STATE map. The simulator's own guards are the source
 * of truth (it ignores or refuses an action that does not apply); this is a UX hint only.
 */
export function getValidActions(connectorStatus: string): Set<SimulateAction> {
  switch (connectorStatus) {
    case 'available':
    case 'reserved':
      return new Set(['plugIn', 'authorize', 'goOffline', 'injectFault', 'powerCycle']);
    // OCPP 1.6 Finishing: cable still connected, session ended, ready for the next
    // driver. Real 1.6 stations accept a fresh RemoteStart here without an
    // Unplug/Plug-in cycle, so it matches the 2.1 'occupied' post-stop set.
    case 'preparing':
    case 'ev_connected':
    case 'occupied':
    case 'finishing':
      return new Set(IDLE_WITH_CABLE);
    case 'charging':
    case 'discharging':
    case 'suspended_ev':
    case 'suspended_evse':
    case 'idle':
      return new Set(IN_SESSION);
    case 'faulted':
      // clearFault returns a session the fault kept to Occupied (1.6 SuspendedEVSE)
      return new Set(['clearFault', 'goOffline', 'powerCycle']);
    case 'unavailable':
      return new Set(['comeOnline', 'goOffline']);
    default:
      // Unknown status: don't gate. The simulator will no-op invalid actions.
      return new Set(SIMULATE_ACTIONS);
  }
}

/** The car's own charge limit sent with Plug In; a field left empty sets no limit. */
export interface CarLimits {
  maxAcCurrentA?: number;
  maxDcPowerKw?: number;
}

/** Ranges of the car limit fields, the simulator's own (6 to 80 A, 1 to 1000 kW). */
export const CAR_AC_LIMIT_RANGE = [6, 80] as const;
export const CAR_DC_LIMIT_RANGE = [1, 1000] as const;

/**
 * The car limits of the two Simulate fields, or the field that holds a value
 * outside its range. An empty field sets no limit.
 */
export function carLimitsFrom(
  ac: string,
  dc: string,
): { limits: CarLimits; invalid: 'ac' | 'dc' | null } {
  const read = (text: string, [min, max]: readonly [number, number]): number | null | false => {
    if (text.trim() === '') return null;
    const n = Number(text);
    return Number.isFinite(n) && n >= min && n <= max ? n : false;
  };
  const acValue = read(ac, CAR_AC_LIMIT_RANGE);
  const dcValue = read(dc, CAR_DC_LIMIT_RANGE);
  const limits: CarLimits = {
    ...(typeof acValue === 'number' ? { maxAcCurrentA: acValue } : {}),
    ...(typeof dcValue === 'number' ? { maxDcPowerKw: dcValue } : {}),
  };
  return { limits, invalid: acValue === false ? 'ac' : dcValue === false ? 'dc' : null };
}

/** The API action and body fields for a Simulate button. */
export function simulateRequest(
  action: SimulateAction,
  faultMode: FaultMode,
  faultCode: FaultCode = 'InternalError',
  carLimits: CarLimits = {},
): { apiAction: string; params: Record<string, unknown> } {
  switch (action) {
    case 'plugIn':
      return Object.keys(carLimits).length === 0
        ? { apiAction: 'plugIn', params: {} }
        : { apiAction: 'plugIn', params: { ev: { ...carLimits } } };
    case 'suspendEv':
      return { apiAction: 'suspendCharging', params: { by: 'EV' } };
    case 'suspendEvse':
      return { apiAction: 'suspendCharging', params: { by: 'EVSE' } };
    case 'injectFault':
      return { apiAction: 'injectFault', params: { errorCode: faultCode, mode: faultMode } };
    default:
      return { apiAction: action, params: {} };
  }
}

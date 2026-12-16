// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { departureRateW } from '@evtivity/lib/ev-charging-needs-limit';

/** What load management knows of the station a TxProfile would go to. */
export interface TxProfileStation {
  /** The station is on a circuit of its site. */
  managed: boolean;
  /** Load management is on at the station's site. */
  loadManagementEnabled: boolean;
  /** The limit method the operator confirmed for the station. */
  loadLimitMethod: string | null;
  /**
   * A member of a Local Controller's zone (its controller has a delegated
   * panel): the controller alone sets its limits (plan I4, CSMS review L6).
   */
  zoneMember?: boolean;
}

/** The EV's needs and the EVSE rating the schedule limit is read from. */
export interface Iso15118ScheduleInput {
  evMaxW: number;
  connectorMaxW: number | null;
  energyWh: number | null;
  departureTime: string | null;
  nowMs: number;
}

export interface Iso15118SendInput {
  /** The `smartCharging.iso15118Enabled` setting. */
  iso15118Enabled: boolean;
  /** The active transaction of the EVSE the needs came from. */
  transactionId: string | null;
  /** Null when the session is unknown: nothing then holds the station. */
  station: TxProfileStation | null;
  /** The depot plan sends this session's TxProfile; left out before it was read. */
  depotPlanned?: boolean;
  /** The session cap (`sessionProfileCap`); left out before it was read. */
  cap?: { capKw: number | null };
  /** Left out when only whether to send is asked. */
  schedule?: Iso15118ScheduleInput;
}

export type Iso15118SkipReason = 'disabled' | 'no_transaction' | 'depot_plan' | 'load_managed';

export type Iso15118SendDecision =
  | { send: false; reason: Iso15118SkipReason }
  | {
      send: true;
      transactionId: string;
      /** The TxProfile limit in W; null without a schedule input. */
      limitW: number | null;
    };

/**
 * True for a station load management manages: it takes one TxProfile per
 * session, load management's own, so no two TxProfiles of one purpose and
 * stack level meet on one EVSE (K01.FR.06). A Local Controller zone member
 * counts as managed: the controller sets its limits, the CSMS sends none.
 */
export function loadManagedStation(station: TxProfileStation | null): boolean {
  if (station?.zoneMember === true) return true;
  return station != null && station.managed && station.loadManagementEnabled;
}

/**
 * The schedule limit in W: the lower of what the EV accepts, the connector
 * and the session cap (its tariff current limit and the EVSE limit load
 * management holds), and, when the EV gave a departure time and an energy
 * amount, the rate that delivers that energy by the departure time.
 */
export function scheduleLimitW(input: {
  evMaxW: number;
  connectorMaxW: number | null;
  sessionCapW?: number | null;
  energyWh: number | null;
  departureTime: string | null;
  nowMs: number;
}): number {
  let limit = input.evMaxW;
  if (input.connectorMaxW != null) limit = Math.min(limit, input.connectorMaxW);
  if (input.sessionCapW != null) limit = Math.min(limit, input.sessionCapW);
  const rate = departureRateW(input.energyWh, input.departureTime, input.nowMs);
  if (rate != null) limit = Math.min(limit, rate);
  return Math.max(0, Math.round(limit));
}

/**
 * Whether the CSMS sends an ISO 15118 TxProfile for a session, and its limit.
 * None while the setting is off or without a transaction (K18.FR.04: the
 * station uses its TxDefaultProfile), none when the depot plan owns the
 * session's TxProfile, and none to a station load management manages: load
 * management folds the EV's limit into its own per-session value (its EVSE
 * limit or the EVSE's connector default).
 */
export function iso15118SendDecision(input: Iso15118SendInput): Iso15118SendDecision {
  if (!input.iso15118Enabled) return { send: false, reason: 'disabled' };
  if (input.transactionId == null) return { send: false, reason: 'no_transaction' };
  if (input.depotPlanned === true) return { send: false, reason: 'depot_plan' };
  if (loadManagedStation(input.station)) return { send: false, reason: 'load_managed' };
  const capKw = input.cap?.capKw ?? null;
  return {
    send: true,
    transactionId: input.transactionId,
    limitW:
      input.schedule == null
        ? null
        : scheduleLimitW({
            ...input.schedule,
            sessionCapW: capKw == null ? null : Math.floor(capKw * 1000),
          }),
  };
}

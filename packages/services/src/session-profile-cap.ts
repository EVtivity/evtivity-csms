// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';
import { circuitConductorPhases, effectiveCircuitVoltageV, evseChargingKind } from '@evtivity/lib';
import { isEvseDefaultsMethod, isLoadLimitMethod } from '@evtivity/load-rules/load-allocation';
import { acSessionKwAt } from '@evtivity/load-rules/load-management-rules';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import type { TxProfileStation } from './iso15118-send-decision.js';

/** What the cap of one session's TxProfile is read from. */
export interface SessionProfileCapInput {
  transactionId: string;
  stationDbId: string;
  kind: 'ac' | 'dc' | null;
  evPhases: string | null;
  /** The tariff current limit in force: the open segment's, else the session's; A per phase. */
  tariffMaxCurrentA: number | null;
  circuit: {
    voltageV: number | null;
    phaseConnections: string | null;
    panelVoltageV: number;
    panelPhases: number;
  } | null;
  loadManagementEnabled: boolean;
  appliedAllocations: unknown;
  /** The station is on a circuit of its site (load management manages it). */
  managed?: boolean;
  /** The operator balancing mode of the station. */
  balancingMode?: string | null;
  /** The station's load limit method (`charging_stations.load_limit_method`). */
  loadLimitMethod?: string | null;
  /** The OCPP EVSE number of the session. */
  evseNumber?: number | null;
}

/**
 * True when load management limits a managed station per EVSE: on a connector
 * method (its EVSE defaults are its only bound), else in the operator mode
 * `evse`, with EVSE limits held, for an AC session with a tariff current
 * limit, or while the Priority strategy ranks its sessions by different tariff
 * priorities (`tariffRanked`). The one rule the TxProfile caps and the API profile conflict checks share.
 */
export function stationLimitedPerEvse(input: {
  managed: boolean;
  loadLimitMethod?: string | null;
  balancingMode?: string | null;
  evseLimitsHeld?: boolean;
  acTariffSession?: boolean;
  tariffRanked?: boolean;
}): boolean {
  if (!input.managed) return false;
  const method = isLoadLimitMethod(input.loadLimitMethod) ? input.loadLimitMethod : null;
  if (isEvseDefaultsMethod(method)) return true;
  return (
    input.balancingMode === 'evse' ||
    input.evseLimitsHeld === true ||
    input.acTariffSession === true ||
    input.tariffRanked === true
  );
}

/** The cap of a session's TxProfile and whether load management limits it per EVSE. */
export interface SessionProfileCap {
  capKw: number | null;
  /** Load management sends this session an EVSE limit with the same profile id. */
  perEvse: boolean;
  /** The station as load management knows it; null when the session is not found. */
  station: TxProfileStation | null;
}

/**
 * The most another TxProfile of the session may allow, kW (`capKw`): the
 * tariff current limit of an AC session at its circuit and phases, and the
 * EVSE limit load management holds for the transaction; null when neither
 * applies. Also whether load management limits the station
 * per EVSE (operator mode, an AC tariff current limit, or EVSE limits already
 * held). Then the TxProfile replaces the EVSE limit of
 * the transaction (one profile id): it is held to that limit, and to 0 while
 * load management has sent the session none yet, so it never allows more than
 * the station's share (finding H4).
 */
export function sessionProfileCapFrom(input: SessionProfileCapInput): SessionProfileCap {
  const caps: number[] = [];
  if (input.kind !== 'dc' && input.tariffMaxCurrentA != null && input.circuit != null) {
    const kw = acSessionKwAt(
      {
        circuitVoltageV: effectiveCircuitVoltageV(
          input.circuit.voltageV,
          input.circuit.panelVoltageV,
          input.circuit.panelPhases,
        ),
        circuitPhases: circuitConductorPhases(
          input.circuit.phaseConnections,
          input.circuit.panelPhases,
        ),
      },
      input.evPhases,
      input.tariffMaxCurrentA,
    );
    if (kw != null) caps.push(kw);
  }
  let perEvse = false;
  if (input.loadManagementEnabled) {
    const station = (parseAppliedAllocations(input.appliedAllocations) ?? []).find(
      (a) => a.stationDbId === input.stationDbId,
    );
    const evse = station?.evses?.find((e) => e.transactionId === input.transactionId);
    perEvse = stationLimitedPerEvse({
      managed: input.managed === true,
      loadLimitMethod: input.loadLimitMethod ?? null,
      balancingMode: input.balancingMode ?? null,
      evseLimitsHeld: (station?.evses?.length ?? 0) > 0,
      acTariffSession: input.kind !== 'dc' && input.tariffMaxCurrentA != null,
    });
    const method = isLoadLimitMethod(input.loadLimitMethod) ? input.loadLimitMethod : null;
    if (perEvse && isEvseDefaultsMethod(method)) {
      // The TxProfile replaces the EVSE's connector default: never above it, 0 without one.
      // An A default holds each phase the car uses, so its cap is that current at the car's phases.
      const value = station?.evseDefaults?.find((d) => d.evseNumber === input.evseNumber);
      const atCarPhases =
        value?.rateUnit === 'A' && value.limitA != null && input.circuit != null
          ? acSessionKwAt(
              {
                circuitVoltageV: effectiveCircuitVoltageV(
                  input.circuit.voltageV,
                  input.circuit.panelVoltageV,
                  input.circuit.panelPhases,
                ),
                circuitPhases: circuitConductorPhases(
                  input.circuit.phaseConnections,
                  input.circuit.panelPhases,
                ),
              },
              input.evPhases,
              value.limitA,
            )
          : null;
      const valueKw = value == null ? 0 : Math.min(value.limitKw, atCarPhases ?? value.limitKw);
      caps.push(Number.isFinite(valueKw) ? Math.max(0, valueKw) : 0);
    } else if (evse != null && Number.isFinite(evse.limitKw)) {
      caps.push(Math.max(0, evse.limitKw));
    } else if (perEvse) {
      caps.push(0);
    }
  }
  return {
    capKw: caps.length > 0 ? Math.min(...caps) : null,
    perEvse,
    station: {
      managed: input.managed === true,
      loadManagementEnabled: input.loadManagementEnabled,
      loadLimitMethod: input.loadLimitMethod ?? null,
    },
  };
}

const positive = (value: unknown): number | null => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Reads `sessionProfileCapFrom` for the active session of a transaction at a station. */
export async function sessionProfileCap(
  stationUuid: string,
  transactionId: string,
): Promise<SessionProfileCap> {
  const rows = await client`
    SELECT s.charging_kind, s.ev_phases, s.tariff_max_current_a, s.evse_id,
      seg.id AS segment_id, seg.max_current_a AS segment_max_current_a,
      c.voltage_v AS circuit_voltage_v, c.phase_connections,
      p.voltage_v AS panel_voltage_v, p.phases AS panel_phases,
      slm.is_enabled, slm.applied_allocations,
      st.circuit_id AS station_circuit_id, st.load_balancing_mode, st.load_limit_method,
      e.evse_id AS evse_number
    FROM charging_sessions s
    JOIN charging_stations st ON st.id = s.station_id
    LEFT JOIN evses e ON e.id = s.evse_id
    LEFT JOIN session_tariff_segments seg ON seg.session_id = s.id AND seg.ended_at IS NULL
    LEFT JOIN circuits c ON c.id = st.circuit_id
    LEFT JOIN panels p ON p.id = c.panel_id
    LEFT JOIN site_load_management slm ON slm.site_id = st.site_id
    WHERE s.station_id = ${stationUuid} AND s.transaction_id = ${transactionId}
      AND s.status = 'active'
    LIMIT 1
  `;
  const row = rows[0];
  if (row == null) return { capKw: null, perEvse: false, station: null };
  const storedKind = row.charging_kind as string | null;
  let kind: 'ac' | 'dc' | null = storedKind === 'ac' || storedKind === 'dc' ? storedKind : null;
  if (kind == null && row.evse_id != null) {
    const connectorRows = await client`
      SELECT connector_type, max_power_kw FROM connectors WHERE evse_id = ${row.evse_id as string}
    `;
    const evseKind = evseChargingKind(
      connectorRows.map((c) => ({
        connectorType: (c.connector_type as string | null) ?? null,
        maxPowerKw: (c.max_power_kw as string | null) ?? null,
      })),
    );
    kind = evseKind === 'dc' ? 'dc' : 'ac';
  }
  return sessionProfileCapFrom({
    transactionId,
    stationDbId: stationUuid,
    kind,
    evPhases: (row.ev_phases as string | null) ?? null,
    tariffMaxCurrentA: positive(
      row.segment_id != null ? row.segment_max_current_a : row.tariff_max_current_a,
    ),
    circuit:
      row.panel_voltage_v == null || row.panel_phases == null
        ? null
        : {
            voltageV: (row.circuit_voltage_v as number | null) ?? null,
            phaseConnections: (row.phase_connections as string | null) ?? null,
            panelVoltageV: Number(row.panel_voltage_v),
            panelPhases: Number(row.panel_phases),
          },
    loadManagementEnabled: row.is_enabled === true,
    appliedAllocations: row.applied_allocations,
    managed: row.station_circuit_id != null,
    balancingMode: (row.load_balancing_mode as string | null) ?? null,
    loadLimitMethod: (row.load_limit_method as string | null) ?? null,
    evseNumber: row.evse_number == null ? null : Number(row.evse_number),
  });
}

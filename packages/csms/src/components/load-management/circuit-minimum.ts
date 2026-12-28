// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  AC_MIN_CURRENT_A,
  circuitConductorPhases,
  computeMaxContinuousKw,
  effectiveCircuitVoltageV,
} from '@evtivity/load-rules/load-allocation';

/** Below this, a DC charger rarely keeps a session alive. No standard names a minimum. */
const DC_MIN_KW = 5;

export interface CircuitMinimumInput {
  breakerRatingAmps: number;
  continuousLoadPercent: number;
  usedVoltageV: number;
  conductorPhases: number;
  /** The stations on the circuit; none on a new one. */
  stations: ReadonlyArray<{ chargingKind?: 'ac' | 'dc' | null | undefined }>;
}

/**
 * The lowest power one vehicle needs on this circuit when the circuit cannot
 * give it, else null. An AC session needs 6 A on each phase (IEC 61851-1); with
 * only DC stations on the circuit it is `DC_MIN_KW`. A warning, never a refusal:
 * a circuit may be raised later or carry a station that needs less.
 */
export function circuitMinimumKwMissed(input: CircuitMinimumInput): number | null {
  const { breakerRatingAmps, continuousLoadPercent, usedVoltageV, conductorPhases } = input;
  if (!(breakerRatingAmps > 0)) return null;
  const capacityKw = computeMaxContinuousKw(
    breakerRatingAmps,
    usedVoltageV,
    conductorPhases,
    continuousLoadPercent,
  );
  const onlyDc = input.stations.length > 0 && input.stations.every((s) => s.chargingKind === 'dc');
  const minimumKw = onlyDc
    ? DC_MIN_KW
    : computeMaxContinuousKw(AC_MIN_CURRENT_A, usedVoltageV, conductorPhases, 100);
  return capacityKw < minimumKw ? minimumKw : null;
}

/** The same check for a circuit of the load management tree. */
export function treeCircuitMinimumKwMissed(
  circuit: {
    breakerRatingAmps: number;
    voltageV?: number | null;
    phaseConnections?: string | null;
    continuousLoad?: { percent: number } | null;
    stations: CircuitMinimumInput['stations'];
  },
  panel: { voltageV: number; phases: number },
): number | null {
  return circuitMinimumKwMissed({
    breakerRatingAmps: circuit.breakerRatingAmps,
    continuousLoadPercent: circuit.continuousLoad?.percent ?? 100,
    usedVoltageV: effectiveCircuitVoltageV(circuit.voltageV, panel.voltageV, panel.phases),
    conductorPhases: circuitConductorPhases(circuit.phaseConnections, panel.phases),
    stations: circuit.stations,
  });
}

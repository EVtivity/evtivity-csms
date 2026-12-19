// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The charging state a transaction resumes with after a reset or power cycle
 * (OCPP 2.1 B13, E_112/E_113): the state it had before, except that a
 * transaction that was Charging resumes as SuspendedEVSE when energy transfer
 * may not resume. A suspension by the EV or the EVSE is kept.
 */
export function resumedChargingState(
  previous: string | null | undefined,
  allowEnergyResumption: boolean,
): string {
  const state = previous ?? 'Charging';
  return !allowEnergyResumption && state === 'Charging' ? 'SuspendedEVSE' : state;
}

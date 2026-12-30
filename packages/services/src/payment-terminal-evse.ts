// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The EVSE a terminal payment starts on (security cases 269 and 1060): the
 * connector of the payment (stamped at its start, or picked on the terminal
 * screen), else the paired EVSE, else the station's only one, else 0 (the
 * station starts on the connector the driver plugs in). Null when the connector
 * of the payment is out of service, of another station, or no longer the paired
 * one: charging must not start on another connector then, which can belong to
 * another payment.
 */
export function terminalStartEvse(
  pairedEvse: number | null,
  picked: number | null,
  stationEvses: readonly number[],
): number | null {
  if (picked != null) {
    const usable = stationEvses.includes(picked) && (pairedEvse == null || pairedEvse === picked);
    return usable ? picked : null;
  }
  if (pairedEvse != null) return pairedEvse;
  return stationEvses.length === 1 ? (stationEvses[0] ?? 0) : 0;
}

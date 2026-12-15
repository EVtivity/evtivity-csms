// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { iccidsMatch } from '@evtivity/lib/iccid';

/**
 * The longest ICCID and IMSI a BootNotification may carry: OCPP 1.6
 * (`iccid`, `imsi`), 2.0.1 and 2.1 (`chargingStation.modem.iccid`, `.imsi`)
 * all define them as strings of at most 20 characters.
 */
export const BOOT_SIM_FIELD_MAX_LENGTH = 20;

/** The SIM card a simulated station's modem holds. */
export interface StationSim {
  iccid?: string;
  imsi?: string;
}

interface SimValues {
  iccid?: string | null | undefined;
  imsi?: string | null | undefined;
}

function bootValue(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (trimmed == null || trimmed === '' || trimmed.length > BOOT_SIM_FIELD_MAX_LENGTH) {
    return undefined;
  }
  return trimmed;
}

/**
 * The ICCID and IMSI the BootNotification carries: each value only when it is
 * set, trimmed, not empty and within the schema limit, so the station never
 * sends a value the schema refuses.
 */
export function bootSimFields(sim: SimValues): StationSim {
  const iccid = bootValue(sim.iccid);
  const imsi = bootValue(sim.imsi);
  return {
    ...(iccid != null ? { iccid } : {}),
    ...(imsi != null ? { imsi } : {}),
  };
}

/**
 * Which SIM a simulated station holds, first match wins:
 * 1. the override (`CSS_STATION_SIMS` or code), for a SIM the CSMS does not know yet;
 * 2. the SIM of the station's open attachment, with the station's stored IMSI
 *    when the SIM has none and the stored ICCID names the same SIM;
 * 3. the ICCID and IMSI stored on the station.
 */
export function resolveStationSim(input: {
  override?: StationSim | undefined;
  attached?: { iccid: string | null; imsi: string | null } | null | undefined;
  stored: { iccid: string | null; imsi: string | null };
}): StationSim {
  const { override, attached, stored } = input;
  if (override?.iccid != null) return bootSimFields(override);
  if (attached?.iccid != null && bootValue(attached.iccid) != null) {
    const imsi = attached.imsi ?? (iccidsMatch(stored.iccid, attached.iccid) ? stored.imsi : null);
    return bootSimFields({ iccid: attached.iccid, imsi });
  }
  return bootSimFields(stored);
}

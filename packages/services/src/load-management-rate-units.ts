// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ChargingRateUnit, StationPowerInfo } from './load-management-model.js';

// Configuration variables naming the units a station takes in a charging
// schedule: 2.1 SmartChargingCtrlr.RateUnit ("A,W"), 1.6
// ChargingScheduleAllowedChargingRateUnit ("Current,Power").
export const RATE_UNIT_VARIABLES = ['RateUnit', 'ChargingScheduleAllowedChargingRateUnit'] as const;

// 2.1 SmartChargingCtrlr.MaxExternalConstraintsId: profile ids up to it are
// the station's own (external constraints); the CSMS chooses ids above it
// (K01.FR.80) and the station rejects the others (K01.FR.81).
export const MAX_EXTERNAL_CONSTRAINTS_ID_VARIABLE = 'MaxExternalConstraintsId';

// The highest stack level a station takes: 2.1 SmartChargingCtrlr.ProfileStackLevel,
// 1.6 ChargeProfileMaxStackLevel (OCPP 1.6 section 9.4.1).
export const PROFILE_STACK_LEVEL_VARIABLES = [
  'ProfileStackLevel',
  'ChargeProfileMaxStackLevel',
] as const;

/** The units a station reports it takes in a charging schedule (empty: none reported). */
export function supportedRateUnits(reported: readonly string[]): ChargingRateUnit[] {
  const units = new Set<ChargingRateUnit>();
  for (const value of reported) {
    for (const part of value.split(',')) {
      const unit = part.trim();
      if (unit === 'W' || unit === 'Power') units.add('W');
      if (unit === 'A' || unit === 'Current') units.add('A');
    }
  }
  return (['A', 'W'] as const).filter((u) => units.has(u));
}

/**
 * True when the station has at least one EVSE with a typed AC connector (AC or
 * mixed). An EVSE with no typed connector counts as AC for counting only: a DC
 * charger of unknown connectors may apply an A limit to its DC output current.
 */
export function hasKnownAcEvse(station: Pick<StationPowerInfo, 'stationEvses'>): boolean {
  return (station.stationEvses ?? []).some((e) => e.typedKind === 'ac' || e.typedKind === 'mixed');
}

/**
 * The unit load management sends a station its limit in: A whenever it
 * supports A, on any circuit, since an A limit bounds the current of every
 * phase and a W limit only the total. A station with a known AC EVSE that
 * reports no unit gets A too, and W only after it refused an A limit
 * (`sendRateUnit` with its refused units). A station that reports units
 * without A counts as refusing A (K01.FR.26) and gets W, like a station with
 * no known AC EVSE that reports nothing.
 */
export function chargingRateUnitFor(
  reported: readonly string[],
  knownAcEvse = false,
): ChargingRateUnit {
  const units = supportedRateUnits(reported);
  return units.includes('A') || (units.length === 0 && knownAcEvse) ? 'A' : 'W';
}

/**
 * The unit a station proved it takes: A once it accepted a load management
 * limit in A; W once it accepted one in W, unless it reports A, or reports
 * nothing and has a known AC EVSE (A is preferred whenever the station may
 * take it: such a station stays on W only through its refused A,
 * `sendRateUnit`); null before either. `provenRateUnits` holds what the
 * station accepted (stored per station), `acceptedUnits` the units its entry
 * recorded.
 */
export function provenRateUnit(
  station: Pick<StationPowerInfo, 'provenRateUnits' | 'supportedRateUnits' | 'stationEvses'>,
  acceptedUnits: readonly ChargingRateUnit[] = [],
): ChargingRateUnit | null {
  const units = new Set([...(station.provenRateUnits ?? []), ...acceptedUnits]);
  if (units.has('A')) return 'A';
  const reported = station.supportedRateUnits ?? [];
  const mayTakeA = reported.includes('A') || (reported.length === 0 && hasKnownAcEvse(station));
  return units.has('W') && !mayTakeA ? 'W' : null;
}

/**
 * The unit a station is sent its limit in: the unit it proved (`provenRateUnit`:
 * A whenever it accepted A, never swapped on a refusal); before that its
 * preferred unit (`rateUnit`) unless it rejected it, else the other unit when
 * the station may take it (it reports it, or reports no unit: W always, A only
 * with a typed AC connector). A station that
 * rejected every unit it may take is sent the preferred one again; it stays a
 * fixed load meanwhile.
 */
export function sendRateUnit(
  station: Pick<
    StationPowerInfo,
    'rateUnit' | 'supportedRateUnits' | 'provenRateUnits' | 'stationEvses'
  >,
  rejected: readonly ChargingRateUnit[],
): ChargingRateUnit {
  const proven = provenRateUnit(station);
  if (proven != null) return proven;
  const other: ChargingRateUnit = station.rateUnit === 'W' ? 'A' : 'W';
  const supported = station.supportedRateUnits ?? [];
  const candidates: ChargingRateUnit[] = [station.rateUnit];
  // A station that reports no unit takes A only with a typed AC connector (review M1).
  const mayTake =
    supported.includes(other) ||
    (supported.length === 0 && (other === 'W' || hasKnownAcEvse(station)));
  if (mayTake) candidates.push(other);
  return candidates.find((u) => !rejected.includes(u)) ?? station.rateUnit;
}

/**
 * The refused units of each station whose unit may still change: a station
 * that proved a unit (its entry's accepted units included) keeps it, so its
 * refusals swap nothing in the unit a retry or limit goes out in.
 */
export function swappableRejectedUnits(
  entries: readonly {
    stationDbId: string;
    rejectedUnits?: ChargingRateUnit[];
    acceptedUnits?: ChargingRateUnit[];
  }[],
  stations: ReadonlyMap<
    string,
    Pick<StationPowerInfo, 'provenRateUnits' | 'supportedRateUnits' | 'stationEvses'>
  >,
): Map<string, readonly ChargingRateUnit[]> {
  const rejected = new Map<string, readonly ChargingRateUnit[]>();
  for (const entry of entries) {
    if (entry.rejectedUnits == null) continue;
    const station = stations.get(entry.stationDbId);
    if (station != null && provenRateUnit(station, entry.acceptedUnits ?? []) != null) continue;
    rejected.set(entry.stationDbId, entry.rejectedUnits);
  }
  return rejected;
}

/** The rate units a stored load limit rate units value of a station names. */
export function parseStationRateUnits(value: string | null | undefined): ChargingRateUnit[] {
  if (value == null) return [];
  return (['A', 'W'] as const).filter((u) => value.split(',').includes(u));
}

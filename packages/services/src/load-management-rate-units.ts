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
 * The unit load management sends a station its limit in (K01.FR.26: a station
 * rejects a unit it does not support): A whenever it supports A, on any
 * circuit, since an A limit bounds the current of every phase and a W limit
 * only the total; else W, also when it reports nothing.
 */
export function chargingRateUnitFor(reported: readonly string[]): ChargingRateUnit {
  return supportedRateUnits(reported).includes('A') ? 'A' : 'W';
}

/**
 * The unit a station proved it takes: A once it accepted a load management
 * limit in A; W once it accepted one in W, unless it reports A (A is preferred
 * whenever the station takes it); null before either. `provenRateUnits` holds
 * what the station accepted (stored per station), `acceptedUnits` the units
 * its entry recorded.
 */
export function provenRateUnit(
  station: Pick<StationPowerInfo, 'provenRateUnits' | 'supportedRateUnits'>,
  acceptedUnits: readonly ChargingRateUnit[] = [],
): ChargingRateUnit | null {
  const units = new Set([...(station.provenRateUnits ?? []), ...acceptedUnits]);
  if (units.has('A')) return 'A';
  return units.has('W') && !(station.supportedRateUnits ?? []).includes('A') ? 'W' : null;
}

/**
 * The unit a station is sent its limit in: the unit it proved (`provenRateUnit`:
 * A whenever it accepted A, never swapped on a refusal); before that its
 * preferred unit (`rateUnit`) unless it rejected it, else the other unit when
 * the station may take it (it reports it, or reports no unit). A station that
 * rejected every unit it may take is sent the preferred one again; it stays a
 * fixed load meanwhile.
 */
export function sendRateUnit(
  station: Pick<StationPowerInfo, 'rateUnit' | 'supportedRateUnits' | 'provenRateUnits'>,
  rejected: readonly ChargingRateUnit[],
): ChargingRateUnit {
  const proven = provenRateUnit(station);
  if (proven != null) return proven;
  const other: ChargingRateUnit = station.rateUnit === 'W' ? 'A' : 'W';
  const supported = station.supportedRateUnits ?? [];
  const candidates: ChargingRateUnit[] = [station.rateUnit];
  if (supported.length === 0 || supported.includes(other)) candidates.push(other);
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
  stations: ReadonlyMap<string, Pick<StationPowerInfo, 'provenRateUnits' | 'supportedRateUnits'>>,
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

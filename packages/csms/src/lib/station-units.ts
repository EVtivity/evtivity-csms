// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { connectorSummaryStatus } from '@evtivity/lib/charger-status';

/** A unit (physical charger box) of a station, as `GET /v1/stations/:id/units` returns it. */
export interface StationUnit {
  id: string;
  stationId: string;
  name: string;
  sortOrder: number;
  /** Admin metadata: the box's serial number and IP address, null when not set. */
  serialNumber?: string | null;
  ipAddress?: string | null;
  /** The box model, null when not set. */
  model?: string | null;
  /** Where the box stands, both or neither; null keeps the station position. */
  latitude?: string | null;
  longitude?: string | null;
  evseIds: string[];
  evseNumbers: number[];
  /** EVSEs without the value the load budget of the unit counts them by (the units route only). */
  evsesWithoutRating?: number[];
}

/** The station's units in unit order: sort order, then name. */
export function orderedUnits(units: readonly StationUnit[]): StationUnit[] {
  return [...units].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

export interface UnitGroup<E> {
  unit: StationUnit;
  evses: E[];
}

/**
 * The EVSEs of a station by unit, in the station's unit order, then the EVSEs
 * without a unit. A station without units has no unit group: every EVSE is in
 * `unassigned`, so callers keep the station's plain EVSE list.
 */
export function groupEvsesByUnit<E extends { evseId: number; unitId?: string | null }>(
  evses: readonly E[],
  units: readonly StationUnit[],
): { units: UnitGroup<E>[]; unassigned: E[] } {
  const ordered = orderedUnits(units);
  const known = new Set(ordered.map((u) => u.id));
  return {
    units: ordered.map((unit) => ({
      unit,
      evses: evses.filter((e) => e.unitId === unit.id),
    })),
    unassigned: evses.filter((e) => e.unitId == null || !known.has(e.unitId)),
  };
}

// Station-level reasons apply to every unit: one OCPP connection serves them all.
const STATION_LEVEL_REASONS = new Set([
  'operator_disabled',
  'security_disabled',
  'firmware_failed',
  'station_faulted',
  'firmware_installing',
  'station_unavailable',
]);

/**
 * The status a unit shows: the station's own status while a station-level
 * state holds (a disable, a firmware install, a station fault), else the plug
 * summary of the unit's in-service connectors with the station rule
 * (`connectorSummaryStatus`).
 */
export function unitStatus(
  connectorStatuses: readonly string[],
  station: { status: string; statusReason?: string | null },
): string {
  if (station.statusReason != null && STATION_LEVEL_REASONS.has(station.statusReason)) {
    return station.status;
  }
  return connectorSummaryStatus(connectorStatuses);
}

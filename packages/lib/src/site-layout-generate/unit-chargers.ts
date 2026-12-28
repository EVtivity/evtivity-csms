// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A station with units as one charger per unit. Pure.

import { type LayoutSession, type LayoutStation } from './station.js';
import {
  bayToPosition,
  freeSpotRects,
  freeToSite,
  layoutStationKind,
  positionToBay,
  stationFreeSpotCount,
  stationUnitChargers,
  type LayoutShape,
  type LayoutStationKind,
  type UnitCharger,
  unitChargerKinds,
  unitChargerSpans,
  usesFreePositions,
} from '../site-layout.js';
import { connectorSummaryStatus } from '../charger-status/index.js';

const UNIT_ID_SEPARATOR = '#u';

/** The view id of a station's unit charger: the station id for the first, `<id>#u<n>` for the others. */
export function unitChargerViewId(stationUuid: string, index: number): string {
  return index === 0 ? stationUuid : `${stationUuid}${UNIT_ID_SEPARATOR}${String(index + 1)}`;
}

/** The station (internal id) a layout view id belongs to: the id itself for a station's own id. */
export function layoutStationIdOf(viewId: string): string {
  const at = viewId.indexOf(UNIT_ID_SEPARATOR);
  return at < 0 ? viewId : viewId.slice(0, at);
}

/**
 * The EVSEs the server's placement counts (`readStationLayoutKinds`): in
 * service, each with only its in-service connectors, and at least one.
 */
export function inServiceLayoutEvses(evses: LayoutStation['evses']): LayoutStation['evses'] {
  return evses.flatMap((e) => {
    if (e.retired === true) return [];
    const connectors = e.connectors.filter((c) => c.retired !== true);
    return connectors.length > 0 ? [{ ...e, connectors }] : [];
  });
}

/** The station without its retired EVSEs and connectors; the same object when it has none. */
export function withoutRetired(station: LayoutStation): LayoutStation {
  const retired = station.evses.some(
    (e) => e.retired === true || e.connectors.some((c) => c.retired === true),
  );
  return retired ? { ...station, evses: inServiceLayoutEvses(station.evses) } : station;
}

/** The unit chargers of a layout station (null without units, `stationUnitChargers`). */
export function layoutUnitChargers(
  station: Pick<LayoutStation, 'units' | 'evses'>,
): UnitCharger[] | null {
  // A retired EVSE or connector draws on no unit charger.
  return stationUnitChargers({
    units: station.units ?? [],
    evses: inServiceLayoutEvses(station.evses),
  });
}

/**
 * The layout kind of a station as the API reads it (`readStationLayoutKinds`):
 * AC or DC, its depot spot, its in-service EVSEs and, for a station with
 * units, the kind of each unit charger.
 */
export function layoutKindOfStation(
  station: Pick<LayoutStation, 'units' | 'evses'>,
): LayoutStationKind {
  const evses = inServiceLayoutEvses(station.evses);
  return layoutStationKind(
    evses.flatMap((e) => e.connectors),
    evses.length || 1,
    unitChargerKinds(layoutUnitChargers(station)),
  );
}

/** The car spots a station gets on a custom site (`stationFreeSpotCount`). */
export function layoutStationFreeSpots(station: Pick<LayoutStation, 'units' | 'evses'>): number {
  // In-service EVSEs, with or without a connector yet, as the server's station read counts.
  return stationFreeSpotCount(
    station.evses.filter((e) => e.retired !== true).length,
    layoutKindOfStation(station),
  );
}

/**
 * The status a unit charger shows. The station's own state (a disable,
 * firmware, or a station-reported fault or outage: a status reason other than
 * a connector fault) shows on every unit, because one OCPP connection serves
 * them all; offline and maintenance come from the
 * station's own fields. Otherwise the station connector summary rule
 * (`connectorSummaryStatus`), over the unit's connectors only.
 */
export function unitChargerStatus(
  station: Pick<LayoutStation, 'status' | 'statusReason'>,
  evses: LayoutStation['evses'],
): string {
  if (station.statusReason != null && station.statusReason !== 'connector_faulted') {
    return station.status;
  }
  const connectors = evses.flatMap((e) => e.connectors);
  return connectorSummaryStatus(
    connectors.map((c) => c.status.toLowerCase()),
    // The reply carries a connector's energy only while its session runs.
    connectors.some((c) => c.energyDeliveredWh != null),
  );
}

/**
 * The session a unit charger shows: the session of its first EVSE that has
 * one; the station's own session (with its departure) when it is that one.
 */
function unitSession(
  station: Pick<LayoutStation, 'session'>,
  evses: LayoutStation['evses'],
): LayoutSession | null {
  const own = evses.find((e) => e.session != null)?.session ?? null;
  if (own == null) return null;
  if (station.session != null && station.session.id === own.id) return station.session;
  return { ...own, vehicle: own.vehicle ?? null };
}

/**
 * Where each unit charger of a custom site's station stands: across the
 * station's row of car spots (`freeSpotRects`, one spot per unit EVSE, two
 * at most per charger), at the middle of its own spots, the station's turn.
 */
function unitFreePlacement(
  station: LayoutStation,
  chargers: readonly UnitCharger[],
  index: number,
): { placement: LayoutStation['freePosition']; spots: number; offsetX: number } {
  const parent = station.freePosition;
  const spotsOf = (c: UnitCharger): number => Math.max(1, Math.min(2, c.ports));
  const charger = chargers[index] ?? chargers[0];
  const spots = charger == null ? 1 : spotsOf(charger);
  if (parent == null) return { placement: null, spots, offsetX: 0 };
  const rects = freeSpotRects(layoutStationFreeSpots(station), 'car');
  const first = chargers.slice(0, index).reduce((n, c) => n + spotsOf(c), 0);
  const a = rects[first];
  const b = rects[first + spots - 1];
  if (a == null || b == null) return { placement: parent, spots, offsetX: 0 };
  const x = Math.round(((a.minX + b.maxX) / 2) * 100) / 100 + 0;
  const at = freeToSite(parent, x, 0);
  return { placement: { ...parent, x: at.x, z: at.z }, spots, offsetX: x };
}

/**
 * The view stations of the layout: a station without units as it is, and a
 * station with units as one view station per unit charger (`UnitCharger`),
 * each with its own EVSEs, status (`unitChargerStatus`), session and, on a
 * parking lot, an office or retail row, a depot (its own bus bay or truck
 * lane) or a street (its own curb post), its own slot in the station's run
 * (`unitChargerSpans`), on a custom site its own
 * place across the station's car spots. The reservation
 * window shows on the unit whose connector is reserved, else on the first.
 */
export function expandUnitStations(
  stations: readonly LayoutStation[],
  settings: LayoutShape,
): LayoutStation[] {
  const custom = usesFreePositions(settings);
  return stations.flatMap((station) => {
    const chargers = layoutUnitChargers(station);
    if (chargers == null) return [station];
    const spans = unitChargerSpans(chargers, settings, layoutKindOfStation(station));
    const bay = positionToBay({ x: station.positionX, y: station.positionY });
    // The box number: the unit's place in the station's unit order (the API sends them in it).
    const numberOf = new Map((station.units ?? []).map((u, i) => [u.id, i + 1]));
    // The station's session when no EVSE session names it (a session without a
    // connector): it shows on the first unit with a plug in, else the first.
    const orphan =
      station.session != null &&
      !station.evses.some((e) => e.session != null && e.session.id === station.session?.id);
    const pluggedIndex = Math.max(
      0,
      chargers.findIndex((c) =>
        station.evses.some(
          (e) => c.evseIds.includes(e.evseId) && e.connectors.some((conn) => conn.isPluggedIn),
        ),
      ),
    );
    const reservedIndex = chargers.findIndex((c) =>
      station.evses.some(
        (e) =>
          c.evseIds.includes(e.evseId) &&
          e.connectors.some((conn) => conn.status.toLowerCase() === 'reserved'),
      ),
    );
    return chargers.map((charger, i): LayoutStation => {
      const evses = station.evses.filter((e) => charger.evseIds.includes(e.evseId));
      const span = spans[i] ?? { offset: 0, spots: 1 };
      const slot = bayToPosition({ col: bay.col + span.offset, row: bay.row });
      const free = custom ? unitFreePlacement(station, chargers, i) : null;
      return {
        ...station,
        id: unitChargerViewId(station.id, i),
        // Each unit draws its own kind (an AC box of a station whose units mix AC and DC
        // stays an AC pedestal); the station is placed by its own kind (`stationKind`).
        chargingKind: charger.charging,
        status: unitChargerStatus(station, evses),
        statusReason:
          station.statusReason != null && station.statusReason !== 'connector_faulted'
            ? station.statusReason
            : null,
        evses,
        session:
          unitSession(station, evses) ??
          (orphan && i === pluggedIndex ? (station.session ?? null) : null),
        reservation: i === Math.max(0, reservedIndex) ? (station.reservation ?? null) : null,
        positionX: slot.x,
        positionY: slot.y,
        freePosition: free?.placement ?? null,
        units: [],
        unitCharger: {
          stationUuid: station.id,
          unitId: charger.unitId,
          name: charger.name,
          index: i,
          offset: span.offset,
          spots: custom ? (free?.spots ?? 1) : span.spots,
          freeOffsetX: free?.offsetX ?? 0,
          stationKind: station.chargingKind,
          number: charger.unitId == null ? null : (numberOf.get(charger.unitId) ?? null),
        },
      };
    });
  });
}

/**
 * The partner column of a two-spot unit charger: the next spot of its own
 * run (the station's run decides the pair, not the lot's column parity,
 * `spotPairPartner`); null for every other view station.
 */
export function unitPartnerCol(
  station: Pick<LayoutStation, 'unitCharger' | 'positionX' | 'positionY'>,
): number | null {
  const unit = station.unitCharger;
  if (unit == null || unit.spots < 2) return null;
  return positionToBay({ x: station.positionX, y: station.positionY }).col + 1;
}

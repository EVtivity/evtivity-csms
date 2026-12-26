// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Stations with units on the site layout, without three.js (the Layout tab
// and the dashboard widget import it). A unit is one physical charger box
// under one OCPP station, such as the ABL eM4 master and its extenders
// (GitHub discussion 59): the 3D and 2D views draw each unit as its own
// charger, by its own kind and EVSE count, in
// one contiguous run of spots from the station's one stored slot (the split
// system rule, `stationSpanCount` in @evtivity/lib/site-layout).
//
// `expandUnitStations` turns each station with units into one view station
// per unit charger: the first keeps the station's id, the others are
// `<station id>#u<n>` (n from 2, the split dispenser id pattern), so the
// popup, the hover label, the cars, the cable runs and the 2D cards work per
// unit through the per-station code paths. A station without units comes
// back as the same object (unchanged).

import type { TFunction } from 'i18next';
import type { LayoutStation } from './StationCard';
import type { LayoutTerminal } from './layout-terminals';

// The part the server draws with too (`packages/lib/src/site-layout-generate/unit-chargers.ts`).
export {
  unitChargerViewId,
  layoutStationIdOf,
  inServiceLayoutEvses,
  layoutUnitChargers,
  layoutKindOfStation,
  layoutStationFreeSpots,
  unitChargerStatus,
  expandUnitStations,
  unitPartnerCol,
} from '@evtivity/lib/site-layout-generate';

/**
 * The name a view station shows (hover label, popup, list, 2D card):
 * "<station>, <unit>" for a unit charger, else the station's OCPP id (also
 * for the charger of the EVSEs without a unit, which the station names).
 */
export function layoutChargerName(
  station: Pick<LayoutStation, 'stationId' | 'unitCharger'>,
  t: TFunction,
): string {
  const name = station.unitCharger?.name;
  if (name == null) return station.stationId;
  return t('layout.units.chargerName', { station: station.stationId, unit: name });
}

/**
 * The payment terminals each view station shows: a station's own; a unit
 * charger those paired to one of its EVSEs, and a terminal paired to the
 * whole station on the station's first charger only (a reader is paired to
 * the dispenser it stands on, site-layout-standards.md).
 */
export function viewStationTerminals(
  stations: readonly LayoutStation[],
  terminals: ReadonlyMap<string, readonly LayoutTerminal[]>,
): Map<string, LayoutTerminal[]> {
  const out = new Map<string, LayoutTerminal[]>();
  for (const s of stations) {
    const unit = s.unitCharger;
    const own = terminals.get(unit?.stationUuid ?? s.id) ?? [];
    if (unit == null) {
      if (own.length > 0) out.set(s.id, [...own]);
      continue;
    }
    const evseIds = new Set(s.evses.map((e) => e.evseId));
    const list = own.filter((term) =>
      term.evseNumber == null ? unit.index === 0 : evseIds.has(term.evseNumber),
    );
    if (list.length > 0) out.set(s.id, list);
  }
  return out;
}

/**
 * The EVSE number a reader side follows on a view station: for a unit
 * charger the place of the EVSE within the unit (1 for its first EVSE, 2 for
 * its second), so the reader stands at that port; else the number as given.
 */
export function chargerEvseNumber(
  station: Pick<LayoutStation, 'unitCharger' | 'evses'>,
  evseNumber: number | null,
): number | null {
  if (station.unitCharger == null || evseNumber == null) return evseNumber;
  const order = [...station.evses].map((e) => e.evseId).sort((a, b) => a - b);
  const at = order.indexOf(evseNumber);
  return at < 0 ? null : at + 1;
}

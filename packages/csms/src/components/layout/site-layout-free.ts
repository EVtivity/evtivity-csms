// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Custom site helpers shared by the 2D and 3D views, without three.js (the
// Layout tab imports them while the 3D chunk stays lazy): every station's
// free position and spots, the spot a two-spot station's car stands in, and
// the order station labels place in; the charger model of a spot type and
// the station counts a depot's defaults read.

import {
  PLUGGED_IN_STATUSES,
  isStatusIn,
  parseConnectorStatus,
} from '@evtivity/lib/charger-status';
import { type FreeSpotType } from '@evtivity/lib/site-layout';
import type { LayoutStation } from './StationCard';

// The part the server draws with too (`packages/lib/src/site-layout-generate/free-places.ts`).
export {
  freeStationPlaces,
  stationLayoutKindOf,
  layoutStationCountsOf,
  customSplitDispenserXs,
  freeCarStalls,
  layoutViewStations,
  type FreeStationPlace,
} from '@evtivity/lib/site-layout-generate';

/** Plugged in or reserved. */
function isTaken(value: string): boolean {
  const status = parseConnectorStatus(value);
  return status === 'reserved' || isStatusIn(PLUGGED_IN_STATUSES, status);
}

/**
 * The spot the vehicle, sign or cone of a station stands in (0 or 1, in EVSE
 * order): the spot of the EVSE that is charging (else reserved or in use),
 * else the first. A one-spot station: 0.
 */
export function freePropSpot(station: LayoutStation, spots: number): number {
  if (spots < 2) return 0;
  const sorted = [...station.evses].sort((a, b) => a.evseId - b.evseId);
  let active = sorted.findIndex((e) => e.connectors.some((c) => c.isPluggedIn));
  if (active < 0) {
    active = sorted.findIndex((e) => e.connectors.some((c) => isTaken(c.status)));
  }
  return active === 1 ? 1 : 0;
}

/**
 * Where the car, sign or cone of a two-spot station with car spots stands
 * across it, in its own x: the first spot on the left (-1.3 m), the second on
 * the right (1.3 m) (`freePropSpot`). A one-spot station: 0.
 */
export function freePropOffset(station: LayoutStation, spots: number): number {
  if (spots < 2) return 0;
  return freePropSpot(station, spots) === 1 ? 1.3 : -1.3;
}

/**
 * The charger model a station draws, from its spot type (a depot's bus bay or
 * truck lane, else car spots), its
 * charging kind and its connector types (OCPP ConnectorEnumStringType):
 * - `standard`: the AC pedestal or the DC charger (car spots, and an AC
 *   station on a large spot).
 * - `pantograph_down`: a depot mast whose pantograph comes down onto the
 *   contact rails on the bus roof (an `OppCharge` connector, SAE J3105-1).
 * - `pantograph_up`: a depot mast with a contact hood the bus roof pantograph
 *   rises to (a `Pan` connector, SAE J3105-2).
 * - `bus_dispenser`: a tall high-power dispenser with a cable boom (a plug-in
 *   DC station in a bus bay).
 * - `truck_mcs`: a heavy-duty megawatt dispenser with a cable management arm
 *   (a DC station on a truck pull-through lane).
 */
export type FreeChargerModel =
  | 'standard'
  | 'pantograph_down'
  | 'pantograph_up'
  | 'bus_dispenser'
  | 'truck_mcs';

export function freeChargerModel(
  spotType: FreeSpotType,
  kind: 'ac' | 'dc',
  connectorTypes: ReadonlyArray<string | null>,
): FreeChargerModel {
  if (spotType === 'bus_bay') {
    if (connectorTypes.includes('OppCharge')) return 'pantograph_down';
    if (connectorTypes.includes('Pan')) return 'pantograph_up';
    return kind === 'dc' ? 'bus_dispenser' : 'standard';
  }
  if (spotType === 'truck_pull_through') return kind === 'dc' ? 'truck_mcs' : 'standard';
  return 'standard';
}

/** The connector types of a layout station, in EVSE order. */
export function stationConnectorTypes(station: LayoutStation): Array<string | null> {
  return station.evses.flatMap((e) => e.connectors.map((c) => c.connectorType));
}

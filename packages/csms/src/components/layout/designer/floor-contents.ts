// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which floor of a design holds each charger and each piece of power
// equipment: everything stands on one floor. What no floor names yet (added
// to the site after the design was saved) stands on the home floor. Pure.

import {
  stationIdOfViewId,
  type DesignFloor,
  type EquipmentKind,
} from '@evtivity/lib/site-layout-design';

/** The floor of the power equipment: the one with a transformer, else with a charger, else the first. */
export function homeFloorOf(floors: readonly DesignFloor[]): DesignFloor | null {
  const holding = (kind: EquipmentKind): DesignFloor | undefined =>
    floors.find((f) => f.equipment.some((q) => q.kind === kind && !q.hidden));
  return holding('transformer') ?? holding('station') ?? floors[0] ?? null;
}

/** A charger is on a floor by its station: the chargers of a station with units stay together. */
const keyOf = (kind: EquipmentKind, refId: string): string =>
  `${kind}:${kind === 'station' ? stationIdOfViewId(refId) : refId}`;

/** Whether `floor` holds an item; an item on no floor is held by the home floor. */
export function holdsOf(
  floors: readonly DesignFloor[],
  floor: DesignFloor,
): (kind: EquipmentKind, refId: string) => boolean {
  const own = new Set(floor.equipment.map((q) => keyOf(q.kind, q.refId)));
  const all = new Set(floors.flatMap((f) => f.equipment.map((q) => keyOf(q.kind, q.refId))));
  const home = homeFloorOf(floors)?.id === floor.id;
  return (kind, refId) => {
    const key = keyOf(kind, refId);
    return all.has(key) ? own.has(key) : home;
  };
}

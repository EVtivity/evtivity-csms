// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which holster a one-EVSE DC dispenser with several cables plugs through: the one whose cable
// needs the least length to
// the car's port, so no route exceeds the cable's length. The plugged
// connector keeps its type (the car keeps its inlet and port); it hangs in that
// holster and the connector there takes its place. Chosen from the car and the
// station alone, so it stays the same for a session on every frame. Pure: no
// three.js.

import { carPortInStation, parksBackedIn } from './site-layout-cable';
import { tireFootprints, type SurfaceAt } from './site-layout-cable-surface';
import { CAR_PROFILES, isLargeBodyType, type SceneCar } from './site-layout-car';
import { handleCableEntry, holsterSlots, plugYaw } from './site-layout-connectors';
import type { DcGuardPart } from './site-layout-dc-guards';
import { standPlugCable } from './site-layout-plugged-route';
import { carLookPort, slotKind, withVehicleInlet } from './site-layout-scene-station-slots';
import type { SceneStation } from './site-layout-scene-types';

/**
 * The station with the plugged connector in the holster of EVSE 1 whose cable
 * to the car's port is shortest (`standPlugCable` `neededM`; a tie keeps its
 * own holster), the connector of that holster moved to the plugged one's.
 * Only a one-EVSE DC dispenser with two or more drawn holsters and one car
 * changes; every other station is returned as it is. `frontZ` is where the
 * car of `look` stands (its end toward the charger), `surface` the ground the
 * cable rests on.
 */
export function withNearestHolster(
  s: SceneStation,
  o: {
    car: SceneCar;
    frontZ: (look: SceneCar) => number;
    surface: SurfaceAt;
    lengthM?: number;
    guards?: readonly DcGuardPart[] | null;
  },
): SceneStation {
  if (s.kind !== 'dc' || s.prop !== 'car' || s.stallCars != null) return s;
  if (s.evseConnectors == null || s.evseConnectors.length !== 1) return s;
  if (s.dispensers != null && s.dispensers.length > 1) return s;
  const slots = holsterSlots(s.evseConnectors).filter((h) => h.evse === 0);
  if (slots.length < 2) return s;
  const reported = s.pluggedSlot?.connector ?? 0;
  const connector = slotKind(s, 0, reported);
  const look = withVehicleInlet(o.car, connector, s.connectorKinds?.flat() ?? []);
  if (isLargeBodyType(look.bodyType)) return s;
  const profile = CAR_PROFILES[look.bodyType];
  const port = carLookPort(look);
  const offsetX = s.carOffsetX ?? 0;
  const frontZ = o.frontZ(look);
  const at = carPortInStation(profile, port, { x: offsetX, z: frontZ });
  const nose = port === 'front_center';
  const entry = handleCableEntry(at, plugYaw(at, offsetX, nose), connector);
  let best: { slot: number; neededM: number } | null = null;
  for (const slot of slots) {
    const { neededM } = standPlugCable({
      kind: 'dc',
      connector,
      at,
      entry: { lead: entry.lead, end: entry.end },
      nose,
      offsetX,
      frontZ,
      vehicle: profile,
      tires: (toCar) => tireFootprints(profile, toCar),
      backedIn: parksBackedIn(port),
      plug: {
        side: slot.side,
        backM: slot.backM,
        ...(o.lengthM != null ? { lengthM: o.lengthM } : {}),
        ...(o.guards != null ? { guards: o.guards } : {}),
      },
      surface: o.surface,
      neededOnly: true,
    });
    const tie = best != null && Math.abs(neededM - best.neededM) < 1e-3;
    if (best == null || (tie ? slot.connector === reported : neededM < best.neededM)) {
      best = { slot: slot.connector, neededM };
    }
  }
  if (best == null || best.slot === reported) return s;
  // The plugged connector hangs in the nearest holster, the one there in its own.
  const kinds = slots.map((h) => slotKind(s, 0, h.connector));
  const moved = kinds.map((k, i) =>
    i === best.slot ? connector : i === reported ? (kinds[best.slot] ?? k) : k,
  );
  return {
    ...s,
    connectorKinds: [moved, ...(s.connectorKinds?.slice(1) ?? [])],
    pluggedSlot: { evse: 0, connector: best.slot },
  };
}

/**
 * A split system with its one-cable satellites' holsters each on the side
 * wall whose cable to its stall's car port is shortest (`satelliteSides`; a
 * tie keeps the left), the same rule as `withNearestHolster` for a satellite
 * whose one connector can hang on either side. Every other station is
 * returned as it is.
 */
export function withNearestSatelliteHolsters(
  s: SceneStation,
  o: {
    frontZ: (look: SceneCar) => number;
    surface: SurfaceAt;
    guards?: readonly DcGuardPart[] | null;
  },
): SceneStation {
  if (s.kind !== 'dc' || s.dispensers == null || s.dispensers.length < 2) return s;
  if (s.stallCars == null || s.stalls == null) return s;
  const kinds = s.connectorKinds?.flat() ?? [];
  const sides = s.dispensers.map((dx, i): -1 | 1 | null => {
    const car = s.stallCars?.[i];
    const stall = s.stalls?.[i];
    if (car == null || stall == null || (s.cables?.[i] ?? 1) !== 1) return null;
    const connector = slotKind(s, i, 0);
    const look = withVehicleInlet(car, connector, kinds);
    if (isLargeBodyType(look.bodyType)) return null;
    const profile = CAR_PROFILES[look.bodyType];
    const port = carLookPort(look);
    const frontZ = o.frontZ(look);
    const at = carPortInStation(profile, port, { x: stall.x, z: frontZ });
    const nose = port === 'front_center';
    const entry = handleCableEntry(at, plugYaw(at, stall.x, nose), connector);
    const neededOf = (side: -1 | 1): number =>
      standPlugCable({
        kind: 'dc',
        connector,
        at,
        entry: { lead: entry.lead, end: entry.end },
        nose,
        offsetX: stall.x,
        frontZ,
        vehicle: profile,
        tires: (toCar) => tireFootprints(profile, toCar),
        backedIn: parksBackedIn(port),
        plug: {
          side,
          satelliteX: dx,
          bounds: { minX: stall.x - stall.width / 2, maxX: stall.x + stall.width / 2 },
          ...(o.guards != null ? { guards: o.guards } : {}),
        },
        surface: o.surface,
        neededOnly: true,
      }).neededM;
    return neededOf(1) < neededOf(-1) - 1e-3 ? 1 : null;
  });
  return sides.some((side) => side != null) ? { ...s, satelliteSides: sides } : s;
}

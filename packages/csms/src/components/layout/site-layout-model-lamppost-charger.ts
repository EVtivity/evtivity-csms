// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A street light column with an AC charger on it, generic: the tapered
// steel column with its base service door, the bracket arm and the
// luminaire on top, and the charging unit strapped to the column facing the
// kerb, with its socket outlet (added by the scene), status light and RFID
// pad. Frame: y up, the column on the origin, the unit facing +z.

import { ModelParts, boxG, cylG, latheG, roundBoxG, type ModelKit } from './site-layout-model-kit';
import type { ChargerSlot } from './regions/generic/site-layout-model-charger-parts';
import { roundedRect } from './regions/generic/site-layout-model-charger-parts';
import { frontProfileG, type Vec3 } from './site-layout-model-kit';

/**
 * ubitricity Heinz lamppost charger, 27 kg, on street lights (ubitricity
 * data sheet,
 * https://ubitricity.com/wp-content/uploads/2404_ubitricity_Datenblatt_Laternenlader_Heinz_CPO_DE.pdf);
 * the Chelsea needs a column with more than 110 mm inside at the base and
 * 67 mm in the shaft (https://ubitricity.com/wp-content/uploads/DS_ubitricity_Chelsea_Lamppost_Charger_2301_EN.pdf);
 * the column's door and wiring decide if it can take one (Energy Saving
 * Trust, https://energysavingtrust.org.uk/advice/lamp-column-charging).
 * Derived (no source gives these): a 6 m column, 140 mm across at the base
 * (110 mm inside plus the wall and door frame) tapering to 76 mm (67 mm
 * inside plus the wall); the unit 300 x 160 x 110 mm, its socket at 0.95 m
 * and RFID pad at 1.12 m, inside the 0.38 to 1.22 m reach range of the 2010
 * ADA Standards 308.2; the bracket arm 1.0 m and the luminaire 600 x 250 x
 * 90 mm.
 */
export const LAMPPOST_CHARGER = {
  heightM: 6,
  baseRadiusM: 0.07,
  topRadiusM: 0.038,
  door: { bottomM: 0.45, heightM: 0.5, widthM: 0.09 },
  unit: { widthM: 0.16, heightM: 0.3, depthM: 0.11, bottomM: 0.82 },
  socketYM: 0.95,
  rfidYM: 1.12,
  lightYM: 1.07,
  arm: { lengthM: 1.0, riseM: 0.25 },
  head: { lengthM: 0.6, widthM: 0.25, heightM: 0.09 },
} as const;

/** The column's radius at height `y`. */
function radiusAt(y: number): number {
  const l = LAMPPOST_CHARGER;
  return l.baseRadiusM + (l.topRadiusM - l.baseRadiusM) * (y / l.heightM);
}

/** The unit's front face (z) in the column frame. */
export function lamppostUnitFrontZ(): number {
  const l = LAMPPOST_CHARGER;
  return radiusAt(l.unit.bottomM) + l.unit.depthM;
}

/** Where the socket outlet sits on the unit front. */
export function lamppostSocketAt(): Vec3 {
  return [0, LAMPPOST_CHARGER.socketYM, lamppostUnitFrontZ() + 0.002];
}

/** Where the RFID pad sits on the unit front. */
export function lamppostRfidAt(): Vec3 {
  return [0, LAMPPOST_CHARGER.rfidYM, lamppostUnitFrontZ() + 0.006];
}

/** Where the status light strip sits on the unit front. */
export function lamppostLightAt(): Vec3 {
  return [0, LAMPPOST_CHARGER.lightYM, lamppostUnitFrontZ() + 0.004];
}

export function createLamppostChargerKit(): ModelKit<ChargerSlot> {
  const l = LAMPPOST_CHARGER;
  const p = new ModelParts<ChargerSlot>();
  // The column: a lathe, flared at the foot, tapering to the top.
  p.add(
    'metal',
    latheG(
      [
        [0, 0],
        [l.baseRadiusM + 0.02, 0],
        [l.baseRadiusM + 0.02, 0.04],
        [l.baseRadiusM, 0.08],
        [radiusAt(l.heightM), l.heightM],
        [0, l.heightM + 0.01],
      ],
      18,
    ),
  );
  // The base service door on the back, its frame proud of the column.
  const d = l.door;
  p.add('trim', boxG(d.widthM, d.heightM, 0.01), {
    at: [0, d.bottomM + d.heightM / 2, -radiusAt(d.bottomM) - 0.002],
  });
  // The bracket arm rising out to the luminaire.
  const top = l.heightM - 0.05;
  const len = Math.hypot(l.arm.lengthM, l.arm.riseM);
  p.add('metal', cylG(0.025, 0.03, len, 10), {
    at: [0, top + l.arm.riseM / 2, l.arm.lengthM / 2],
    rot: [Math.atan2(l.arm.lengthM, l.arm.riseM), 0, 0],
  });
  const h = l.head;
  p.add('trim', roundBoxG(h.widthM, h.heightM, h.lengthM, 0.03), {
    at: [0, top + l.arm.riseM, l.arm.lengthM + h.lengthM / 2 - 0.08],
  });
  p.add('glass', boxG(h.widthM - 0.05, 0.01, h.lengthM - 0.1), {
    at: [0, top + l.arm.riseM - h.heightM / 2 - 0.004, l.arm.lengthM + h.lengthM / 2 - 0.08],
  });
  // The charging unit on its two straps, its front plate in the AC color.
  const u = l.unit;
  const back = radiusAt(u.bottomM);
  const unitMid = u.bottomM + u.heightM / 2;
  p.add('shell', roundBoxG(u.widthM, u.heightM, u.depthM, 0.02), {
    at: [0, unitMid, back + u.depthM / 2],
  });
  p.add('accent', frontProfileG(roundedRect(u.widthM - 0.03, u.heightM - 0.05, 0.015), 0.004), {
    at: [0, unitMid, back + u.depthM + 0.001],
  });
  for (const y of [u.bottomM + 0.04, u.bottomM + u.heightM - 0.04]) {
    p.add('metal', cylG(radiusAt(y) + 0.004, radiusAt(y) + 0.004, 0.02, 18, true), {
      at: [0, y, 0],
    });
  }
  // The light strip window above the socket.
  p.add('trim', frontProfileG(roundedRect(0.1, 0.022, 0.01), 0.004), { at: lamppostLightAt() });
  p.add('light', frontProfileG(roundedRect(0.085, 0.01, 0.005), 0.003), {
    at: [0, l.lightYM, lamppostUnitFrontZ() + 0.007],
  });
  return p.kit();
}

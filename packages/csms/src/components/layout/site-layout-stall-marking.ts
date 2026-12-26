// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The ground marking of charging stalls by site region, without three.js:
// which stalls hold an EVSE, and whether they get a colored fill and the EV
// pictogram. German private lots: RAL 6018 green with the white pictogram,
// a German street: the pictogram only (`RegionProfile.groundMarking`).

import { freeSpotRects, type FreeSpotType, type SiteType } from '@evtivity/lib/site-layout';
import type { SiteRegion } from '@evtivity/lib/site-region';
import { regionProfile, type RegionPanelSize } from './regions';
import { bayToWorld, bayTurn, isSpot, spotRect, type Box, type Lot } from './site-layout-grid';
import type { SceneStation } from './site-layout-scene-types';

export interface StallMarkingStyle {
  /** The stall's fill color (a CSS color); null: the paving shows, the pictogram only. */
  fill: string | null;
  /** The EV pictogram, width across the stall by height along it. */
  pictogram: RegionPanelSize;
}

/** A charging stall from line center to line center, turned so its pictogram reads from the aisle. */
export interface StallMarking extends Box {
  /** Turn about the vertical axis: 0 reads from +z (the aisle of an unturned row), Math.PI from -z. */
  turn: number;
}

export type MarkedStation = Pick<SceneStation, 'bay'> &
  Partial<Pick<SceneStation, 'free' | 'stalls' | 'shiftX'>>;

/**
 * The marking of a charging stall on a site type in a region; null: white
 * lines only. A depot is a private yard with no public charging stalls, so
 * no source asks for a marking there.
 */
export function stallMarkingStyle(
  region: SiteRegion,
  siteType: SiteType,
): StallMarkingStyle | null {
  const profile = regionProfile(region);
  if (profile.groundMarking === 'none' || profile.stallPictogram == null) return null;
  if (siteType === 'depot') return null;
  if (siteType === 'curbside') return { fill: null, pictogram: profile.stallPictogram };
  return { fill: profile.stallGreen, pictogram: profile.stallPictogram };
}

/**
 * The charging stalls of a parking lot, an office or retail row or a street,
 * in lot meters: every stall a station serves (`SceneStation.stalls`, else its
 * own spot), each once. A custom site or depot station marks its own spots in
 * its own frame (`freeChargingStalls`); a station off the layout has none.
 */
export function chargingStalls(lot: Lot, stations: readonly MarkedStation[]): StallMarking[] {
  const marks: StallMarking[] = [];
  const seen = new Set<string>();
  const add = (box: Box, turn: number): void => {
    const key = [box.minX, box.maxX, box.minZ, box.maxZ].map((v) => v.toFixed(3)).join(',');
    if (seen.has(key)) return;
    seen.add(key);
    marks.push({ ...box, turn });
  };
  for (const s of stations) {
    if (s.free != null || !isSpot(s.bay, lot)) continue;
    const turn = bayTurn(s.bay, lot);
    const spot = spotRect(s.bay, lot);
    if (s.stalls == null) {
      add(spot, turn);
      continue;
    }
    // A turned station's own x runs against the lot's.
    const sign = turn === 0 ? 1 : -1;
    const charger = bayToWorld(s.bay, lot).x + (s.shiftX ?? 0);
    for (const stall of s.stalls) {
      const cx = charger + sign * stall.x;
      add(
        {
          minX: cx - stall.width / 2,
          maxX: cx + stall.width / 2,
          minZ: spot.minZ,
          maxZ: spot.maxZ,
        },
        turn,
      );
    }
  }
  return marks;
}

/**
 * The charging stalls of a custom site station in its own frame: its car
 * spots (the car's nose toward the charger, so the pictogram reads from +z).
 * Bus bays and truck lanes get none.
 */
export function freeChargingStalls(spots: number, spotType: FreeSpotType): StallMarking[] {
  if (spotType !== 'car') return [];
  return freeSpotRects(spots, spotType).map((r) => ({
    minX: r.minX,
    maxX: r.maxX,
    minZ: r.minZ,
    maxZ: r.maxZ,
    turn: 0,
  }));
}

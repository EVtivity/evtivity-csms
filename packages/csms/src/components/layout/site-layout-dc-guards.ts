// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The guard of a DC dispenser behind the stall head line (Germany and the EU)
// and where its parts stand in the station's own frame. Pure.

import type { GroundPost } from './site-layout-cable-surface';
import { DC_BOLLARD, DC_BOLLARD_CLEARANCE } from './site-layout-dc-bollards';
import { EQUIPMENT_BOLLARD } from './site-layout-links';
import { CHARGER_BEHIND_STALL_HEAD_M, SPLIT_SYSTEM } from '@evtivity/lib/site-layout';
import { DC_DISPENSER } from './regions/generic/site-layout-model-dc-dispenser';
import { BOW_GUARD, BOW_GUARD_LEG_X } from './regions/de/site-layout-model-bow-guard';

/** The narrowest passage to a charger, CIAG 1.0 (03.2023) 5.2.1 and 5.2.5.3: 0.90 m. */
export const DC_BOW_PASSAGE_MIN_M = 0.9;

/** The guard kind of a region (`RegionProfile.guard`). */
export type DcGuardKind = 'pipe-bollard' | 'u-bow';

/**
 * How far behind the stall head line (the curb face) the stall side face of a
 * guard stands. Derived, no source gives it: clear of the curb's rounded edge,
 * so a bumper overhanging the curb meets the guard, never the charger.
 */
export const GUARD_BEHIND_CURB_M = 0.11;

/** A DC cabinet a guard stands beside: its half width and how far its idle cables reach out to each side. */
export interface DcCabinetSides {
  halfWidthM: number;
  /**
   * The farthest point of a holstered handle or an idle cable turn from the
   * cabinet's center line, below the guard's top: measured off the drawn
   * routes (`dcHolsterCable`, `satelliteHolsterCable`) for every connector
   * kind and holster layout, checked by the region curbs test.
   */
  sideReachM: number;
}

/** The standard DC dispenser and the split system satellite (`dcGuardParts`). */
export const DC_CABINET_SIDES = {
  dispenser: { halfWidthM: DC_DISPENSER.widthM / 2, sideReachM: 0.92 },
  satellite: { halfWidthM: SPLIT_SYSTEM.dispenser.widthM / 2, sideReachM: 0.63 },
} as const satisfies Record<string, DcCabinetSides>;

/** A guard's gap to the cable turns on the cabinet's side (derived, no source sets it). */
const GUARD_CABLE_GAP_M = 0.05;

/**
 * How far from a cabinet's center line a guard's inner face stands: 310 mm
 * beside the cabinet, as ABB's "approved bollard location B"
 * (`DC_BOLLARD_CLEARANCE`), or just past its idle cable turns where they
 * reach farther.
 */
export function guardInnerX(c: DcCabinetSides): number {
  return Math.max(c.halfWidthM + DC_BOLLARD_CLEARANCE.sideM, c.sideReachM + GUARD_CABLE_GAP_M);
}

/**
 * The two U-bows beside a DC cabinet behind the stall head: each bow runs along the stall
 * direction beside the cabinet
 * (`guardInnerX`), its stall side leg just behind the curb and its
 * far leg behind the cabinet's back. The front stays open: guards must not
 * limit the reach to the charger (CIAG 1.0, 03.2023, 5.2.5.1), which keeps
 * the 1.50 m movement area in front of its controls (5.2.1) and a passage of
 * at least 0.90 m between the bows (5.2.1, 5.2.5.3). `dx` is each bow's
 * center line from the cabinet center, `frontZ` and `backZ` its legs'
 * centers in the station frame (the stall toward +z).
 */
export function dcBowGuards(c: DcCabinetSides): {
  dx: number;
  frontZ: number;
  backZ: number;
  centerZ: number;
} {
  const r = BOW_GUARD.tubeDiameterM / 2;
  const frontZ = CHARGER_BEHIND_STALL_HEAD_M - GUARD_BEHIND_CURB_M - r;
  return {
    dx: guardInnerX(c) + r,
    frontZ,
    backZ: frontZ - 2 * BOW_GUARD_LEG_X,
    centerZ: frontZ - BOW_GUARD_LEG_X,
  };
}

/**
 * The pipe bollards of a region whose guard is a bollard, beside a DC cabinet
 * behind the stall head: beside it (`guardInnerX`), their stall side face
 * `GUARD_BEHIND_CURB_M` behind the curb.
 */
export function dcCurbBollards(c: DcCabinetSides): { dx: number; z: number } {
  return {
    dx: guardInnerX(c) + EQUIPMENT_BOLLARD.radiusM,
    z: CHARGER_BEHIND_STALL_HEAD_M - GUARD_BEHIND_CURB_M - EQUIPMENT_BOLLARD.radiusM,
  };
}

/** A rectangle on the ground in the station frame (x across, z along the stall). */
export interface GuardRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * The pipe bollards in front of each split system satellite in the head of
 * its stall (US): 0.45 m to each side of it, 0.5 m in front of its center.
 */
export const SATELLITE_STALL_BOLLARDS = { dx: 0.45, z: 0.5 } as const;

/** One guard part beside a DC charger: a U-bow along the stall, or a pipe bollard. */
export type DcGuardPart =
  | { kind: 'bow'; x: number; z: number }
  | { kind: 'bollard'; x: number; z: number };

/**
 * The guard parts of a standard DC charger in the station frame: its
 * dispenser, or each split satellite at its x (`dispensers`). In a stall head
 * (`behind` null, the US) the pipe bollards in the stall; behind the stall
 * head the region's guard (`behind`, `dcBowGuards` or `dcCurbBollards`).
 */
export function dcGuardParts(
  dispensers: readonly number[] | null | undefined,
  behind: DcGuardKind | null,
): DcGuardPart[] {
  const split = dispensers != null && dispensers.length > 1;
  const cabinets = split ? dispensers : [0];
  const cabinet = split ? DC_CABINET_SIDES.satellite : DC_CABINET_SIDES.dispenser;
  return cabinets.flatMap((cx): DcGuardPart[] => {
    if (behind === 'u-bow') {
      const b = dcBowGuards(cabinet);
      return [cx - b.dx, cx + b.dx].map((x) => ({ kind: 'bow', x, z: b.centerZ }));
    }
    if (behind === 'pipe-bollard') {
      const b = dcCurbBollards(cabinet);
      return [cx - b.dx, cx + b.dx].map((x) => ({ kind: 'bollard', x, z: b.z }));
    }
    if (split) {
      const b = SATELLITE_STALL_BOLLARDS;
      return [cx - b.dx, cx + b.dx].map((x) => ({ kind: 'bollard', x, z: b.z }));
    }
    return [-DC_BOLLARD.x, DC_BOLLARD.x].map((x) => ({ kind: 'bollard', x, z: DC_BOLLARD.z }));
  });
}

/** The ground footprint of a guard part (a bow's legs and rail seen from above, a bollard's square). */
export function guardPartFootprint(p: DcGuardPart): GuardRect {
  const r = p.kind === 'bow' ? BOW_GUARD.tubeDiameterM / 2 : EQUIPMENT_BOLLARD.radiusM;
  const halfZ = p.kind === 'bow' ? BOW_GUARD_LEG_X + r : r;
  return { minX: p.x - r, maxX: p.x + r, minZ: p.z - halfZ, maxZ: p.z + halfZ };
}

/**
 * A guard part as posts a charging cable must not pass through
 * (`cableBlocked`): a bollard, or a bow's two legs. A cable may lie on the
 * ground under a bow's top rail, between its legs, as a real one does.
 */
export function guardPartPosts(p: DcGuardPart): GroundPost[] {
  if (p.kind === 'bollard') {
    return [
      { x: p.x, z: p.z, radiusM: EQUIPMENT_BOLLARD.radiusM, heightM: EQUIPMENT_BOLLARD.heightM },
    ];
  }
  const r = BOW_GUARD.tubeDiameterM / 2;
  return [-BOW_GUARD_LEG_X, BOW_GUARD_LEG_X].map((dz) => ({
    x: p.x,
    z: p.z + dz,
    radiusM: r,
    heightM: BOW_GUARD.heightM,
  }));
}

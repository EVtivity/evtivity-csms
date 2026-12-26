// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The designed floor of the 3D site scene (site layout designer proof of
// concept): each element of `layout.designed` built by its builder
// (`designer/builders.ts`) and added to the site group, then the region's
// ground marking on each space that holds an EVSE. It holds no geometry of
// its own.

import * as THREE from 'three';
import { buildElement, type BuilderScene } from './designer/builders';
import { openedCurb } from './designer/curb-openings';
import type { ElementOf } from '@evtivity/lib/site-layout-design';
import { bayToWorld } from './site-layout-grid';
import { stallMarkingStyle } from './site-layout-stall-marking';
import type { SceneSlice } from './site-layout-scene-context';
import type { Palette } from './site-layout-scene-types';

// The builders read their own members (`BuilderScene`); this module reads the
// layout, the site group and the marking mesh of the ground.
type DesignedCtx = SceneSlice<'layout' | 'site' | 'stallMarkingMesh', 'buildDesigned'> &
  Readonly<BuilderScene>;

/** Just over the paving of a designed space (0.012 m), as the lot's marking. */
const MARKING_Y = 0.016;

export function installDesigned(scn: DesignedCtx): void {
  // The region's marking (Germany: RAL 6018 green with the white EV pictogram)
  // on every car space that holds an EVSE, its pictogram read from the aisle:
  // the end of the space away from its charger (`stallMarkingStyle`).
  function addChargingMarkings(palette: Palette): void {
    const designed = scn.layout.designed;
    const style = stallMarkingStyle(scn.layout.region, scn.layout.lot.siteType);
    if (designed?.chargingSpaces == null || style == null) return;
    const textures = new Map<string, THREE.CanvasTexture>();
    const stations = new Map(scn.layout.stations.map((s) => [s.id, s]));
    const done = new Set<string>();
    for (const { spaceId, stationId } of designed.chargingSpaces) {
      if (done.has(spaceId)) continue;
      const e = designed.elements.find((x) => x.id === spaceId);
      const stall = e?.kind === 'parking_space' && e.stallAngle === 90;
      if (e == null || (!stall && e.kind !== 'accessible_space')) continue;
      done.add(spaceId);
      const g = e.geometry;
      // An accessible space marks its vehicle space only, never the hatched movement area.
      const aisle =
        e.kind === 'accessible_space'
          ? Math.min(scn.layout.lot.dims.accessibleAisleM, g.widthM / 2)
          : 0;
      const right = e.kind === 'accessible_space' && e.aisleSide === 'right';
      const minX = -g.widthM / 2 + (right ? 0 : aisle);
      const maxX = g.widthM / 2 - (right ? aisle : 0);
      const s = stations.get(stationId);
      const at = s == null ? null : s.free != null ? s.free : bayToWorld(s.bay, scn.layout.lot);
      // The charger in the space's own frame (the group turns by -angleDeg).
      const a = (g.angleDeg * Math.PI) / 180;
      const dx = (at?.x ?? g.center.x) - g.center.x;
      const dz = (at?.z ?? g.center.z) - g.center.z;
      const localZ = -dx * Math.sin(a) + dz * Math.cos(a);
      const group = new THREE.Group();
      group.position.set(g.center.x, 0, g.center.z);
      group.rotation.y = -a;
      group.add(
        scn.stallMarkingMesh(
          {
            minX,
            maxX,
            minZ: -g.depthM / 2,
            maxZ: g.depthM / 2,
            // 0 reads from +z: the charger at -z, the aisle at +z.
            turn: localZ < 0 ? 0 : Math.PI,
          },
          style,
          palette.paint,
          MARKING_Y,
          textures,
        ),
      );
      scn.site.add(group);
    }
  }

  /** A curb with the openings of the lanes that cross it (`openedCurb`). */
  function buildCurb(e: ElementOf<'curb'>, palette: Palette): THREE.Group {
    const group = new THREE.Group();
    group.userData['designElementId'] = e.id;
    for (const points of openedCurb(e, scn.layout.designed?.elements ?? [])) {
      const piece = buildElement(scn, { ...e, geometry: { ...e.geometry, points } }, palette);
      if (piece != null) group.add(piece);
    }
    return group;
  }

  function buildDesigned(palette: Palette): void {
    for (const e of scn.layout.designed?.elements ?? []) {
      const group = e.kind === 'curb' ? buildCurb(e, palette) : buildElement(scn, e, palette);
      if (group != null) scn.site.add(group);
    }
    addChargingMarkings(palette);
  }
  scn.buildDesigned = buildDesigned;
}

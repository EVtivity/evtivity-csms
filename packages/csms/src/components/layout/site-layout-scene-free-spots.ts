// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Custom site spots of the 3D site scene.

import {
  FREE_LAYOUT,
  freeSpotRects,
  freeSpotTypeOf,
  freeSpotsExtent,
} from '@evtivity/lib/site-layout';
import * as THREE from 'three';
import { regionProfile } from './regions';
import { freeChargingStalls, stallMarkingStyle } from './site-layout-stall-marking';

import type { SceneSlice } from './site-layout-scene-context';
import { type Palette, type SceneStation } from './site-layout-scene-types';

type FreeSpotsCtx = SceneSlice<
  'M' | 'box' | 'layout' | 'pipeBollard' | 'stallMarkingMesh' | 'track',
  'addFreeSpots' | 'arrowGeometry'
>;

export function installFreeSpots(scn: FreeSpotsCtx): void {
  // The spots of a station on a custom site, in its own frame (`freeSpotRects`):
  // a paved apron under the charger and its spots with a curb around it, and
  // the markings. Car spots and bus bays: a painted line on each side of each
  // spot. Truck pull-through lanes: no curb across the lane ends (trucks drive
  // through), a solid line along each lane edge, an entry and an exit arrow,
  // and a raised island under each dispenser with a bollard at each end.
  function addFreeSpots(g: THREE.Group, s: SceneStation, palette: Palette): void {
    // A depot paints every bay and lane on its yard, taken or not (buildDepotYard).
    if (scn.layout.lot.depot != null) return;
    const spotType = freeSpotTypeOf(s.free);
    const e = freeSpotsExtent(s.spots ?? 1, spotType);
    const rects = freeSpotRects(s.spots ?? 1, spotType);
    const truck = spotType === 'truck_pull_through';
    const apron = FREE_LAYOUT.apronM;
    const behind = truck ? 0 : 0.9;
    const left = e.minX - apron;
    const right = e.maxX + apron;
    const w = right - left;
    const cx = (left + right) / 2;
    const front = Math.min(e.front, -behind) - apron;
    const back = e.back + apron;
    const paving = new THREE.Mesh(
      scn.track(new THREE.BoxGeometry(w, 0.03, back - front)),
      scn.M(palette.asphalt, { roughness: 0.95, metalness: 0, surface: 'asphalt' }),
    );
    paving.position.set(cx, 0.015, (front + back) / 2);
    paving.receiveShadow = true;
    g.add(paving);
    const edge = scn.M(palette.curb, { roughness: 0.9, surface: 'concrete' });
    const curbs: Array<readonly [number, number, number, number]> = [
      [cx, front, w + 0.1, 0.1],
      [cx, back, w + 0.1, 0.1],
    ];
    if (!truck) {
      curbs.push([left, (front + back) / 2, 0.1, back - front]);
      curbs.push([right, (front + back) / 2, 0.1, back - front]);
    }
    for (const [x, z, bw, bd] of curbs) {
      const strip = scn.box(bw, 0.07, bd, edge);
      strip.position.set(x, 0.035, z);
      g.add(strip);
    }
    const paint = scn.M(palette.paint, { roughness: 0.7, metalness: 0, surface: 'asphalt' });
    const { lineWidthM } = regionProfile(scn.layout.region);
    if (!truck) {
      const lineLength = e.back - e.front - 0.3;
      const xs = new Set<number>();
      for (const r of rects) {
        xs.add(Math.round(r.minX * 100) / 100);
        xs.add(Math.round(r.maxX * 100) / 100);
      }
      for (const x of xs) {
        const line = new THREE.Mesh(
          scn.track(new THREE.BoxGeometry(lineWidthM, 0.006, lineLength)),
          paint,
        );
        line.position.set(x, 0.034, e.front + 0.15 + lineLength / 2);
        g.add(line);
      }
      // The ground marking of its car spots by the site's region, just over the paving.
      const style = stallMarkingStyle(scn.layout.region, 'custom');
      if (style != null) {
        const textures = new Map<string, THREE.CanvasTexture>();
        for (const mark of freeChargingStalls(s.spots ?? 1, spotType)) {
          g.add(scn.stallMarkingMesh(mark, style, palette.paint, 0.032, textures));
        }
      }
      return;
    }
    const concrete = scn.M(palette.concrete, { roughness: 0.95, surface: 'concrete' });
    const arrow = arrowGeometry();
    for (const r of rects) {
      for (const z of [r.minZ + 0.1, r.maxZ - 0.1]) {
        const line = new THREE.Mesh(
          scn.track(new THREE.BoxGeometry(r.maxX - r.minX - 0.4, 0.006, 0.12)),
          paint,
        );
        line.position.set((r.minX + r.maxX) / 2, 0.034, z);
        g.add(line);
      }
      // Entry and exit arrows, pointing the way the trucks drive (+x).
      for (const x of [r.minX + 3.5, r.maxX - 2.2]) {
        const mark = new THREE.Mesh(arrow, paint);
        mark.rotation.x = -Math.PI / 2;
        mark.position.set(x, 0.034, (r.minZ + r.maxZ) / 2);
        g.add(mark);
      }
      // The raised island the dispenser stands on, a bollard at each end.
      const islandLength = 7;
      const island = scn.box(islandLength, 0.15, FREE_LAYOUT.truckIslandM - 0.3, concrete);
      island.position.set(r.chargerX - 1, 0.075, r.chargerZ);
      g.add(island);
      for (const bx of [
        r.chargerX - 1 - islandLength / 2 + 0.3,
        r.chargerX - 1 + islandLength / 2 - 0.3,
      ]) {
        g.add(scn.pipeBollard(bx, r.chargerZ, undefined, 0.15));
      }
    }
  }
  scn.addFreeSpots = addFreeSpots;

  // A lane arrow painted on the ground: 3 m long, pointing +x (flat in x, y).
  let laneArrow: THREE.BufferGeometry | null = null;
  function arrowGeometry(): THREE.BufferGeometry {
    if (laneArrow != null) return laneArrow;
    const a = new THREE.Shape();
    a.moveTo(-1.5, -0.15);
    a.lineTo(0.5, -0.15);
    a.lineTo(0.5, -0.5);
    a.lineTo(1.5, 0);
    a.lineTo(0.5, 0.5);
    a.lineTo(0.5, 0.15);
    a.lineTo(-1.5, 0.15);
    a.lineTo(-1.5, -0.15);
    laneArrow = scn.track(new THREE.ShapeGeometry(a));
    return laneArrow;
  }
  scn.arrowGeometry = arrowGeometry;
}

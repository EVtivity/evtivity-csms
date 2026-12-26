// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Solar canopies of the 3D site scene.

import { type FreePlacement } from '@evtivity/lib/site-layout';
import * as THREE from 'three';
import { SCENE_COLORS } from './site-layout-colors';
import { rowFrontZ } from './site-layout-grid';
import {
  carportFrame,
  clearRowCarport,
  freeCanopyColumns,
  freeCanopyPiers,
  rowCarportPiers,
  type PierCircle,
  type CarportFrame,
  type RowCarport,
} from './site-layout-solar';

import { carportSteelParts } from './regions/generic/site-layout-model-solar-frame';
import {
  createSolarModuleKit,
  SOLAR_MODULE,
} from './regions/generic/site-layout-model-solar-module';
import { createSolarPierKit } from './regions/generic/site-layout-model-solar-pier';
import type { SceneSlice } from './site-layout-scene-context';
import { type Palette } from './site-layout-scene-types';

/** Between two modules: the mid clamps of a rail mounted roof hold them 20 mm apart (typical). */
const MODULE_GAP_M = 0.02;

type SolarCtx = SceneSlice<
  'M' | 'layout' | 'modelKit' | 'modelOf' | 'poseOf' | 'track',
  | 'buildFreeSolarCanopy'
  | 'buildSolarCanopy'
  | 'rowCenterZ'
  | 'solarPierCircles'
  | 'solarRowCarport'
>;

export function installSolar(scn: SolarCtx): void {
  // A solar carport canopy (site-layout-solar.ts): a single cantilever over
  // one row or a double cantilever "T" over an island's two rows, of
  // galvanized steel. Concrete piers rise above the paving as the columns'
  // bollards, each with a base plate and a W-shape column; a tapered girder
  // on top of each column runs across the stalls, C-channel purlins run
  // along the row on top of the girders, and the module plane rests on the
  // purlins, rising from the column line at the canopy tilt. Built in the
  // canopy frame: x along the row, z = u across it, y up.
  function buildCarport(frame: CarportFrame, palette: Palette): THREE.Group {
    const g = new THREE.Group();
    const steel = scn.M(SCENE_COLORS.galvanizedSteel, { roughness: 0.5, metalness: 0.5 });
    const pierKit = scn.modelKit('solar-pier', () => createSolarPierKit());
    const pierMaterials = {
      concrete: scn.M(palette.concrete, { roughness: 0.9, metalness: 0, surface: 'concrete' }),
      grout: scn.M(palette.curb, { roughness: 0.95, metalness: 0 }),
      metal: steel,
    };
    for (const x of frame.columnXs) {
      const pier = scn.modelOf(pierKit, 'solar-pier', pierMaterials);
      pier.position.set(x, 0, frame.columnU);
      g.add(pier);
    }
    // The steel frame, one mesh.
    const frameKit = carportSteelParts(frame).kit();
    for (const geometry of frameKit.geometries) scn.track(geometry);
    g.add(scn.modelOf(frameKit, 'solar-frame', { steel }));

    // The modules: portrait, up the slope, as many of the real size as fill the canopy.
    const length = frame.maxX - frame.minX;
    const slant = frame.depthM / Math.cos(frame.tiltRad);
    const cols = Math.max(1, Math.round(length / (SOLAR_MODULE.widthM + MODULE_GAP_M)));
    const rows = frame.moduleRows;
    const [pitchX, pitchZ] = [length / cols, slant / rows];
    const [w, l] = [pitchX - MODULE_GAP_M, pitchZ - MODULE_GAP_M];
    const kit = scn.modelKit(`solar-module:${l.toFixed(3)}:${w.toFixed(3)}`, () =>
      createSolarModuleKit(l, w),
    );
    const module = scn.modelOf(kit, 'solar-modules', {
      frame: scn.M(palette.solarFrame, { roughness: 0.35, metalness: 0.7 }),
      // Cells under textured glass: near black blue with a clear sky reflection.
      cell: scn.M(palette.solarCell, { roughness: 0.12, metalness: 0.25 }),
      grid: scn.M(palette.solarFrame, { roughness: 0.3, metalness: 0.2 }),
      back: scn.M(palette.signPlate, { roughness: 0.6, metalness: 0 }),
      box: scn.M(SCENE_COLORS.dark1, { roughness: 0.6 }),
    });
    // One draw call per part of all modules.
    const roof = new THREE.Group();
    roof.userData['model'] = 'solar-modules';
    const at = new THREE.Matrix4();
    for (const part of module.children) {
      if (!(part instanceof THREE.Mesh)) continue;
      const all = scn.track(
        new THREE.InstancedMesh(
          part.geometry as THREE.BufferGeometry,
          part.material as THREE.Material,
          cols * rows,
        ),
      );
      for (let c2 = 0; c2 < cols; c2 += 1) {
        for (let r = 0; r < rows; r += 1) {
          at.makeTranslation(-length / 2 + (c2 + 0.5) * pitchX, 0, -slant / 2 + (r + 0.5) * pitchZ);
          all.setMatrixAt(c2 * rows + r, at);
        }
      }
      // The laminate alone throws the shadow of a module.
      all.castShadow = part.name === 'back';
      all.receiveShadow = part.name !== 'grid';
      all.name = part.name;
      roof.add(all);
    }
    roof.rotation.x = -frame.tiltRad;
    roof.position.set(
      (frame.minX + frame.maxX) / 2,
      frame.moduleBottomAt(frame.depthM / 2),
      frame.depthM / 2,
    );
    g.add(roof);
    return g;
  }

  // The columns of a free-standing canopy along its back long side, clear of the stations under it.
  function freeCanopyColumnXs(free: FreePlacement & { lengthM: number; depthM: number }): number[] {
    return freeCanopyColumns(free, scn.layout.stations);
  }

  // A solar carport canopy standing freely (custom site): the columns along
  // its back long side, clear of the stations under it, the canopy over its
  // full size, turned by its turn.
  function buildFreeSolarCanopy(
    free: FreePlacement & { lengthM: number; depthM: number },
    palette: Palette,
  ): THREE.Group {
    const g = new THREE.Group();
    const frame = carportFrame(
      -free.lengthM / 2,
      free.lengthM / 2,
      free.depthM,
      freeCanopyColumnXs(free),
    );
    const carport = buildCarport(frame, palette);
    carport.position.z = -free.depthM / 2;
    g.add(carport);
    g.position.set(free.x, 0, free.z);
    g.rotation.y = (-free.rotationDeg * Math.PI) / 180;
    return g;
  }
  scn.buildFreeSolarCanopy = buildFreeSolarCanopy;

  // The middle of a row of spots across the rows (lot z).
  function rowCenterZ(row: number): number {
    return rowFrontZ(row, scn.layout.lot) + scn.layout.lot.spotD / 2;
  }
  scn.rowCenterZ = rowCenterZ;

  // The canopy over a row of spots (`clearRowCarport`), clear of the chargers
  // on the line between two spots and of the accessible space on its stall
  // lines: a single cantilever, or a double cantilever over both rows of an island.
  function solarRowCarport(row: number): RowCarport {
    const paired = scn.layout.stations
      .filter((s) => s.free == null && (s.stalls?.length ?? 0) >= 2)
      .map((s) => ({ row: s.bay.row, point: scn.poseOf(s).point }));
    return clearRowCarport(row, scn.layout.lot, paired, scn.layout.accessible);
  }
  scn.solarRowCarport = solarRowCarport;

  // Every carport pier of the site in lot meters: the row canopies' and the
  // free-standing canopies' (the sign posts keep clear of them).
  function solarPierCircles(): PierCircle[] {
    const out: PierCircle[] = [];
    const rows = new Set<string>();
    for (const pv of scn.layout.solar) {
      if (pv.free != null) {
        out.push(...freeCanopyPiers(pv.free, freeCanopyColumnXs(pv.free)));
        continue;
      }
      const carport = solarRowCarport(pv.row);
      const key = carport.rows.join(':');
      if (rows.has(key)) continue;
      rows.add(key);
      out.push(...rowCarportPiers(carport));
    }
    return out;
  }
  scn.solarPierCircles = solarPierCircles;

  // A solar carport canopy over a row of spots: its columns at the head of
  // the stalls, on the island middle or past the lot edge, the canopy over
  // the stalls up to the drive aisle.
  function buildSolarCanopy(carport: RowCarport, palette: Palette): THREE.Group {
    const g = buildCarport(carport.frame, palette);
    g.position.z = carport.backZ;
    // u grows toward the aisle: a row whose head is at its back edge mirrors.
    g.scale.z = carport.dirZ;
    return g;
  }
  scn.buildSolarCanopy = buildSolarCanopy;
}

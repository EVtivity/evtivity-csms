// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Builds the 3D site scene from the layout and applies the selection. The stations
// that did not change stay (site-layout-scene-stations.ts); the rest is built each time.

import {
  FREE_LAYOUT,
  SPLIT_SYSTEM,
  freeFootprint,
  freeSpotTypeOf,
} from '@evtivity/lib/site-layout';
import * as THREE from 'three';
import { SCENE_COLORS } from './site-layout-colors';
import { SUN_DIRECTION } from './site-layout-daylight';
import {
  CURB_M,
  bayToWorld as bayToLot,
  buildingFramePoints,
  customSceneBox,
  groundBox,
  layoutGroundBox,
  panBox,
  pointsBox,
  rotateBox,
  sceneBox,
  type Box,
  type Point,
} from './site-layout-grid';
import { lotRaisedRects } from './site-layout-ground';
import { linkPolyline } from './site-layout-link-curve';
import {
  dryTransformerPad,
  dryTransformerSize,
} from './regions/us/site-layout-model-dry-transformer';
import { equipmentBollards, equipmentPadBox, type EquipmentGround } from './site-layout-links';
import { carportFrame, carportTopY } from './site-layout-solar';

import type { SceneSlice } from './site-layout-scene-context';
import { drawBehindModels } from './site-layout-surface';
import { mergesStations } from './site-layout-scene-merge';
import { designedFramePoints } from './designer/frame-points';
import { LINK_Y, PANELBOARD, PANEL_LABEL_Y } from './site-layout-scene-types';

/** The charge flow along a battery or solar run sits around its 0.05 m feeder tube. */
const SUPPLY_FLOW_RADIUS_M = 0.05;

type RebuildCtx = SceneSlice<
  | 'M'
  | 'addAccessibleSpace'
  | 'addStallMarkings'
  | 'batteryObjects'
  | 'beginBuild'
  | 'buildBuilding'
  | 'buildControllers'
  | 'buildDepotYard'
  | 'buildDesigned'
  | 'buildFreeSolarCanopy'
  | 'buildLink'
  | 'buildParkingRows'
  | 'buildSolarCanopy'
  | 'chargeFlowPath'
  | 'buildStreet'
  | 'chargeFlowTextures'
  | 'curbPiece'
  | 'daylight'
  | 'energyLabels'
  | 'flowTextures'
  | 'fog'
  | 'ground'
  | 'layout'
  | 'linkLabels'
  | 'linkMeshes'
  | 'lotPoint'
  | 'mergeStations'
  | 'objects'
  | 'pipeBollard'
  | 'placeStations'
  | 'poseOf'
  | 'rowCenterZ'
  | 'scene'
  | 'screenScrolls'
  | 'selected'
  | 'site'
  | 'solarObjects'
  | 'solarPierCircles'
  | 'solarRowCarport'
  | 'spotTexture'
  | 'sun'
  | 'theme'
  | 'track'
  | 'transformerObjects'
  | 'virtualSprites',
  | 'applySelection'
  | 'frameBox'
  | 'lotBox'
  | 'owner'
  | 'pan'
  | 'rebuild'
  | 'siteBox'
  | 'siteRaisedRects'
  | 'solarPiers'
>;

export function installRebuild(scn: RebuildCtx): void {
  function rebuild(): void {
    scn.flowTextures.length = 0;
    scn.chargeFlowTextures.length = 0;
    scn.linkMeshes.clear();
    scn.screenScrolls.length = 0;
    scn.transformerObjects.clear();
    scn.batteryObjects.clear();
    scn.solarObjects.clear();
    scn.energyLabels.clear();
    scn.linkLabels.clear();
    scn.virtualSprites.clear();
    scn.ground.clear();
    scn.site.clear();
    const { lot } = scn.layout;
    scn.site.rotation.y = lot.facing;
    const palette = scn.theme.dark ? SCENE_COLORS.dark : SCENE_COLORS.light;
    const t = scn.beginBuild(palette);
    // The fog and the background are the grass haze: the ground fades into
    // itself toward the horizon and fills the whole stage at any zoom and angle.
    scn.scene.background = new THREE.Color(palette.haze);
    scn.daylight.setTheme(scn.theme.dark, palette.haze);
    scn.fog.color.set(palette.haze);

    const office = lot.siteType === 'office_retail';
    const street = lot.siteType === 'curbside';
    const custom = lot.siteType === 'custom';
    const outside: Point[] = [
      ...scn.layout.transformers.map((tr) => ({ x: tr.x, z: tr.z })),
      ...scn.layout.batteries.map((b) => ({ x: b.x, z: b.z })),
      ...scn.layout.solar.flatMap((pv) =>
        pv.free != null ? [{ x: pv.free.x, z: pv.free.z }] : [],
      ),
      ...scn.layout.stations.map((s) => scn.poseOf(s).point),
      ...scn.layout.panels.map((p) => ({ x: p.x, z: p.z })),
      ...(office ? buildingFramePoints(lot) : []),
      // A designed floor frames its drawing too (a floor without stations included).
      ...designedFramePoints(scn.layout.designed?.elements ?? []),
    ];
    if (custom) {
      // No lot: the ground is the spots of every station and what stands beside them.
      const freeStations = scn.layout.stations.flatMap((s) =>
        s.free != null ? [{ placement: s.free, spots: s.spots ?? 1 }] : [],
      );
      scn.siteBox = customSceneBox(freeStations, outside);
      scn.lotBox = customSceneBox(freeStations, []);
    } else {
      scn.siteBox = sceneBox(lot, outside);
      scn.lotBox = sceneBox(
        lot,
        scn.layout.stations.map((s) => bayToLot(s.bay, lot)),
      );
    }
    scn.frameBox = rotateBox(scn.siteBox, lot.facing);
    scn.pan = panBox(scn.frameBox);

    // Grass under everything, far past the fog.
    const gb = groundBox(scn.frameBox, scn.pan);
    const grassGeometry = scn.track(new THREE.PlaneGeometry(gb.maxX - gb.minX, gb.maxZ - gb.minZ));
    grassGeometry.rotateX(-Math.PI / 2);
    // The bottom layer, behind the lot, its paint and every model at any distance.
    const grass = scn.M(palette.grass, { roughness: 1, metalness: 0, surface: 'grass' });
    drawBehindModels(grass);
    const grassMesh = new THREE.Mesh(grassGeometry, grass);
    grassMesh.position.set((gb.minX + gb.maxX) / 2, 0, (gb.minZ + gb.maxZ) / 2);
    grassMesh.receiveShadow = true;
    grassMesh.renderOrder = 1;
    scn.ground.add(grassMesh);

    if (scn.layout.designed != null) {
      // A designed floor draws its own ground in place of the generated one.
      scn.buildDesigned(palette);
    } else if (street) {
      scn.buildStreet(palette, gb);
      scn.addStallMarkings(palette);
    } else if (custom) {
      // Grass only: each station brings its own apron and spots (addFreeSpots).
    } else if (lot.depot != null) {
      scn.buildDepotYard(palette, lot.depot);
    } else {
      if (lot.siteType === 'parking_lot') {
        // Its rows, aisles and islands cover the whole lot.
        scn.buildParkingRows(palette);
        scn.addAccessibleSpace(palette);
        scn.addStallMarkings(palette);
      } else {
        // The paved row of an office or retail site with its aisle: one plane,
        // its spot tile repeated once per spot.
        const paving = scn.spotTexture(palette.asphalt, palette.paint);
        // One tile per spot and lane; the last row has no lane behind it, so the
        // tiles start at the front edge (v = 1) and end part way into a tile.
        const tileRows = lot.depth / lot.pitch;
        paving.repeat.set(lot.cols, tileRows);
        paving.offset.set(0, Math.ceil(tileRows - 1e-9) - tileRows);
        const lotGeometry = scn.track(new THREE.PlaneGeometry(lot.width, lot.depth));
        lotGeometry.rotateX(-Math.PI / 2);
        const lotMesh = new THREE.Mesh(
          lotGeometry,
          scn.M('#ffffff', { map: paving, roughness: 0.95, metalness: 0, surface: 'asphalt' }),
        );
        lotMesh.position.set(lot.width / 2, 0.012, lot.depth / 2);
        lotMesh.receiveShadow = true;
        lotMesh.frustumCulled = false;
        scn.site.add(lotMesh);
        scn.addAccessibleSpace(palette);
        scn.addStallMarkings(palette);
      }
      // The curb around the lot.
      const curb = scn.M(palette.curb, { roughness: 0.9, surface: 'concrete' });
      const c = CURB_M;
      for (const [w, d, x, z] of [
        [lot.width + 2 * c, c, lot.width / 2, -c / 2],
        [lot.width + 2 * c, c, lot.width / 2, lot.depth + c / 2],
        [c, lot.depth, -c / 2, lot.depth / 2],
        [c, lot.depth, lot.width + c / 2, lot.depth / 2],
      ] as const) {
        const strip = scn.curbPiece(w, 0.14, d, curb);
        strip.position.set(x, 0.07, z);
        scn.site.add(strip);
      }
    }

    // Shadows cover the site.
    const cx = (scn.frameBox.minX + scn.frameBox.maxX) / 2;
    const cz = (scn.frameBox.minZ + scn.frameBox.maxZ) / 2;
    scn.sun.target.position.set(cx, 0, cz);
    const [sx, sy, sz] = SUN_DIRECTION;
    scn.sun.position.set(cx + sx, sy, cz + sz);
    const extent =
      Math.max(scn.frameBox.maxX - scn.frameBox.minX, scn.frameBox.maxZ - scn.frameBox.minZ) / 2 +
      6;
    Object.assign(scn.sun.shadow.camera, {
      left: -extent,
      right: extent,
      top: extent,
      bottom: -extent,
      near: 1,
      far: 160,
    });
    scn.sun.shadow.camera.updateProjectionMatrix();

    scn.siteRaisedRects = lotRaisedRects(scn.layout.lot);
    if (office && scn.layout.designed == null) scn.buildBuilding(palette);
    // The carport piers first: a sign post moves off a pier (clearSignPostX).
    scn.solarPiers = scn.solarPierCircles();
    scn.placeStations(palette, t);
    // The Local Controllers beside the power equipment or in their host charger.
    scn.buildControllers(palette);
    // A large site draws its stations' fixed parts as a few merged meshes
    // (one per look).
    if (mergesStations(scn.layout.stations.length)) scn.mergeStations();
    for (const tr of scn.layout.transformers) {
      const g = t.transformer();
      g.position.set(tr.x, 0, tr.z);
      // A designed floor may turn a transformer (the site layout designer).
      const turn = scn.layout.designed?.turns?.[tr.id];
      if (turn != null) g.rotation.y = (-turn * Math.PI) / 180;
      g.traverse((o) => {
        o.userData['transformerId'] = tr.id;
      });
      scn.site.add(g);
      scn.transformerObjects.set(tr.id, g);
    }
    // Transformers, batteries and switchboards stand behind bollards where a
    // vehicle could hit them (equipmentBollards, EWEB ED5-1.0800): a depot
    // yard has no curb (bollards on every side facing it); a parking lot is
    // curbed (bollards on a side closer than 5 ft to it); a custom site's
    // station aprons are curbed except the open lane ends of a truck
    // pull-through. Office or retail and curbside sites show no equipment.
    const equipmentGrounds: EquipmentGround[] =
      lot.depot != null
        ? [{ box: layoutGroundBox(lot), curbed: false }]
        : lot.siteType === 'parking_lot'
          ? [{ box: layoutGroundBox(lot), curbed: true }]
          : custom
            ? scn.layout.stations.flatMap((s) => {
                if (s.free == null) return [];
                const footprint = pointsBox(
                  freeFootprint(s.free, s.spots ?? 1),
                  FREE_LAYOUT.apronM,
                );
                return footprint == null
                  ? []
                  : [{ box: footprint, curbed: freeSpotTypeOf(s.free) !== 'truck_pull_through' }];
              })
            : [];
    if (equipmentGrounds.length > 0) {
      const pad = (x: number, z: number, w: number, d: number): Box => ({
        minX: x - w / 2,
        maxX: x + w / 2,
        minZ: z - d / 2,
        maxZ: z + d / 2,
      });
      const equipmentPads: Box[] = [
        ...scn.layout.transformers.map((tr) => equipmentPadBox(tr, 'transformer')),
        ...scn.layout.batteries.map((b) => equipmentPadBox(b, 'battery')),
        ...scn.layout.panels.flatMap((p) =>
          p.model === 'wall'
            ? []
            : p.model === 'panelboard'
              ? // A quarter turn swaps the pad's sides.
                Math.abs(Math.sin(p.turn)) > 0.5
                ? [pad(p.x, p.z, PANELBOARD.padDM, PANELBOARD.padWM)]
                : [pad(p.x, p.z, PANELBOARD.padWM, PANELBOARD.padDM)]
              : p.model === 'cabinet'
                ? [
                    pad(
                      p.x,
                      p.z,
                      SPLIT_SYSTEM.cabinet.widthM + 0.4,
                      SPLIT_SYSTEM.cabinet.depthM + 0.6,
                    ),
                  ]
                : p.model === 'dry_transformer'
                  ? (() => {
                      const { w, d } = dryTransformerPad(dryTransformerSize(p.kva ?? null));
                      // A quarter turn swaps the pad's sides.
                      return Math.abs(Math.sin(p.turn)) > 0.5
                        ? [pad(p.x, p.z, d, w)]
                        : [pad(p.x, p.z, w, d)];
                    })()
                  : [pad(p.x, p.z, 2.3, 1.5)],
        ),
      ];
      for (const padBox of equipmentPads) {
        for (const p of equipmentBollards(padBox, equipmentGrounds)) {
          const post = scn.pipeBollard(p.x, p.z);
          post.traverse((o) => {
            o.raycast = () => undefined;
          });
          scn.site.add(post);
        }
      }
    }
    for (const b of scn.layout.batteries) {
      const g = t.battery();
      g.position.set(b.x, 0, b.z);
      g.traverse((o) => {
        o.userData['batteryId'] = b.id;
      });
      scn.site.add(g);
      scn.batteryObjects.set(b.id, g);
      scn.energyLabels.set(b.id, scn.lotPoint({ x: b.x, z: b.z }, 3.1));
    }
    const builtRowCanopies = new Set<string>();
    for (const pv of scn.layout.solar) {
      if (pv.free != null) {
        const g = scn.buildFreeSolarCanopy(pv.free, palette);
        g.traverse((o) => {
          o.userData['solarId'] = pv.id;
        });
        scn.site.add(g);
        scn.solarObjects.set(pv.id, g);
        const top = carportTopY(carportFrame(0, pv.free.lengthM, pv.free.depthM, []));
        scn.energyLabels.set(pv.id, scn.lotPoint({ x: pv.free.x, z: pv.free.z }, top + 0.6));
        continue;
      }
      // Both rows of an island share one double cantilever: two canopies on
      // them build it once, each keeps its label over its own row.
      const carport = scn.solarRowCarport(pv.row);
      const key = carport.rows.join(':');
      if (!builtRowCanopies.has(key)) {
        builtRowCanopies.add(key);
        const canopy = scn.buildSolarCanopy(carport, palette);
        // Its label: the canopy of the row nearest the pointer (`pickEquipment`).
        const ids = scn.layout.solar
          .filter((o) => o.free == null && scn.solarRowCarport(o.row).rows.join(':') === key)
          .map((o) => o.id);
        canopy.traverse((o) => {
          o.userData['solarRowIds'] = ids;
        });
        scn.site.add(canopy);
      }
      const top = carportTopY(carport.frame);
      const middle = scn.lotPoint({ x: lot.width / 2, z: scn.rowCenterZ(pv.row) }, top + 0.6);
      scn.energyLabels.set(pv.id, middle);
    }
    // Panels: switchboards in a row beside the transformer, AC panelboards on
    // racks beside their AC group (site-layout-links.ts).
    for (const p of scn.layout.panels) {
      const g =
        p.model === 'wall'
          ? t.wallPanelboard()
          : p.model === 'panelboard'
            ? t.panelboard()
            : p.model === 'cabinet'
              ? t.powerCabinet()
              : p.model === 'dry_transformer'
                ? t.dryTransformer(p.kva ?? null)
                : t.switchboard();
      g.position.set(p.x, 0, p.z);
      g.rotation.y = p.turn;
      g.traverse((o) => {
        o.userData['panelId'] = p.id;
      });
      scn.site.add(g);
    }
    // Links: cable runs on the ground from the transformer to the
    // switchboards, from a switchboard along its circuit's lane and row to a
    // short branch at the back of each charger.
    const nodeY = 1.0;
    for (const seg of scn.layout.links.segments) {
      const points = seg.points.map((p: Point) => scn.lotPoint(p, LINK_Y));
      const still = seg.kind === 'supply' && seg.flowing !== true;
      scn.site.add(scn.buildLink(points, seg.kind, seg.id, seg.flowId, still));
      // A battery or solar run that gives supply now: the green charge flow
      // along it, from the asset toward the equipment it feeds.
      if (seg.kind === 'supply' && seg.flowing === true) {
        const line = linkPolyline(points).map((v): [number, number, number] => [v.x, v.y, v.z]);
        scn.site.add(scn.chargeFlowPath(line, SUPPLY_FLOW_RADIUS_M));
      }
    }
    for (const label of scn.layout.links.labels) {
      const y =
        label.kind === 'station' ? 1.6 : label.kind === 'panel' ? PANEL_LABEL_Y : nodeY + 0.5;
      scn.linkLabels.set(label.id, scn.lotPoint(label.point, y));
    }
    scn.owner = null;
    applySelection();
  }
  scn.rebuild = rebuild;

  function applySelection(): void {
    for (const [id, obj] of scn.objects) {
      obj.ring.material.color.set(scn.theme.primary);
      obj.ring.material.opacity = id === scn.selected ? 0.9 : 0;
      // An unselected ring costs a draw call for nothing.
      obj.ring.visible = id === scn.selected;
    }
  }
  scn.applySelection = applySelection;
}

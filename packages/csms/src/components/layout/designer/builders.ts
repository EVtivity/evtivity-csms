// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One 3D builder per element kind of a designed floor. The ground functions
// of the generated layout are called unchanged: each builder installs their
// scene module on a context of its own, whose lot is sized to the element and
// whose `site` is the element's group (the rest comes from the scene through
// the prototype), then places and turns the group. Kinds no existing
// function draws (polygons, angled stalls, paint, slabs) are built here from
// the scene's shared materials and kits.

import * as THREE from 'three';
import { WHEEL_STOP, type DepotLayout } from '@evtivity/lib/site-layout';
import {
  BUILDING_DEPTH_M,
  BUILDING_HEIGHT_M,
  BUILDING_LEFT_M,
  BUILDING_RIGHT_M,
  FACADE_Z,
  type Lot,
} from '../site-layout-grid';
import { stationSignMount } from '../site-layout-signs';
import { regionProfile } from '../regions';
import { installGround } from '../site-layout-scene-ground';
import { installFreeSpots } from '../site-layout-scene-free-spots';
import { installSolar } from '../site-layout-scene-solar';
import type { SceneCtx } from '../site-layout-scene-context';
import { TEXTURE_PX_PER_M, type Palette } from '../site-layout-scene-types';
import {
  ANGLED_PARKING,
  KINDS,
  SPEED_BUMP,
  WALL_SIGN,
  polylineLength,
  rectCorners,
  type Geometry,
  type Point,
  type PolylineGeometry,
  type RectGeometry,
  type DesignElement,
  type ElementOf,
} from '@evtivity/lib/site-layout-design';
import { surfaceMaterial } from './surface-materials';
import { signLines } from './sign-text';
import { PERMISSIVE_GREEN, paintRoadSign } from './road-sign-faces';
import {
  ROAD_SIGNS,
  defaultSignText,
  roadSignMount,
  roadSignWords,
  type RoadSignFace,
  type RoadSignPlate,
  type RoadSignStyle,
} from '../regions/road-signs';
import { SCENE_COLORS } from '../site-layout-colors';
import { createGarageColumnKit } from '../site-layout-model-garage-column';
import { createGarageCoreKit } from '../site-layout-model-garage-core';
import {
  TREE,
  TREE_FAR_M,
  createFarTreeKit,
  createTreeKit,
  createTreeShadowKit,
  treeVariantOf,
} from '../site-layout-model-tree';
import { coarsePointer } from '../site-layout-device';
import { areasOf } from './footprints';
import { PLAN_SHAPE, type PlanShape } from './plan-symbols';
import { pickAlongLine, pickShape, unpickable } from './pick-shapes';
import { depthPerVertex, leafShadow } from '../site-layout-surface';
import { SUN_DIRECTION } from '../site-layout-daylight';
import { createLightPoleKit } from '../site-layout-model-light-pole';
import { createRoadSignKit, roadSignFacePlace } from '../site-layout-model-road-sign';
import { createBarrierGateKit } from '../site-layout-model-barrier';
import {
  SITE_WORKS,
  blockParts,
  curbParts,
  panelFenceParts,
  picketFenceParts,
  rampParts,
  speedBumpParts,
  walkwayParts,
  wallParts,
  type SiteWorksParts,
  type SiteWorksSlot,
} from '../site-layout-model-site-works';
import { ModelParts } from '../site-layout-model-kit';
import { createClearanceBarKit } from '../site-layout-model-clearance-bar';
import { MAX_STYLED_SIDE_M, buildStyledBuilding } from './building-styles';
import {
  barrierMaterials,
  buildBusWashBay,
  buildChainLinkFence,
  buildGatehouse,
  buildMaintenanceBuilding,
  buildSlidingGate,
} from './depot-builders';
import { buildBench, buildPlantingBed, buildPond } from './landscape-builders';

/** What the builders read from the scene: its kits, materials and tracked resources. */
export type BuilderScene = Pick<
  SceneCtx,
  | 'M'
  | 'box'
  | 'cylinder'
  | 'track'
  | 'shadowed'
  | 'renderer'
  | 'theme'
  | 'modelKit'
  | 'modelOf'
  | 'roundedPrism'
  | 'pipeBollard'
  | 'arrowGeometry'
  | 'templates'
  | 'layout'
  | 'poseOf'
>;

/** Just above the grass, below every model; paint a little higher than paving. */
const PAVING_Y = 0.012;
const PAINT_Y = 0.02;
/** How high an obstacle stands. */
const OBSTACLE_M = 0.93;
/** A wall sign's aluminum plate thickness (0.080 in sign blank, derived from common sign stock). */
const WALL_SIGN_PLATE_M = 0.002;
/** How far out from its wall a wall sign shows on the 2D plan, in meters. */
const PLAN_WALL_SIGN_DEPTH_M = 0.2;
/** A label lies on the ground and is drawn over everything: it can name a building too. */
const LABEL_LIFT_M = 0.06;
const LABEL_ORDER = 20;
/** The height of its letters. */
const LABEL_TEXT_M = 1.2;

/**
 * A lot of one row sized to a rectangle (the generated ground functions read
 * their sizes from it), with the real dimensions of the site's region (its
 * stall line width, accessible space and markings, `Lot.dims`).
 */
function lotFor(scn: BuilderScene, widthM: number, depthM: number, cols = 1, lane = 0): Lot {
  return {
    siteType: 'parking_lot',
    dims: scn.layout.lot.dims,
    rowLengths: [cols],
    cols,
    rows: 1,
    spotW: widthM / cols,
    spotD: depthM,
    lane,
    pitch: depthM + lane,
    width: widthM,
    depth: depthM + lane,
    facing: 0,
    mounting: 'stall',
    depot: null,
  };
}

/** A context of the scene with its own lot (and layout fields) and its own group as `site`. */
function sceneFor(
  scn: BuilderScene,
  layout: Partial<SceneCtx['layout']>,
  site: THREE.Group,
): SceneCtx {
  const own = Object.create(scn) as SceneCtx;
  own.layout = { ...scn.layout, ...layout };
  own.site = site;
  return own;
}

/** A rectangle element's group: at its center, turned like a free placement. */
function rectGroup(g: RectGeometry): THREE.Group {
  const group = new THREE.Group();
  group.position.set(g.center.x, 0, g.center.z);
  group.rotation.y = (-g.angleDeg * Math.PI) / 180;
  return group;
}

function flatPlane(
  scn: BuilderScene,
  w: number,
  d: number,
  material: THREE.Material,
  y = PAVING_Y,
): THREE.Mesh {
  const geometry = scn.track(new THREE.PlaneGeometry(w, d));
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

/** A flat outline on the ground in floor coordinates (the shape lies in x, -z). */
function flatPolygon(
  scn: BuilderScene,
  points: readonly Point[],
  material: THREE.Material,
  y = PAVING_Y,
): THREE.Mesh {
  const shape = new THREE.Shape(points.map((p) => new THREE.Vector2(p.x, -p.z)));
  const geometry = scn.track(new THREE.ShapeGeometry(shape));
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

/** An outline raised `height` above the ground. */
function raisedPolygon(
  scn: BuilderScene,
  points: readonly Point[],
  height: number,
  material: THREE.Material,
): THREE.Mesh {
  const shape = new THREE.Shape(points.map((p) => new THREE.Vector2(p.x, -p.z)));
  const geometry = scn.track(
    new THREE.ExtrudeGeometry(shape, {
      // The exposed edge rounded like a curb (`SITE_WORKS.curb`), the outline kept.
      depth: height - SITE_WORKS.curb.radiusM,
      bevelEnabled: true,
      bevelThickness: SITE_WORKS.curb.radiusM,
      bevelSize: SITE_WORKS.curb.radiusM,
      bevelOffset: -SITE_WORKS.curb.radiusM,
      bevelSegments: 3,
    }),
  );
  geometry.rotateX(-Math.PI / 2);
  return scn.shadowed(new THREE.Mesh(geometry, material));
}

/** A model of parts built for one element: its geometries go with the element. */
function ownModel<S extends string>(
  scn: BuilderScene,
  parts: ModelParts<S>,
  model: string,
  materials: Readonly<Record<S, THREE.Material>>,
): THREE.Group {
  const kit = parts.kit();
  for (const g of kit.geometries) scn.track(g);
  return scn.modelOf(kit, model, materials);
}

/**
 * The works along a line (`site-layout-model-site-works.ts`), each segment a
 * piece as long as it plus the line's width at a corner, merged into one model.
 */
function worksAlongLine(
  scn: BuilderScene,
  g: PolylineGeometry,
  model: string,
  materials: Readonly<Record<SiteWorksSlot, THREE.Material>>,
  piece: (lengthM: number) => SiteWorksParts,
): THREE.Group {
  const parts = new ModelParts<SiteWorksSlot>();
  for (let i = 1; i < g.points.length; i++) {
    const a = g.points[i - 1];
    const b = g.points[i];
    if (a == null || b == null) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length === 0) continue;
    parts.addAll(piece(length + (i < g.points.length - 1 ? g.widthM : 0)), {
      at: [(a.x + b.x) / 2, 0, (a.z + b.z) / 2],
      rot: [0, -Math.atan2(b.z - a.z, b.x - a.x), 0],
    });
  }
  return ownModel(scn, parts, model, materials);
}

/** Bare concrete works in `color` with their joints. */
function concreteWorks(
  scn: BuilderScene,
  color: string,
): Readonly<Record<SiteWorksSlot, THREE.Material>> {
  const body = scn.M(color, { roughness: 0.95, metalness: 0, surface: 'concrete' });
  return { body, cap: body, seam: seamMaterial(scn) };
}

/** The joints cut into concrete and the grooves between boards. */
function seamMaterial(scn: BuilderScene): THREE.Material {
  return scn.M(SCENE_COLORS.signPost, { roughness: 1, metalness: 0 });
}

/** A box along each segment of a line, `height` high (walls, fences, curbs, walkways). */
function alongLine(
  scn: BuilderScene,
  g: PolylineGeometry,
  height: number,
  material: THREE.Material,
  y = 0,
): THREE.Group {
  const group = new THREE.Group();
  for (let i = 1; i < g.points.length; i++) {
    const a = g.points[i - 1];
    const b = g.points[i];
    if (a == null || b == null) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length === 0) continue;
    const box = scn.box(
      length + (i < g.points.length - 1 ? g.widthM : 0),
      height,
      g.widthM,
      material,
    );
    box.position.set((a.x + b.x) / 2, y + height / 2, (a.z + b.z) / 2);
    box.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    group.add(box);
  }
  return group;
}

/** The leaves of trees and shrubs and the shade inside them. */
export function leafMaterials(
  scn: Pick<BuilderScene, 'M'>,
  palette: Palette,
): Record<'leaves' | 'shade', THREE.Material> {
  return {
    leaves: scn.M(palette.leaves, {
      roughness: 0.75,
      metalness: 0,
      side: THREE.DoubleSide,
      surface: 'foliage',
    }),
    shade: scn.M(palette.grassDark, { roughness: 1, metalness: 0, surface: 'mulch' }),
  };
}

/** The longest side of a paint texture: a browser draws nothing on a larger canvas. */
const MAX_TEXTURE_PX = 4096;

/** A paint texture drawn on a canvas `w` by `d` meters, coarser on a very large area. */
function paintTexture(
  scn: BuilderScene,
  w: number,
  d: number,
  draw: (ctx: CanvasRenderingContext2D, px: (m: number) => number) => void,
): THREE.CanvasTexture {
  const full = Math.max(w, d) * TEXTURE_PX_PER_M;
  // Unrounded where the scale is coarser: a stripe step must never round to 0.
  const px =
    full <= MAX_TEXTURE_PX
      ? (m: number): number => Math.round(m * TEXTURE_PX_PER_M)
      : (m: number): number => (m * MAX_TEXTURE_PX) / Math.max(w, d);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(px(w)));
  canvas.height = Math.max(1, Math.round(px(d)));
  const ctx = canvas.getContext('2d');
  if (ctx != null) draw(ctx, px);
  const texture = scn.track(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
  return texture;
}

function paintMaterial(scn: BuilderScene, map: THREE.Texture, transparent = false): THREE.Material {
  return scn.M('#ffffff', { map, roughness: 0.95, metalness: 0, transparent, surface: 'asphalt' });
}

/** A stall at 60, 45 or 30 degrees: its side lines slanted at the stall angle (`ANGLED_PARKING`). */
function angledStall(
  scn: BuilderScene,
  g: RectGeometry,
  angle: 60 | 45 | 30,
  palette: Palette,
): THREE.Mesh {
  const lean = ANGLED_PARKING[angle].depthM / Math.tan((angle * Math.PI) / 180);
  const texture = paintTexture(scn, g.widthM, g.depthM, (ctx, px) => {
    ctx.fillStyle = palette.asphalt;
    ctx.fillRect(0, 0, px(g.widthM), px(g.depthM));
    ctx.strokeStyle = palette.paint;
    ctx.lineWidth = px(0.1);
    const shift = Math.min(g.widthM, (lean * g.depthM) / ANGLED_PARKING[angle].depthM);
    for (const x of [0, g.widthM - shift]) {
      ctx.beginPath();
      ctx.moveTo(px(x), 0);
      ctx.lineTo(px(x + shift), px(g.depthM));
      ctx.stroke();
    }
  });
  return flatPlane(scn, g.widthM, g.depthM, paintMaterial(scn, texture));
}

/**
 * A staff row's furniture (`STAFF_PARKING`): a wheel stop in each stall, its
 * near face `WHEEL_STOP.fromStallHeadM` from the stall head (the row's -z
 * edge), and a STAFF PARKING sign on its post beyond the row's left end.
 */
function addStaffRow(
  scn: BuilderScene,
  out: THREE.Group,
  g: RectGeometry,
  cols: number,
  palette: Palette,
): void {
  const spot = g.widthM / cols;
  const z = -g.depthM / 2 + WHEEL_STOP.fromStallHeadM + WHEEL_STOP.depthM / 2;
  for (let i = 0; i < cols; i += 1) {
    const stop = scn.templates(palette).wheelStop();
    stop.position.set(-g.widthM / 2 + spot * (i + 0.5), 0, z);
    out.add(stop);
  }
  const sign = roadSign(
    scn,
    'reserved',
    roadSignWords(scn.layout.roadSigns ?? scn.layout.region, scn.theme.signs).staff,
  );
  sign.position.set(-g.widthM / 2 - 0.45, 0, -g.depthM / 2 + 0.3);
  out.add(sign);
}

/** Diagonal hatching inside an outline (a restricted area), on its bounding box. */
function hatch(scn: BuilderScene, points: readonly Point[], palette: Palette): THREE.Mesh {
  const xs = points.map((p) => p.x);
  const zs = points.map((p) => p.z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  const w = Math.max(...xs) - minX;
  const d = Math.max(...zs) - minZ;
  const texture = paintTexture(scn, w, d, (ctx, px) => {
    ctx.strokeStyle = palette.paint;
    ctx.lineWidth = px(0.1);
    ctx.beginPath();
    points.forEach((p, i) => {
      if (i === 0) ctx.moveTo(px(p.x - minX), px(p.z - minZ));
      else ctx.lineTo(px(p.x - minX), px(p.z - minZ));
    });
    ctx.closePath();
    ctx.stroke();
    ctx.save();
    ctx.clip();
    for (let y = -px(w); y < px(d) + px(w); y += px(0.6)) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(px(w), y + px(w));
      ctx.stroke();
    }
    ctx.restore();
  });
  const mesh = flatPlane(scn, w, d, paintMaterial(scn, texture, true), PAINT_Y);
  mesh.position.x = minX + w / 2;
  mesh.position.z = minZ + d / 2;
  return mesh;
}

/** Stripes across a rectangle: a crosswalk's bars, a loading zone's diagonal bars. */
function stripes(
  scn: BuilderScene,
  g: RectGeometry,
  palette: Palette,
  diagonal: boolean,
): THREE.Mesh {
  const texture = paintTexture(scn, g.widthM, g.depthM, (ctx, px) => {
    ctx.fillStyle = palette.paint;
    const bar = 0.3;
    if (diagonal) {
      ctx.lineWidth = px(0.1);
      ctx.strokeStyle = palette.paint;
      ctx.strokeRect(0, 0, px(g.widthM), px(g.depthM));
      for (let y = -px(g.widthM); y < px(g.depthM); y += px(0.9)) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(px(g.widthM), y + px(g.widthM));
        ctx.stroke();
      }
      return;
    }
    for (let z = 0; z < g.depthM; z += 2 * bar) ctx.fillRect(0, px(z), px(g.widthM), px(bar));
  });
  return flatPlane(scn, g.widthM, g.depthM, paintMaterial(scn, texture, true), PAINT_Y);
}

/** How the element shows on the 2D plan; undefined for a post or sign (the box of its model). */
function planShapeOf(e: DesignElement): PlanShape | undefined {
  if (e.kind === 'tree') return { crown: e.geometry.at };
  if (e.kind === 'wall_sign') {
    // Seen from above the plate is a line: its area reaches a little out from the wall.
    const { at, angleDeg } = e.geometry;
    const t = (angleDeg * Math.PI) / 180;
    const half = PLAN_WALL_SIGN_DEPTH_M / 2;
    const center = { x: at.x - half * Math.sin(t), z: at.z + half * Math.cos(t) };
    const plate = { widthM: WALL_SIGN.widthM, depthM: PLAN_WALL_SIGN_DEPTH_M, angleDeg };
    return { areas: [rectCorners({ type: 'rect', center, ...plate })] };
  }
  return e.geometry.type === 'point' ? undefined : { areas: areasOf(e) };
}

/**
 * From this size on (the longest side, or the whole length of a line, in
 * meters) an element draws as its plain shape: windows, pickets, joints and
 * plants repeat along it, so a very large one would hold the page for minutes.
 */
const PLAIN_FROM_M: Partial<Record<DesignElement['kind'], number>> = {
  building: 1000,
  charging_canopy: MAX_STYLED_SIDE_M,
  stair_core: MAX_STYLED_SIDE_M,
  elevator_core: MAX_STYLED_SIDE_M,
  maintenance_building: MAX_STYLED_SIDE_M,
  bus_wash_bay: MAX_STYLED_SIDE_M,
  gatehouse: MAX_STYLED_SIDE_M,
  pull_through_bay: MAX_STYLED_SIDE_M,
  bus_bay: MAX_STYLED_SIDE_M,
  truck_lane: MAX_STYLED_SIDE_M,
  planting_bed: MAX_STYLED_SIDE_M,
  pond: MAX_STYLED_SIDE_M,
  walkway: 1000,
  wall: 1000,
  fence: 1000,
  curb: 1000,
  speed_bump: 1000,
  street: 1000,
};

/** The size `PLAIN_FROM_M` compares: the longest side of its box, or a line's length. */
function sizeOf(g: Geometry): number {
  if (g.type === 'rect') return Math.max(g.widthM, g.depthM);
  if (g.type === 'point') return 0;
  if (g.type === 'polyline') return polylineLength(g.points);
  const xs = g.points.map((p) => p.x);
  const zs = g.points.map((p) => p.z);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
}

/** The plain shape of an element too large for its details. */
function plainShape(scn: BuilderScene, e: DesignElement, palette: Palette): THREE.Object3D {
  const g = e.geometry;
  const flat = e.kind === 'street' || KINDS[e.kind].layer === 'spaces';
  const color = flat ? 'asphalt' : e.kind === 'building' ? 'building' : 'concrete';
  const material = scn.M(palette[color], { roughness: 0.95, metalness: 0 });
  const height = 'heightM' in e ? e.heightM : flat ? 0.002 : 0.12;
  if (g.type === 'polyline') return alongLine(scn, g, height, material, flat ? PAVING_Y : 0);
  const points = g.type === 'rect' ? rectCorners(g) : g.type === 'polygon' ? g.points : [];
  return raisedPolygon(scn, points, height, material);
}

/** The 3D group of one element in floor coordinates, or null for a kind drawn by its own model. */
export function buildElement(
  scn: BuilderScene,
  e: DesignElement,
  palette: Palette,
): THREE.Group | null {
  const group = new THREE.Group();
  group.userData['designElementId'] = e.id;
  group.userData[PLAN_SHAPE] = planShapeOf(e);
  if (sizeOf(e.geometry) > (PLAIN_FROM_M[e.kind] ?? Infinity)) {
    group.add(plainShape(scn, e, palette));
    return group;
  }
  switch (e.kind) {
    case 'parking_space':
    case 'parking_row': {
      const g = e.geometry;
      const out = rectGroup(g);
      const cols = e.kind === 'parking_row' ? e.spaces : 1;
      if (e.stallAngle === 90) {
        const own = sceneFor(scn, { lot: lotFor(scn, g.widthM, g.depthM, cols) }, out);
        installGround(own);
        // Along a street only the lines: the street's own edge line and ticks show through.
        const street = scn.layout.lot.siteType === 'curbside';
        const texture = own.spotTexture(
          street ? 'transparent' : palette.asphalt,
          palette.paint,
          false,
        );
        texture.repeat.set(cols, 1);
        out.add(
          flatPlane(
            scn,
            g.widthM,
            g.depthM,
            paintMaterial(scn, texture, street),
            // Over the ticks of the street, so the two never flicker.
            PAVING_Y + (street ? 0.002 : 0),
          ),
        );
        if (e.kind === 'parking_row' && e.use === 'staff') addStaffRow(scn, out, g, cols, palette);
      } else {
        out.add(angledStall(scn, g, e.stallAngle, palette));
      }
      group.add(out);
      return group;
    }
    case 'accessible_space': {
      const g = e.geometry;
      const out = rectGroup(g);
      const hw = g.widthM / 2;
      const hd = g.depthM / 2;
      // The movement area of the site's region (US 60 in, Germany and the EU 1.50 m; `LotDimensions`).
      const aisle = Math.min(scn.layout.lot.dims.accessibleAisleM, g.widthM / 2);
      const split = e.aisleSide === 'right' ? hw - aisle : -hw + aisle;
      const vehicle =
        e.aisleSide === 'right' ? { minX: -hw, maxX: split } : { minX: split, maxX: hw };
      const aisleBox =
        e.aisleSide === 'right' ? { minX: split, maxX: hw } : { minX: -hw, maxX: split };
      const own = sceneFor(
        scn,
        {
          accessible: {
            vehicle: { ...vehicle, minZ: -hd, maxZ: hd },
            aisle: { ...aisleBox, minZ: -hd, maxZ: hd },
            area: { minX: -hw, maxX: hw, minZ: -hd, maxZ: hd },
          },
          lot: lotFor(scn, g.widthM, g.depthM),
        },
        out,
      );
      installGround(own);
      own.addAccessibleSpace(palette);
      group.add(out);
      return group;
    }
    case 'pull_through_bay':
    case 'bus_bay':
    case 'truck_lane':
      group.add(bayGroup(scn, e, palette));
      return group;
    case 'paved_area':
    case 'depot_yard':
      group.add(
        flatPolygon(
          scn,
          e.geometry.points,
          surfaceMaterial(scn, e.appearance, {
            color: palette.asphalt,
            roughness: 0.95,
            surface: 'asphalt',
          }),
          // Under the spaces, lanes and paint drawn on it.
          PAVING_Y - 0.006,
        ),
      );
      return group;
    case 'curb_island':
      group.add(
        raisedPolygon(
          scn,
          e.geometry.points,
          0.15,
          surfaceMaterial(scn, e.appearance, {
            color: palette.concrete,
            roughness: 0.95,
            surface: 'concrete',
          }),
        ),
      );
      return group;
    case 'planting_area':
      group.add(
        flatPolygon(
          scn,
          e.geometry.points,
          scn.M(palette.grass, { roughness: 1, metalness: 0, surface: 'grass' }),
          PAVING_Y + 0.002,
        ),
      );
      return group;
    case 'planting_bed':
      group.add(buildPlantingBed(scn, e, palette));
      return group;
    case 'pond':
      group.add(buildPond(scn, e, palette));
      return group;
    case 'bench':
      group.add(buildBench(scn, e));
      return group;
    case 'restricted_area':
      group.add(hatch(scn, e.geometry.points, palette));
      return group;
    case 'building':
      buildBuildingElement(scn, e, palette, group);
      return group;
    case 'ramp': {
      const g = e.geometry;
      const out = rectGroup(g);
      const concrete = surfaceMaterial(scn, e.appearance, {
        color: palette.concrete,
        roughness: 0.95,
        surface: 'concrete',
      });
      const ramp = ownModel(scn, rampParts(g.widthM, g.depthM, e.riseM), 'ramp', {
        body: concrete,
        cap: concrete,
        seam: seamMaterial(scn),
      });
      out.add(ramp);
      group.add(out);
      return group;
    }
    case 'lane': {
      if (e.oneWay) {
        group.add(
          alongLine(
            scn,
            e.geometry,
            0.002,
            scn.M(palette.asphalt, { roughness: 0.95, metalness: 0, surface: 'asphalt' }),
            PAVING_Y,
          ),
        );
        return group;
      }
      // A two-way lane: the generated aisle texture (asphalt, dashed center line, one dash
      // per stall width) along each segment.
      const tile = scn.layout.lot.dims.spotWidthM;
      const own = sceneFor(
        scn,
        { lot: lotFor(scn, tile, e.geometry.widthM, 1, e.geometry.widthM) },
        group,
      );
      installGround(own);
      const g = e.geometry;
      for (let i = 1; i < g.points.length; i++) {
        const a = g.points[i - 1];
        const b = g.points[i];
        if (a == null || b == null) continue;
        const length = Math.hypot(b.x - a.x, b.z - a.z);
        const texture = own.aisleTexture(palette.asphalt, palette.paint);
        texture.repeat.set(length / tile, 1);
        const plane = flatPlane(scn, length, g.widthM, paintMaterial(scn, texture));
        plane.position.set((a.x + b.x) / 2, PAVING_Y, (a.z + b.z) / 2);
        plane.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
        group.add(plane);
      }
      return group;
    }
    case 'walkway':
      group.add(
        worksAlongLine(scn, e.geometry, 'walkway', concreteWorks(scn, palette.sidewalk), (l) =>
          walkwayParts(l, 0.12, e.geometry.widthM),
        ),
      );
      return group;
    case 'street': {
      const g = e.geometry;
      for (let i = 1; i < g.points.length; i++) {
        const a = g.points[i - 1];
        const b = g.points[i];
        if (a == null || b == null) continue;
        const length = Math.hypot(b.x - a.x, b.z - a.z);
        const seg = new THREE.Group();
        seg.position.set(a.x, 0, a.z);
        seg.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
        const inner = new THREE.Group();
        // `buildStreet` draws along x from z 0 to the lot depth.
        inner.position.z = -g.widthM / 2;
        seg.add(inner);
        const lot = { ...lotFor(scn, 6, 2.4), depth: g.widthM, spotD: 2.4, spotW: 6 };
        const own = sceneFor(scn, { lot }, inner);
        installGround(own);
        own.buildStreet(palette, { minX: 0, maxX: length, minZ: 0, maxZ: g.widthM });
        group.add(seg);
      }
      return group;
    }
    case 'wall':
      group.add(
        worksAlongLine(
          scn,
          e.geometry,
          'wall',
          {
            body: surfaceMaterial(scn, e.appearance, {
              color: palette.building,
              roughness: 0.85,
              surface: 'stucco',
            }),
            cap: scn.M(palette.concrete, { roughness: 0.9, surface: 'concrete' }),
            seam: seamMaterial(scn),
          },
          (l) => wallParts(l, e.heightM, e.geometry.widthM),
        ),
      );
      return group;
    case 'fence': {
      if (e.style === 'chain_link') {
        group.add(buildChainLinkFence(scn, e));
        return group;
      }
      // Steel pickets, or panels between posts when the operator picked a closed material.
      const closed = e.appearance?.material != null && e.appearance.material !== 'metal';
      const body = surfaceMaterial(scn, closed ? e.appearance : { color: e.appearance?.color }, {
        color: SCENE_COLORS.dark1,
        roughness: 0.45,
        metalness: 0.4,
      });
      const cap = closed
        ? scn.M(palette[e.appearance?.material === 'wood' ? 'fencePost' : 'concrete'], {
            roughness: 0.85,
            metalness: 0,
          })
        : body;
      group.add(
        worksAlongLine(scn, e.geometry, 'fence', { body, cap, seam: seamMaterial(scn) }, (l) =>
          closed
            ? panelFenceParts(l, e.heightM, e.geometry.widthM)
            : picketFenceParts(l, e.heightM),
        ),
      );
      unpickable(group);
      group.add(pickAlongLine(scn, e.geometry, e.heightM));
      return group;
    }
    case 'curb':
      group.add(
        worksAlongLine(scn, e.geometry, 'curb', concreteWorks(scn, palette.curb), (l) =>
          curbParts(l, 0.15, e.geometry.widthM),
        ),
      );
      return group;
    case 'speed_bump': {
      const width = Math.min(e.geometry.widthM, SPEED_BUMP.lengthM);
      group.add(
        worksAlongLine(
          scn,
          { ...e.geometry, widthM: width },
          'speed-bump',
          {
            body: scn.M(palette.asphalt, { roughness: 0.95, metalness: 0, surface: 'asphalt' }),
            cap: scn.M(SCENE_COLORS.bollard, { roughness: 0.7, metalness: 0, surface: 'asphalt' }),
            seam: seamMaterial(scn),
          },
          (l) => speedBumpParts(l, width),
        ),
      );
      return group;
    }
    case 'stop_line':
      group.add(
        alongLine(
          scn,
          e.geometry,
          0.004,
          scn.M(palette.paint, { roughness: 0.7, metalness: 0, surface: 'asphalt' }),
          PAINT_Y,
        ),
      );
      return group;
    case 'pedestrian_crossing':
    case 'loading_zone': {
      const out = rectGroup(e.geometry);
      out.add(stripes(scn, e.geometry, palette, e.kind === 'loading_zone'));
      group.add(out);
      return group;
    }
    case 'charging_canopy': {
      const g = e.geometry;
      const own = sceneFor(scn, { stations: [] }, group);
      installSolar(own);
      group.add(
        own.buildFreeSolarCanopy(
          {
            x: g.center.x,
            z: g.center.z,
            rotationDeg: (g.angleDeg + 360) % 360,
            lengthM: g.widthM,
            depthM: g.depthM,
          },
          palette,
        ),
      );
      return group;
    }
    case 'gatehouse':
      group.add(buildGatehouse(scn, e, palette));
      return group;
    case 'bus_wash_bay':
      group.add(buildBusWashBay(scn, e, palette));
      return group;
    case 'maintenance_building':
      group.add(buildMaintenanceBuilding(scn, e, palette));
      return group;
    case 'obstacle': {
      const out = rectGroup(e.geometry);
      const concrete = surfaceMaterial(scn, e.appearance, {
        color: palette.concrete,
        roughness: 0.9,
        surface: 'concrete',
      });
      const block = ownModel(
        scn,
        blockParts(e.geometry.widthM, e.geometry.depthM, OBSTACLE_M),
        'obstacle',
        { body: concrete, cap: concrete, seam: seamMaterial(scn) },
      );
      out.add(block);
      group.add(out);
      return group;
    }
    case 'bollard': {
      const b = scn.pipeBollard(e.geometry.at.x, e.geometry.at.z);
      group.add(b);
      return group;
    }
    case 'wheel_stop': {
      const t = scn.templates(palette).wheelStop();
      t.position.set(e.geometry.at.x, 0, e.geometry.at.z);
      t.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
      group.add(t);
      return group;
    }
    case 'direction_arrow': {
      const m = new THREE.Mesh(
        scn.arrowGeometry(),
        scn.M(palette.paint, { roughness: 0.7, metalness: 0, surface: 'asphalt' }),
      );
      m.rotation.x = -Math.PI / 2;
      const g = new THREE.Group();
      g.add(m);
      g.position.set(e.geometry.at.x, PAINT_Y + 0.005, e.geometry.at.z);
      g.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
      group.add(g);
      return group;
    }
    case 'ev_sign': {
      // The region's charging sign on its own post, as at a custom site's car
      // spot (US R7-113, Germany Zeichen 314 with 1050-32, EU E-12.1 with H-05.1).
      const mount = stationSignMount({
        siteType: 'custom',
        onSpot: false,
        wall: false,
        freeSpots: 1,
        largeSpot: false,
        california: false,
        spotWidthM: scn.layout.lot.dims.spotWidthM,
        signs: regionProfile(scn.layout.region).signs,
      });
      if (mount == null) return null;
      const t = scn.templates(palette).evSigns({ ...mount, x: 0, z: 0 });
      t.position.set(e.geometry.at.x, 0, e.geometry.at.z);
      t.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
      group.add(t);
      return group;
    }
    case 'pillar': {
      const g = e.geometry;
      const out = rectGroup(g);
      const kit = scn.modelKit(`garage-column:${g.widthM.toFixed(3)}:${g.depthM.toFixed(3)}`, () =>
        createGarageColumnKit(g.widthM, g.depthM),
      );
      out.add(
        scn.modelOf(kit, 'garage-column', {
          concrete: surfaceMaterial(scn, e.appearance, {
            color: palette.concrete,
            roughness: 0.9,
            surface: 'concrete',
          }),
          stripe: scn.M(SCENE_COLORS.bollard, { roughness: 0.5 }),
        }),
      );
      group.add(out);
      return group;
    }
    case 'stair_core':
    case 'elevator_core': {
      const g = e.geometry;
      const glazed = e.kind === 'stair_core';
      const out = rectGroup(g);
      const kit = scn.modelKit(
        `garage-core:${String(glazed)}:${g.widthM.toFixed(3)}:${g.depthM.toFixed(3)}`,
        () => createGarageCoreKit(g.widthM, g.depthM, glazed),
      );
      out.add(
        scn.modelOf(kit, e.kind, {
          concrete: surfaceMaterial(scn, e.appearance, {
            color: palette.concrete,
            roughness: 0.9,
            surface: 'concrete',
          }),
          glass: scn.M(palette.window, {
            roughness: 0.05,
            metalness: 0,
            transparent: true,
            opacity: 0.28,
            depthWrite: false,
          }),
          frame: scn.M(palette.curb, { roughness: 0.85, metalness: 0 }),
          door: glazed
            ? scn.M(SCENE_COLORS.signPost, { roughness: 0.45, metalness: 0.3 })
            : scn.M(SCENE_COLORS.rim, { roughness: 0.35, metalness: 0.8 }),
          metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
          dark: scn.M(SCENE_COLORS.dark1, { roughness: 0.7 }),
        }),
      );
      group.add(out);
      return group;
    }
    case 'tree':
      group.add(treeModel(scn, e, palette));
      return group;
    case 'lighting_pole': {
      const at = e.geometry.at;
      const model = scn.modelOf(scn.modelKit('light-pole', createLightPoleKit), 'light-pole', {
        concrete: scn.M(palette.concrete, { roughness: 0.9, surface: 'concrete' }),
        steel: scn.M(SCENE_COLORS.signPost, { roughness: 0.5, metalness: 0.25 }),
        metal: scn.M(SCENE_COLORS.galvanizedSteel, { roughness: 0.5, metalness: 0.6 }),
        dark: scn.M(SCENE_COLORS.dark1, { roughness: 0.6 }),
        lens: scn.M(SCENE_COLORS.headlight, {
          emissive: SCENE_COLORS.headlight,
          emissiveIntensity: scn.theme.dark ? 1 : 0.2,
        }),
      });
      model.position.set(at.x, 0, at.z);
      model.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
      group.add(model);
      return group;
    }
    case 'wall_sign': {
      const at = e.geometry.at;
      const sign = new THREE.Group();
      const y = (e.mountM ?? WALL_SIGN.bottomM) + WALL_SIGN.heightM / 2;
      const plate = scn.box(
        WALL_SIGN.widthM,
        WALL_SIGN.heightM,
        WALL_SIGN_PLATE_M,
        scn.M(SCENE_COLORS.signBack, { roughness: 0.6, metalness: 0.5 }),
      );
      plate.position.set(0, y, WALL_SIGN.standoffM + WALL_SIGN_PLATE_M / 2);
      const face = new THREE.Mesh(
        scn.track(new THREE.PlaneGeometry(WALL_SIGN.widthM, WALL_SIGN.heightM)),
        signFaceMaterial(scn, wallSignFace(scn, e.text)),
      );
      // Just proud of the plate's front, facing out from the wall (the group's +z).
      face.position.set(0, y, WALL_SIGN.standoffM + WALL_SIGN_PLATE_M + 0.001);
      sign.add(plate, face);
      sign.position.set(at.x, 0, at.z);
      sign.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
      group.add(sign);
      return group;
    }
    case 'road_sign': {
      const at = e.geometry.at;
      const sign = roadSign(scn, e.face, e.text);
      sign.position.set(at.x, 0, at.z);
      sign.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
      group.add(sign);
      return group;
    }
    case 'sliding_gate':
      group.add(buildSlidingGate(scn, e, palette));
      return group;
    case 'entry_barrier':
    case 'height_clearance_bar': {
      const at = e.geometry.at;
      const model =
        e.kind === 'entry_barrier'
          ? scn.modelOf(
              scn.modelKit(`barrier:${e.armM.toFixed(2)}`, () => createBarrierGateKit(e.armM)),
              'barrier',
              barrierMaterials(scn, palette),
            )
          : scn.modelOf(
              scn.modelKit(`clearance-bar:${e.clearanceM.toFixed(3)}:${e.spanM.toFixed(2)}`, () =>
                createClearanceBarKit(e.clearanceM, e.spanM),
              ),
              'clearance-bar',
              {
                steel: scn.M(SCENE_COLORS.signPost, { roughness: 0.5, metalness: 0.25 }),
                boom: scn.M(SCENE_COLORS.bollard, { roughness: 0.5 }),
                stripe: scn.M(SCENE_COLORS.dark1, { roughness: 0.5 }),
              },
            );
      model.position.set(at.x, 0, at.z);
      model.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
      group.add(model);
      return group;
    }
    case 'label':
      group.add(groundLabel(scn, e));
      return group;
  }
}

/**
 * A road sign face drawn on a canvas at its plate's proportions: R6-1 ONE WAY
 * (white arrow on black, the legend in black on the arrow), W12-2 Low
 * Clearance (black on yellow, the posted clearance in feet and inches), and
 * the ENTRANCE, EXIT and RESERVED PARKING parking signs (green legend and
 * border on white). Sizes and sources in `ROAD_SIGN_PLATES`. The legends are
 * English, as on real US signs.
 */
/** A label: its text lies on the ground as on a site plan, readable in the 2D and the 3D view. */
function groundLabel(scn: BuilderScene, e: ElementOf<'label'>): THREE.Mesh {
  const pxPerM = 160;
  const h = Math.round(LABEL_TEXT_M * 1.4 * pxPerM);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = `600 ${String(Math.round(LABEL_TEXT_M * pxPerM))}px sans-serif`;
  if (ctx != null) ctx.font = font;
  const textPx = ctx?.measureText(e.text).width ?? e.text.length * LABEL_TEXT_M * 0.6 * pxPerM;
  const w = Math.round(textPx + h * 0.5);
  canvas.width = w;
  canvas.height = h;
  if (ctx != null) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#111827';
    // Setting the size cleared the font.
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(e.text, w / 2, h / 2);
  }
  const texture = scn.track(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  // It lies flat: seen from the side it stays readable.
  texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
  const label = new THREE.Mesh(
    scn.track(new THREE.PlaneGeometry(w / pxPerM, h / pxPerM)),
    scn.track(
      new THREE.MeshBasicMaterial({
        map: texture,
        toneMapped: false,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    ),
  );
  label.renderOrder = LABEL_ORDER;
  label.position.set(e.geometry.at.x, LABEL_LIFT_M, e.geometry.at.z);
  label.rotation.set(-Math.PI / 2, 0, (-e.geometry.angleDeg * Math.PI) / 180);
  return label;
}

/** A wall sign's face: its text in green on white inside a green border (a permissive sign). */
function wallSignFace(scn: BuilderScene, text: string): THREE.CanvasTexture {
  const pxPerM = 600;
  const w = Math.round(WALL_SIGN.widthM * pxPerM);
  const h = Math.round(WALL_SIGN.heightM * pxPerM);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx != null) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = PERMISSIVE_GREEN;
    ctx.lineWidth = h * 0.05;
    ctx.strokeRect(h * 0.05, h * 0.05, w - h * 0.1, h - h * 0.1);
    const lines = signLines(text);
    const step = Math.min(h * 0.26, (h * 0.75) / lines.length);
    ctx.fillStyle = PERMISSIVE_GREEN;
    ctx.font = `bold ${String(Math.round(step / 1.25))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, i) => {
      ctx.fillText(line, w / 2, h / 2 + (i - (lines.length - 1) / 2) * step, w * 0.88);
    });
  }
  const texture = scn.track(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Unlit like the charging signs (retroreflective sheeting): the face keeps its regulatory colors. */
function signFaceMaterial(scn: BuilderScene, map: THREE.Texture): THREE.Material {
  return scn.track(new THREE.MeshBasicMaterial({ map, toneMapped: false }));
}

/**
 * A shade tree: one of three crowns, picked and turned by its id, with a
 * dappled shadow. Beyond `TREE_FAR_M`, and always on a phone or tablet, its
 * simple form is drawn: a lot full of trees costs about what plain ones do.
 */
function treeModel(scn: BuilderScene, e: ElementOf<'tree'>, palette: Palette): THREE.Group {
  const variant = treeVariantOf(e.id);
  const key = String(variant);
  const tree = new THREE.Group();
  const bark = scn.M(palette.bark, { roughness: 0.95, metalness: 0, surface: 'bark' });
  const leaves = scn.M(palette.leaves, { roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
  const shade = scn.M(palette.grassDark, { roughness: 1, metalness: 0 });
  // The inside of a crown gets little light.
  shade.color.multiplyScalar(0.55);
  depthPerVertex(leaves);
  depthPerVertex(shade);
  const far = scn.modelOf(
    scn.modelKit(`tree-far:${key}`, () => createFarTreeKit(variant)),
    'tree',
    { bark, leaves, shade },
  );
  // Its dark inside gives the depth: reading the shadow map on every leaf would cost a fifth more.
  far.traverse((o) => {
    o.receiveShadow = false;
  });
  const crown = new THREE.LOD();
  if (!coarsePointer()) {
    crown.addLevel(
      scn.modelOf(
        scn.modelKit(`tree:${key}`, () => createTreeKit(variant)),
        'tree',
        { bark, ...leafMaterials(scn, palette) },
      ),
      0,
    );
  }
  crown.addLevel(far, coarsePointer() ? 0 : TREE_FAR_M, 0.1);
  crown.traverse((o) => {
    if (o.name === 'leaves' || o.name === 'shade') o.castShadow = false;
  });
  // The shadow comes from the leaf masses alone, whichever form is drawn; the caster shows nothing.
  const shadow = scn.modelOf(
    scn.modelKit(`tree-shadow:${key}`, () => createTreeShadowKit(variant)),
    'tree-shadow',
    { crown: scn.track(new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })) },
  );
  for (const part of shadow.children) {
    part.receiveShadow = false;
    part.customDepthMaterial = scn.track(leafShadow(SUN_DIRECTION));
  }
  tree.add(crown, shadow);
  unpickable(tree);
  // A click finds the crown as one round shape, and the trunk.
  const crownPick = pickShape(scn, new THREE.IcosahedronGeometry(1, 2));
  const low = TREE.clearTrunkM;
  crownPick.scale.set(TREE.crownM / 2, (TREE.heightM - low) / 2, TREE.crownM / 2);
  crownPick.position.y = (TREE.heightM + low) / 2;
  const trunkPick = pickShape(
    scn,
    new THREE.CylinderGeometry(TREE.trunkM / 2, TREE.trunkM / 2, low + 1, 8),
  );
  trunkPick.position.y = (low + 1) / 2;
  tree.add(crownPick, trunkPick);
  const { at, angleDeg } = e.geometry;
  tree.position.set(at.x, 0, at.z);
  tree.rotation.y = (-angleDeg * Math.PI) / 180 + variant * 2.1;
  return tree;
}

/** A road sign of the site's country on its post, its face drawn with its legend. */
function roadSign(scn: BuilderScene, face: RoadSignFace, text?: string): THREE.Group {
  const set = scn.layout.roadSigns ?? scn.layout.region;
  const { plate, style } = ROAD_SIGNS[set][face];
  const mount = roadSignMount(set);
  const sign = scn.modelOf(
    scn.modelKit(`road-sign:${set}:${face}`, () => createRoadSignKit(plate, mount)),
    'road-sign',
    {
      post: scn.M(SCENE_COLORS.signPost, { roughness: 0.5, metalness: 0.25 }),
      back: scn.M(SCENE_COLORS.signBack, { roughness: 0.6, metalness: 0.5 }),
    },
  );
  const place = roadSignFacePlace(plate, mount);
  const legend = text ?? defaultSignText(face, set, scn.theme.signs);
  const front = new THREE.Mesh(
    scn.track(
      plate.shape === 'round'
        ? new THREE.CircleGeometry(plate.widthM / 2, 48)
        : new THREE.PlaneGeometry(plate.widthM, plate.heightM),
    ),
    signFaceMaterial(scn, signFace(scn, plate, style, legend)),
  );
  front.name = 'sign-face';
  front.position.set(0, place.y, place.z);
  front.rotation.z = place.turn;
  sign.add(front);
  return sign;
}

function signFace(
  scn: BuilderScene,
  plate: RoadSignPlate,
  style: RoadSignStyle,
  legend: string,
): THREE.CanvasTexture {
  const pxPerM = 600;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(plate.widthM * pxPerM);
  canvas.height = Math.round(plate.heightM * pxPerM);
  const ctx = canvas.getContext('2d');
  if (ctx != null) paintRoadSign(ctx, style, canvas.width, canvas.height, legend);
  const texture = scn.track(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** A bus bay, truck lane or pull-through bay: the depot yard and free spot drawings, fit to the rectangle. */
function bayGroup(
  scn: BuilderScene,
  e: ElementOf<'pull_through_bay'> | ElementOf<'bus_bay'> | ElementOf<'truck_lane'>,
  palette: Palette,
): THREE.Group {
  const g = e.geometry;
  const out = rectGroup(g);
  const inner = new THREE.Group();
  out.add(inner);
  if (e.kind === 'pull_through_bay') {
    const own = sceneFor(scn, { lot: lotFor(scn, g.widthM, g.depthM) }, inner);
    installFreeSpots(own);
    const station = {
      free: { x: 0, z: 0, rotationDeg: 0, spotType: 'truck_pull_through' },
      spots: 1,
    } as unknown as Parameters<SceneCtx['addFreeSpots']>[1];
    own.addFreeSpots(inner, station, palette);
    fitTo(inner, g);
    return out;
  }
  const bay = { minX: -g.widthM / 2, maxX: g.widthM / 2, minZ: 0.3, maxZ: 13.5 };
  const depot: DepotLayout = {
    busBays: e.kind === 'bus_bay' ? 1 : 0,
    truckLanes: e.kind === 'truck_lane' ? 1 : 0,
    bays: e.kind === 'bus_bay' ? [bay] : [],
    lanes:
      e.kind === 'truck_lane'
        ? [{ minX: -g.depthM / 2, maxX: g.depthM / 2, minZ: -g.widthM / 2, maxZ: g.widthM / 2 }]
        : [],
    islands: [],
    busHead: null,
    driveLanes: [],
    entryRoad: null,
    exitRoad: null,
    median: null,
    outline:
      e.kind === 'bus_bay'
        ? [
            { x: bay.minX, z: bay.minZ },
            { x: bay.maxX, z: bay.minZ },
            { x: bay.maxX, z: bay.maxZ },
            { x: bay.minX, z: bay.maxZ },
          ]
        : [
            { x: -g.depthM / 2, z: -g.widthM / 2 },
            { x: g.depthM / 2, z: -g.widthM / 2 },
            { x: g.depthM / 2, z: g.widthM / 2 },
            { x: -g.depthM / 2, z: g.widthM / 2 },
          ],
    yard: { minX: -g.widthM / 2, maxX: g.widthM / 2, minZ: 0, maxZ: g.depthM },
  };
  const own = sceneFor(scn, { lot: { ...lotFor(scn, g.widthM, g.depthM), depot } }, inner);
  installGround(own);
  installFreeSpots(own);
  own.buildDepotYard(palette, depot);
  if (e.kind === 'bus_bay') {
    // The yard's bay lines run 13.2 m from z 0.3: fit them to the bay's depth, centered.
    inner.position.z = -g.depthM / 2;
    inner.scale.z = g.depthM / 13.8;
  } else {
    // A truck lane runs along its own x: turn it so it runs along the rectangle's depth.
    inner.rotation.y = -Math.PI / 2;
  }
  return out;
}

/** Scales a drawing built at its own size to the rectangle (its box measured once). */
function fitTo(inner: THREE.Group, g: RectGeometry): void {
  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  if (size.x > 0) inner.scale.x = g.widthM / size.x;
  if (size.z > 0) inner.scale.z = g.depthM / size.z;
  inner.position.set(-center.x * inner.scale.x, 0, -center.z * inner.scale.z);
}

/** The shortest facade the generated office building draws (its side parts and one spot). */
const MIN_FACADE_M = BUILDING_LEFT_M + BUILDING_RIGHT_M + 1;

/**
 * A building: on a facade edge long enough, the generated office building
 * (`buildBuilding`: windows, cornice, entrance, sidewalk) along that edge,
 * stretched to the outline's depth (its height is the generated one); a
 * smaller outline is a house with a gable roof.
 */
function buildBuildingElement(
  scn: BuilderScene,
  e: ElementOf<'building'>,
  palette: Palette,
  group: THREE.Group,
): void {
  const pts = e.geometry.points;
  if (
    e.style != null &&
    e.style !== 'office' &&
    buildStyledBuilding(scn, e.style, pts, e.facadeEdge, palette, group)
  ) {
    return;
  }
  const wall = scn.M(palette.building, { roughness: 0.85, metalness: 0, surface: 'stucco' });
  const a = e.facadeEdge != null ? pts[e.facadeEdge] : undefined;
  const b = e.facadeEdge != null ? pts[(e.facadeEdge + 1) % pts.length] : undefined;
  const length = a != null && b != null ? Math.hypot(a.x - b.x, a.z - b.z) : 0;
  if (a == null || b == null || length < MIN_FACADE_M) {
    buildHouse(scn, pts, palette, group);
    return;
  }
  // The facade's own frame: x along it from its left end seen from outside, z out of it.
  const dir = { x: (a.x - b.x) / length, z: (a.z - b.z) / length };
  const normal = { x: -dir.z, z: dir.x };
  const depth = Math.max(1, ...pts.map((p) => -((p.x - b.x) * normal.x + (p.z - b.z) * normal.z)));
  // An outline other than the rectangle the generated building fills keeps its own walls.
  if (pts.length !== 4)
    group.add(raisedPolygon(scn, pts, Math.min(e.heightM, BUILDING_HEIGHT_M), wall));
  const outer = new THREE.Group();
  outer.position.set(b.x, 0, b.z);
  outer.rotation.y = -Math.atan2(dir.z, dir.x);
  outer.scale.z = depth / BUILDING_DEPTH_M;
  const inner = new THREE.Group();
  // The generated building's facade line at the edge, its left end at the edge's start.
  inner.position.set(BUILDING_LEFT_M, 0, -FACADE_Z);
  outer.add(inner);
  const own = sceneFor(
    scn,
    { lot: lotFor(scn, length - BUILDING_LEFT_M - BUILDING_RIGHT_M, 5.5) },
    inner,
  );
  installGround(own);
  own.buildBuilding(palette);
  group.add(outer);
}

/** A house: walls 3 m high under a gable roof along the outline's longer side. */
function buildHouse(
  scn: BuilderScene,
  pts: readonly Point[],
  palette: Palette,
  group: THREE.Group,
): void {
  const WALL_M = 3;
  group.add(
    raisedPolygon(
      scn,
      pts,
      WALL_M,
      scn.M(palette.siding, { roughness: 0.85, metalness: 0, surface: 'siding' }),
    ),
  );
  const xs = pts.map((p) => p.x);
  const zs = pts.map((p) => p.z);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const along = maxX - minX >= maxZ - minZ;
  const span = along ? maxZ - minZ : maxX - minX;
  const length = along ? maxX - minX : maxZ - minZ;
  // A 6 in 12 pitch roof (26.6 degrees) with a 0.4 m overhang.
  const eave = 0.4;
  const rise = (span / 2 + eave) * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-span / 2 - eave, 0);
  shape.lineTo(span / 2 + eave, 0);
  shape.lineTo(0, rise);
  shape.closePath();
  const geometry = scn.track(
    new THREE.ExtrudeGeometry(shape, { depth: length + 2 * eave, bevelEnabled: false }),
  );
  geometry.translate(0, 0, -(length + 2 * eave) / 2);
  const roof = scn.shadowed(
    new THREE.Mesh(
      geometry,
      scn.M(palette.roofShingle, { roughness: 0.95, metalness: 0, surface: 'shingle' }),
    ),
  );
  roof.position.set((minX + maxX) / 2, WALL_M - 0.05, (minZ + maxZ) / 2);
  if (along) roof.rotation.y = Math.PI / 2;
  group.add(roof);
}

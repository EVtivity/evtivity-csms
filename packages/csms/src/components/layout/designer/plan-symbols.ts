// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The symbols of the designer's 2D plan view: every station, transformer,
// switchboard, battery, solar canopy and standing designed element drawn as
// its footprint on the ground, over the models seen from above. Flat elements
// (paving, spaces, paint) are a plan drawing already and get none. Like the
// floor plan picture it lives in the scene root with the site group's
// transform, since a rebuild clears that group.
//
// A charger body draws as a plan symbol of its form factor, to scale: a light
// body with a dark outline (it reads on dark asphalt and on a light concrete
// island alike, in both themes), a core in the station's state color, a mark of
// its form factor (a pedestal or curb post a diamond, a wall box a wall line
// behind it, a DC dispenser a cabinet diagonal, a split system satellite a
// cross, a pantograph pole an X) and, on each EVSE's connector side, a
// triangle in that EVSE's state color pointing out to its space. At small plan
// scales a body grows about its middle to MIN_SYMBOL_PX on screen, at most to
// MAX_SYMBOL_M, so it stays readable. Everything is two draw calls: one
// vertex-colored triangle mesh and one line set.

import { PICK_SHAPE } from './pick-shapes';
import * as THREE from 'three';
import type { Point } from '@evtivity/lib/site-layout-design';
import { SCENE_COLORS } from '../site-layout-colors';
import { MERGED_BODY_BOX, standingBox } from '../site-layout-scene-merge';

/** Over the paving, paint and floor plan; drawn without depth, so it covers the models. */
const SYMBOL_Y = 0.05;
/** A standing element reaches at least this high (a sign on a wall too); lower ones (paving, spaces, paint) get no symbol. */
const STANDING_M = 0.4;
/** A part of a model lower than this is on the ground (paving, paint, a wheel stop): not in its footprint. */
const GROUND_PART_M = 0.25;
/** The symbols draw after the floor plan picture (render order 1). */
const SYMBOL_ORDER = 5;
const FILL_OPACITY = 0.9;
/** A charger symbol is at least this many px across on screen (it grows about its middle). */
const MIN_SYMBOL_PX = 9;
/** A grown charger symbol stays within this size, clear of the next charger (a 2.6 m space). */
const MAX_SYMBOL_M = 1.6;
/** The state color core of a charger symbol: this share of the body each way. */
const CORE_SHARE = 0.5;
/** The connector side mark of an EVSE: base width and depth, in meters at true scale. */
const EVSE_MARK = { widthM: 0.22, depthM: 0.16 };
/** The wall line of a wall box: this far behind its back edge, in meters. */
const WALL_GAP_M = 0.05;
/** The depth of a typical charger symbol with its connector side marks, in meters (a DC dispenser). */
const TYPICAL_SYMBOL_M = 0.8;
/** Space between a charger symbol and the marker above it, in px. */
const MARKER_GAP_PX = 2;

/**
 * How far above a station's point its state marker sits in the 2D plan view, in
 * px, at `pxPerMeter`: clear of a typical charger symbol drawn there (half its
 * size on screen, grown and capped as the symbols are), so the symbol shows.
 */
export function planMarkerLiftPx(pxPerMeter: number): number {
  if (!(pxPerMeter > 0) || !Number.isFinite(pxPerMeter)) return 0;
  const onScreen = Math.min(
    Math.max(MIN_SYMBOL_PX, TYPICAL_SYMBOL_M * pxPerMeter),
    MAX_SYMBOL_M * pxPerMeter,
  );
  return onScreen / 2 + MARKER_GAP_PX;
}
/**
 * The charger bodies of a station (the scene's model names): a station draws
 * as its chargers only, not the pads, bollards, signs and cable hooks around them.
 */
const CHARGER_MODELS: ReadonlySet<string> = new Set([
  'ac-pedestal',
  'ac-socket-pedestal',
  'charger-post',
  'lamppost-charger',
  'curb-post',
  'dc-dispenser',
  'split-satellite',
  'ac-wall-box',
  'ac-socket-wall-box',
  'socket-outlet',
  'bus-dispenser',
  'mcs-dispenser',
  'pantograph-pole',
  'roof-pantograph',
]);

type Category = 'station' | 'power' | 'battery' | 'solar' | 'element';

/** The user data field of a station group with its state color (a CSS color). */
export const STATION_STATE_COLOR = 'stateColor';
/** The user data field of an EVSE plate (its top group) with its EVSE's state color. */
export const EVSE_STATE_COLOR = 'evseStateColor';

/** A color of a symbol part: the theme's body fill or ink, or a state color. */
type Paint = 'fill' | 'ink' | { css: string };

/** One charger body's symbol in its station's frame (x and z in meters). */
interface ChargerSymbol {
  center: [number, number];
  /** The body's larger side, to cap its growth. */
  maxM: number;
  /** The body's smaller side, for its least size on screen. */
  minM: number;
  tris: Array<{ p: [number, number, number, number, number, number]; paint: Paint }>;
  segs: Array<{ p: [number, number, number, number]; paint: Paint }>;
}

/** The tag a top-level object of the site group carries, by what it is. */
const TAGS: ReadonlyArray<[string, Category]> = [
  ['stationId', 'station'],
  ['transformerId', 'power'],
  ['panelId', 'power'],
  ['batteryId', 'battery'],
  ['solarId', 'solar'],
  ['designElementId', 'element'],
];

type Palette = Record<
  'leaves' | 'shell' | 'transformer' | 'battery' | 'building' | 'signText',
  string
>;

/** The fill of each category from the model paint; null draws the outline only (a canopy roofs the stalls below it). */
const FILL: Record<Category, ((p: Palette) => string) | null> = {
  station: (p) => p.signText,
  power: (p) => p.transformer,
  battery: (p) => p.battery,
  solar: null,
  element: (p) => p.building,
};

/** The user data field of an element with its outlines on the plan (`PlanShape`). */
export const PLAN_SHAPE = 'planShape';

/** How an element shows on the plan: the areas it covers, or the round crown of a tree. */
export type PlanShape = { areas: Point[][] } | { crown: Point };

/** The corners a round crown is drawn with. */
const CROWN_CORNERS = 20;

interface Footprint {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface PlanSymbols {
  setOn: (on: boolean) => void;
  dispose: () => void;
}

function categoryOf(o: THREE.Object3D): Category | null {
  for (const [tag, category] of TAGS) {
    if (typeof o.userData[tag] === 'string') return category;
  }
  // A row carport (over one row or both rows of an island) names its canopies in a list.
  if (Array.isArray(o.userData['solarRowIds'])) return 'solar';
  return null;
}

function isMesh(o: THREE.Object3D): o is THREE.Mesh {
  return 'isMesh' in o;
}

/**
 * The box of an object's model in its own frame. Only the physical model
 * counts: lit materials, and the invisible boxes that stand in for merged
 * station parts. Basic visible materials (selection rings, glows, handles)
 * and sprites are left out.
 */
function footprintOf(
  o: THREE.Object3D,
  /** The object whose frame the box is in (the station, for one of its charger bodies). */
  frame: THREE.Object3D = o,
): { box: Footprint; topM: number } | null {
  // Measured right after a rebuild too, before the first draw has set the matrices.
  frame.updateWorldMatrix(true, true);
  o.updateWorldMatrix(true, true);
  const inverse = frame.matrixWorld.clone().invert();
  const box = new THREE.Box3();
  // Invisible pick boxes count only where nothing visible is left (a merged station).
  const hidden = new THREE.Box3();
  /** What of a charger body stands on the ground: its arms over the bays do not count. */
  const standing = new THREE.Box3();
  const part = new THREE.Box3();
  const local = new THREE.Matrix4();
  // A parked vehicle stands in its space, not on the charger's footprint: its
  // paint is the only clear-coated (physical) material of the scene.
  const vehicles = new Set<THREE.Object3D>();
  for (const part of o.children) {
    const meshes: THREE.Mesh[] = [];
    part.traverse((c) => {
      if (isMesh(c)) meshes.push(c);
    });
    const painted = meshes.some((m) =>
      [m.material].flat().some((mat) => mat instanceof THREE.MeshPhysicalMaterial),
    );
    if (painted) vehicles.add(part);
  }
  o.traverse((child) => {
    if (!isMesh(child)) return;
    for (let p: THREE.Object3D | null = child; p != null && p !== o; p = p.parent) {
      if (vehicles.has(p)) return;
    }
    const mesh = child;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const lit = materials.some((m) => !(m instanceof THREE.MeshBasicMaterial) && m.visible);
    const pick = materials.every((m) => !m.visible);
    if (!lit && !pick) return;
    const geometry = mesh.geometry;
    if (geometry.boundingBox == null) geometry.computeBoundingBox();
    if (geometry.boundingBox == null) return;
    local.multiplyMatrices(inverse, mesh.matrixWorld);
    part.copy(geometry.boundingBox).applyMatrix4(local);
    // Ground parts (an apron, paint, a wheel stop) are drawn on the plan already.
    if (part.max.y < GROUND_PART_M) return;
    // A pick shape is the size of its element (a picket fence at its full width).
    (lit || mesh.name === PICK_SHAPE ? box : hidden).union(part);
    if (lit && frame !== o) standing.union(standingBox(geometry, local, part));
  });
  if (box.isEmpty()) box.copy(hidden);
  if (box.isEmpty()) return null;
  const { min, max } = standing.isEmpty() ? box : standing;
  return {
    box: { minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z },
    topM: box.max.y,
  };
}

/** The model of a charger body (`userData.model`). */
function modelOf(o: THREE.Object3D): string {
  const model: unknown = o.userData['model'];
  return typeof model === 'string' ? model : '';
}

/** The box of a charger body in its station's frame: its meshes, else the box the station merge kept. */
function bodyBox(body: THREE.Object3D, station: THREE.Object3D): Footprint | null {
  const merged: unknown = body.userData[MERGED_BODY_BOX];
  if (merged instanceof THREE.Box3 && !merged.isEmpty()) {
    return { minX: merged.min.x, maxX: merged.max.x, minZ: merged.min.z, maxZ: merged.max.z };
  }
  return footprintOf(body, station)?.box ?? null;
}

/** The EVSE plates of a station: where each sits and faces in the station's frame, and its state color. */
function platesOf(
  station: THREE.Object3D,
): Array<{ x: number; z: number; dx: number; dz: number; color: string }> {
  const out: Array<{ x: number; z: number; dx: number; dz: number; color: string }> = [];
  const inverse = station.matrixWorld.clone().invert();
  const local = new THREE.Matrix4();
  const at = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  station.traverse((o) => {
    if (o.userData['evsePlate'] !== true || o.parent?.userData['evsePlate'] === true) return;
    const color: unknown = o.userData[EVSE_STATE_COLOR];
    if (typeof color !== 'string') return;
    local.multiplyMatrices(inverse, o.matrixWorld);
    local.decompose(at, quat, scale);
    // A plate faces along its own +z (its number and light are on that face).
    dir.set(0, 0, 1).applyQuaternion(quat);
    const len = Math.hypot(dir.x, dir.z);
    if (len < 1e-6) return;
    out.push({ x: at.x, z: at.z, dx: dir.x / len, dz: dir.z / len, color });
  });
  return out;
}

/** The distance from a point to a box on the ground, 0 inside it. */
function boxDistance(b: Footprint, x: number, z: number): number {
  const dx = Math.max(b.minX - x, 0, x - b.maxX);
  const dz = Math.max(b.minZ - z, 0, z - b.maxZ);
  return Math.hypot(dx, dz);
}

/** The symbol of one charger body with its EVSE plates (station frame). */
function chargerSymbol(
  model: string,
  b: Footprint,
  plates: ReadonlyArray<{ x: number; z: number; dx: number; dz: number; color: string }>,
  stateColor: string,
): ChargerSymbol {
  const { minX, maxX, minZ, maxZ } = b;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const w = maxX - minX;
  const d = maxZ - minZ;
  const tris: ChargerSymbol['tris'] = [];
  const segs: ChargerSymbol['segs'] = [];
  const quad = (x0: number, z0: number, x1: number, z1: number, paint: Paint) => {
    tris.push({ p: [x0, z0, x1, z0, x1, z1], paint }, { p: [x0, z0, x1, z1, x0, z1], paint });
  };
  const line = (x0: number, z0: number, x1: number, z1: number) => {
    segs.push({ p: [x0, z0, x1, z1], paint: 'ink' });
  };
  quad(minX, minZ, maxX, maxZ, 'fill');
  const hx = (w * CORE_SHARE) / 2;
  const hz = (d * CORE_SHARE) / 2;
  quad(cx - hx, cz - hz, cx + hx, cz + hz, { css: stateColor });
  line(minX, minZ, maxX, minZ);
  line(maxX, minZ, maxX, maxZ);
  line(maxX, maxZ, minX, maxZ);
  line(minX, maxZ, minX, minZ);
  // The side most plates face is the front; a wall box hangs with its back to the wall.
  let fx = 0;
  let fz = 0;
  for (const p of plates) {
    fx += p.dx;
    fz += p.dz;
  }
  if (Math.hypot(fx, fz) < 1e-6) fz = 1;
  switch (model) {
    case 'ac-pedestal':
    case 'ac-socket-pedestal':
    case 'charger-post':
    case 'lamppost-charger':
    case 'curb-post':
      line(cx, minZ, maxX, cz);
      line(maxX, cz, cx, maxZ);
      line(cx, maxZ, minX, cz);
      line(minX, cz, cx, minZ);
      break;
    case 'ac-wall-box':
    case 'ac-socket-wall-box':
    case 'socket-outlet': {
      // The wall line behind the back edge, opposite the front.
      if (Math.abs(fx) > Math.abs(fz)) {
        const x = fx > 0 ? minX - WALL_GAP_M : maxX + WALL_GAP_M;
        line(x, minZ - WALL_GAP_M, x, maxZ + WALL_GAP_M);
      } else {
        const z = fz > 0 ? minZ - WALL_GAP_M : maxZ + WALL_GAP_M;
        line(minX - WALL_GAP_M, z, maxX + WALL_GAP_M, z);
      }
      break;
    }
    case 'dc-dispenser':
    case 'bus-dispenser':
    case 'mcs-dispenser':
      line(minX, minZ, maxX, maxZ);
      break;
    case 'split-satellite':
      line(cx, minZ, cx, maxZ);
      line(minX, cz, maxX, cz);
      break;
    case 'pantograph-pole':
    case 'roof-pantograph':
      line(minX, minZ, maxX, maxZ);
      line(minX, maxZ, maxX, minZ);
      break;
    default:
      break;
  }
  // Each EVSE: a triangle on the body edge its plate faces, pointing out to its space.
  for (const p of plates) {
    const alongX = Math.abs(p.dz) >= Math.abs(p.dx);
    const half = Math.min(EVSE_MARK.widthM, (alongX ? w : d) * 0.9) / 2;
    const depth = EVSE_MARK.depthM;
    const paint: Paint = { css: p.color };
    if (alongX) {
      const z = p.dz > 0 ? maxZ : minZ;
      const s = p.dz > 0 ? 1 : -1;
      const x = Math.min(maxX - half, Math.max(minX + half, p.x));
      tris.push({ p: [x - half, z, x + half, z, x, z + s * depth], paint });
      line(x - half, z, x, z + s * depth);
      line(x, z + s * depth, x + half, z);
    } else {
      const x = p.dx > 0 ? maxX : minX;
      const s = p.dx > 0 ? 1 : -1;
      const z = Math.min(maxZ - half, Math.max(minZ + half, p.z));
      tris.push({ p: [x, z - half, x, z + half, x + s * depth, z], paint });
      line(x, z - half, x + s * depth, z);
      line(x + s * depth, z, x, z + half);
    }
  }
  return {
    center: [cx, cz],
    maxM: Math.max(w, d),
    minM: Math.max(0.01, Math.min(w, d)),
    tris,
    segs,
  };
}

/** The charger symbols of a station: one per charger body, else one for the whole station (no body tagged). */
function stationSymbols(o: THREE.Object3D): ChargerSymbol[] {
  const stateColor: unknown = o.userData[STATION_STATE_COLOR];
  const state = typeof stateColor === 'string' ? stateColor : SCENE_COLORS.light.signText;
  const bodies: Array<{ model: string; box: Footprint }> = [];
  o.traverse((c) => {
    const model = modelOf(c);
    if (!CHARGER_MODELS.has(model)) return;
    const box = bodyBox(c, o);
    if (box != null) bodies.push({ model, box });
  });
  if (bodies.length === 0) {
    const whole = footprintOf(o);
    if (whole != null) bodies.push({ model: '', box: whole.box });
  }
  const plates = platesOf(o);
  const byBody = bodies.map(() => [] as typeof plates);
  for (const p of plates) {
    let best = -1;
    let bestD = Infinity;
    bodies.forEach((b, i) => {
      const dist = boxDistance(b.box, p.x, p.z);
      if (dist < bestD) {
        bestD = dist;
        best = i;
      }
    });
    byBody[best]?.push(p);
  }
  return bodies.map((b, i) => chargerSymbol(b.model, b.box, byBody[i] ?? [], state));
}

const isCrown = (o: THREE.Object3D): boolean => {
  const shape = o.userData[PLAN_SHAPE] as PlanShape | undefined;
  return shape != null && 'crown' in shape;
};

/** The round outline of a tree's crown, as wide as its model. */
function crownOf(at: Point, box: Footprint): Point[] {
  const r = Math.max(box.maxX - box.minX, box.maxZ - box.minZ) / 2;
  return Array.from({ length: CROWN_CORNERS }, (_, i) => {
    const a = (i / CROWN_CORNERS) * Math.PI * 2;
    return { x: at.x + r * Math.cos(a), z: at.z + r * Math.sin(a) };
  });
}

export function createPlanSymbols(
  scene: THREE.Scene,
  site: THREE.Object3D,
  dark: () => boolean,
): PlanSymbols {
  const fillGeometry = new THREE.BufferGeometry();
  const lineGeometry = new THREE.BufferGeometry();
  const fillMaterial = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: FILL_OPACITY,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  // Transparent like the fill, so the two sort by render order and the outlines draw last.
  const lineMaterial = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const fill = new THREE.Mesh(fillGeometry, fillMaterial);
  const lines = new THREE.LineSegments(lineGeometry, lineMaterial);
  const group = new THREE.Group();
  group.add(fill, lines);
  for (const o of [group, fill, lines]) {
    o.matrixAutoUpdate = false;
    o.matrixWorldAutoUpdate = false;
    o.frustumCulled = false;
  }
  fill.renderOrder = SYMBOL_ORDER;
  lines.renderOrder = SYMBOL_ORDER + 1;
  group.visible = false;
  scene.add(group);

  // Footprints and charger symbols are measured once per object: a rebuild makes new objects.
  const measured = new WeakMap<THREE.Object3D, Array<{ box: Footprint; topM: number }>>();
  const symbols = new WeakMap<THREE.Object3D, ChargerSymbol[]>();
  // The triangles of an element's outlines, worked out once too.
  const faces = new WeakMap<THREE.Object3D, number[][][]>();
  const facesOf = (o: THREE.Object3D, area: readonly Point[], index: number): number[][] => {
    const known = faces.get(o) ?? [];
    faces.set(o, known);
    return (known[index] ??= THREE.ShapeUtils.triangulateShape(
      area.map((p) => new THREE.Vector2(p.x, p.z)),
      [],
    ));
  };
  // Solar roofs hidden while the plan shows (the chargers under them must show), to put back after.
  const roofs = new Set<THREE.Object3D>();
  let last = new Float32Array(0);
  const color = new THREE.Color();
  const corner = new THREE.Vector3();
  const size = new THREE.Vector2();

  function update(renderer?: THREE.WebGLRenderer, camera?: THREE.Camera): void {
    group.matrixWorld.copy(site.matrixWorld);
    fill.matrixWorld.copy(site.matrixWorld);
    lines.matrixWorld.copy(site.matrixWorld);
    const isDark = dark();
    const palette = isDark ? SCENE_COLORS.dark : SCENE_COLORS.light;
    const outline = isDark ? palette.paint : palette.signText;
    // Screen px per site meter of the plan camera (the symbols' least size).
    let pxPerM = Infinity;
    if (renderer != null && camera instanceof THREE.OrthographicCamera) {
      renderer.getSize(size);
      const span = (camera.top - camera.bottom) / camera.zoom;
      if (span > 0) pxPerM = size.y / span;
    }
    const triPos: number[] = [];
    const triColor: number[] = [];
    const linePos: number[] = [];
    const lineColor: number[] = [];
    const rgb = (css: string): [number, number, number] => {
      color.set(css);
      return [color.r, color.g, color.b];
    };
    const fillRgb = rgb(palette.paint);
    const inkRgb = rgb(palette.signText);
    const paintRgb = (p: Paint): [number, number, number] =>
      p === 'fill' ? fillRgb : p === 'ink' ? inkRgb : rgb(p.css);
    const toSite = (o: THREE.Object3D, x: number, z: number): THREE.Vector3 =>
      corner.set(x, 0, z).applyMatrix4(o.matrix).setY(SYMBOL_Y);
    // Crowns first: what stands under a tree shows over it.
    const crowns = site.children.filter(isCrown);
    const rest = crowns.length === 0 ? site.children : site.children.filter((o) => !isCrown(o));
    for (const o of [...crowns, ...rest]) {
      const category = categoryOf(o);
      if (category === 'solar' && o.visible) {
        o.visible = false;
        roofs.add(o);
      }
      if (!o.visible && category !== 'solar') continue;
      if (category == null) continue;
      if (category === 'station') {
        let syms = symbols.get(o);
        if (syms === undefined) {
          o.updateWorldMatrix(true, true);
          syms = stationSymbols(o);
          symbols.set(o, syms);
        }
        for (const sym of syms) {
          const grow = Math.min(
            Math.max(1, MIN_SYMBOL_PX / (sym.minM * pxPerM)),
            Math.max(1, MAX_SYMBOL_M / sym.maxM),
          );
          const [cx, cz] = sym.center;
          const at = (x: number, z: number) =>
            toSite(o, cx + (x - cx) * grow, cz + (z - cz) * grow);
          for (const t of sym.tris) {
            const c = paintRgb(t.paint);
            for (let k = 0; k < 3; k++) {
              const v = at(t.p[k * 2] ?? 0, t.p[k * 2 + 1] ?? 0);
              triPos.push(v.x, v.y, v.z);
              triColor.push(...c);
            }
          }
          for (const sg of sym.segs) {
            const c = paintRgb(sg.paint);
            const a = at(sg.p[0], sg.p[1]);
            linePos.push(a.x, a.y, a.z);
            const b = at(sg.p[2], sg.p[3]);
            linePos.push(b.x, b.y, b.z);
            lineColor.push(...c, ...c);
          }
        }
        continue;
      }
      let fs = measured.get(o);
      if (fs === undefined) {
        const f = footprintOf(o);
        fs = f == null ? [] : [f];
        measured.set(o, fs);
      }
      for (const f of fs) {
        if (category === 'element' && f.topM < STANDING_M) continue;
        const shape = o.userData[PLAN_SHAPE] as PlanShape | undefined;
        if (shape != null) {
          const crown = 'crown' in shape;
          const fillPaint = rgb(crown ? palette.leaves : palette.building);
          const edge = rgb(outline);
          const areas = 'crown' in shape ? [crownOf(shape.crown, f.box)] : shape.areas;
          for (const [k, area] of areas.entries()) {
            const at = area.map((p) => toSite(o, p.x, p.z).clone());
            for (const face of facesOf(o, area, k)) {
              for (const c of face) {
                const v = at[c];
                if (v == null) continue;
                triPos.push(v.x, v.y, v.z);
                triColor.push(...fillPaint);
              }
            }
            at.forEach((a, k) => {
              const b = at[(k + 1) % at.length];
              if (b == null) return;
              linePos.push(a.x, a.y, a.z, b.x, b.y, b.z);
              lineColor.push(...edge, ...edge);
            });
          }
          continue;
        }
        const { minX, maxX, minZ, maxZ } = f.box;
        const corners = (
          [
            [minX, minZ],
            [maxX, minZ],
            [maxX, maxZ],
            [minX, maxZ],
          ] as const
        ).map(([x, z]) => toSite(o, x, z).clone());
        const paint = FILL[category];
        if (paint != null) {
          const c = rgb(paint(palette));
          for (const k of [0, 1, 2, 0, 2, 3]) {
            const v = corners[k];
            if (v == null) continue;
            triPos.push(v.x, v.y, v.z);
            triColor.push(...c);
          }
        }
        const c = rgb(outline);
        for (let k = 0; k < 4; k++) {
          const a = corners[k];
          const b = corners[(k + 1) % 4];
          if (a == null || b == null) continue;
          linePos.push(a.x, a.y, a.z, b.x, b.y, b.z);
          lineColor.push(...c, ...c);
        }
      }
    }
    // Draws only when something moved or changed color (a rebuild, a zoom, the theme).
    const next = new Float32Array([...triPos, ...triColor, ...linePos, ...lineColor]);
    if (next.length === last.length && next.every((v, i) => v === last[i])) return;
    last = next;
    fillGeometry.setAttribute('position', new THREE.Float32BufferAttribute(triPos, 3));
    fillGeometry.setAttribute('color', new THREE.Float32BufferAttribute(triColor, 3));
    lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
    lineGeometry.setAttribute('color', new THREE.Float32BufferAttribute(lineColor, 3));
  }
  // Measured on each draw, before the renderer gathers its objects (so new buffers upload
  // in the same frame): models move (equipment), rebuild (every edit) and the zoom changes.
  const previous = scene.onBeforeRender.bind(scene);
  scene.onBeforeRender = (renderer, drawn, camera, ...rest) => {
    previous(renderer, drawn, camera, ...rest);
    if (group.visible) update(renderer, camera);
  };

  return {
    setOn(on) {
      group.visible = on;
      if (on) update();
      else {
        for (const o of roofs) o.visible = true;
        roofs.clear();
      }
    },
    dispose() {
      scene.onBeforeRender = previous;
      scene.remove(group);
      fillGeometry.dispose();
      lineGeometry.dispose();
      fillMaterial.dispose();
      lineMaterial.dispose();
    },
  };
}

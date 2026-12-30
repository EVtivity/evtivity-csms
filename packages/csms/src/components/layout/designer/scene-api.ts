// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the site layout designer reads from the 3D scene: the floor point
// under the pointer, the designed element or the movable equipment under it,
// a floor point on screen, and the orbit controls held while a gesture runs.
// Floor points are in the site's own frame (before the site's facing turns
// it), the frame the designed floor is drawn in.

import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { DAYLIGHT } from '../site-layout-daylight';
import { SCENE_COLORS } from '../site-layout-colors';
import { buildElement, type BuilderScene } from './builders';
import { createPlanLayer, type PlanLayer, type PlanPicture } from './plan-layer';
import { createPlanSymbols, type PlanSymbols } from './plan-symbols';
import type { DesignElement, ElementKind } from '@evtivity/lib/site-layout-design';

/** The size of a palette tile picture, in px (drawn at twice that for sharp screens). */
export const THUMBNAIL_PX = { width: 72, height: 54 };
/** Pictures by tile and theme, kept for the page: each is drawn once. */
const thumbnails = new Map<string, string | null>();

export interface FloorPoint {
  x: number;
  z: number;
}

/** Items to look at: their ids, and the middle and size of the ground they take. */
export interface ItemFrame {
  ids: readonly string[];
  at: FloorPoint;
  sizeM: number;
}

/** A pointer position on the page (a pointer or drag event). */
export interface ClientPoint {
  clientX: number;
  clientY: number;
}

/** What is under the pointer: a designed element, or a transformer or energy asset. */
export type DesignerPick =
  | { kind: 'element'; id: string }
  | { kind: 'transformer'; id: string }
  | { kind: 'battery'; id: string }
  | { kind: 'solar'; id: string }
  | { kind: 'station'; id: string }
  | { kind: 'panel'; id: string };

export interface DesignerSceneApi {
  /** The floor point under the pointer (on the ground plane), or null above the horizon. */
  groundAt: (at: ClientPoint) => FloorPoint | null;
  /** The nearest designed element or movable equipment under the pointer. */
  pickAt: (at: ClientPoint) => DesignerPick | null;
  /**
   * The screen box of everything the items draw (`el:` elements, `eq:` equipment),
   * their full height included, in px of the stage; null when none is drawn in front of the camera.
   */
  screenBoxOf: (
    itemIds: readonly string[],
  ) => { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** A floor point `y` meters up on the stage, in px of the stage (null behind the camera). */
  toScreen: (p: FloorPoint, y?: number) => { x: number; y: number } | null;
  /** Holds the orbit controls (a gesture is running) or lets them go. */
  holdCamera: (held: boolean) => void;
  /**
   * A small picture of `element` drawn by its own 3D builder (a PNG data URL),
   * drawn once per `key` and theme; null when it draws nothing.
   */
  thumbnail: (element: DesignElement, key: string) => string | null;
  /** Lays the imported floor plan on the ground, or takes it away (null). */
  setPlan: (plan: PlanPicture | null) => void;
  /**
   * Eases the camera onto items: `at`, the middle of their ground, at the middle
   * height of what they draw (the plate of a sign on a post), framing about
   * `sizeM` meters round it and never less than all of them.
   */
  focusOn: (frame: ItemFrame) => void;
  /** Draws standing equipment and elements as outlined footprints (the 2D plan view), or stops. */
  setPlanSymbols: (on: boolean) => void;
}

/** The user data fields that name what an object of the scene is. */
const ID_FIELDS = [
  'designElementId',
  'transformerId',
  'batteryId',
  'solarId',
  'panelId',
  'stationId',
] as const;

/** `<field>:<id>` of an item id, the way its objects name it in their user data. */
function userDataKeyOf(itemId: string): string | null {
  if (itemId.startsWith('el:')) return `designElementId:${itemId.slice(3)}`;
  const [eq, kind, ...rest] = itemId.split(':');
  if (eq !== 'eq' || kind == null) return null;
  const id = rest.join(':');
  const field = {
    transformer: 'transformerId',
    battery: 'batteryId',
    solar_canopy: 'solarId',
    station: 'stationId',
    panel: 'panelId',
  }[kind];
  return field == null ? null : `${field}:${id}`;
}

/** The signs that stand on a post: what one looks at is the plate at its top. */
const POST_SIGNS: ReadonlySet<ElementKind> = new Set(['road_sign', 'ev_sign']);
/** The part of such a sign its plate takes at most, from the top. */
const SIGN_PLATE_SHARE = 0.3;

/** What one looks at of an item drawn in `box`: the plate of a sign on a post, else all of it. */
export function lookBox(box: THREE.Box3, kind: ElementKind | undefined): THREE.Box3 {
  if (kind == null || !POST_SIGNS.has(kind) || box.isEmpty()) return box;
  const plate = box.clone();
  plate.min.y = box.max.y - (box.max.y - box.min.y) * SIGN_PLATE_SHARE;
  return plate;
}

const cornersOf = (box: THREE.Box3): THREE.Vector3[] =>
  box.isEmpty()
    ? []
    : [0, 1, 2, 3, 4, 5, 6, 7].map(
        (i) =>
          new THREE.Vector3(
            i & 1 ? box.max.x : box.min.x,
            i & 2 ? box.max.y : box.min.y,
            i & 4 ? box.max.z : box.min.z,
          ),
      );

/**
 * The points an object draws, in the world: the box round a turned or round
 * model is far larger than the model. Of many copies of one part, the corners of each.
 */
export function drawnPoints(object: THREE.Object3D): THREE.Vector3[] {
  object.updateWorldMatrix(true, true);
  const points: THREE.Vector3[] = [];
  const copy = new THREE.Matrix4();
  object.traverse((o) => {
    const { geometry } = o as Partial<THREE.Mesh>;
    const position = geometry?.attributes['position'];
    if (geometry == null || position == null) return;
    if (o instanceof THREE.InstancedMesh) {
      if (geometry.boundingBox == null) geometry.computeBoundingBox();
      const corners = cornersOf(geometry.boundingBox ?? new THREE.Box3());
      for (let i = 0; i < o.count; i += 1) {
        o.getMatrixAt(i, copy);
        copy.premultiply(o.matrixWorld);
        for (const c of corners) points.push(c.clone().applyMatrix4(copy));
      }
      return;
    }
    for (let i = 0; i < position.count; i += 1) {
      points.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld));
    }
  });
  return points;
}

export function designerSceneApi(parts: {
  site: THREE.Object3D;
  /** The camera the frame draws with (the plan camera in the 2D plan view). */
  viewCamera: () => THREE.Camera;
  /** Makes a world point the orbit center, easing in to frame `heightM` meters and every point of `whole`. */
  focusAt: (point: THREE.Vector3, heightM: number | null, whole?: readonly THREE.Vector3[]) => void;
  controls: OrbitControls;
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  /** The stage size in CSS px, kept on resize (no layout read per frame). */
  viewSize: () => { width: number; height: number };
  /** The scene's own context, for the builders (kits, materials and textures). */
  builder: BuilderScene & { scene: THREE.Scene };
}): DesignerSceneApi {
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let planLayer: PlanLayer | null = null;
  let planSymbols: PlanSymbols | null = null;
  let boxCache: { key: string; objects: THREE.Object3D[] } | null = null;
  const attached = (o: THREE.Object3D): boolean => {
    let p: THREE.Object3D | null = o;
    while (p != null && p !== parts.site) p = p.parent;
    return p === parts.site;
  };
  /** The objects that draw the items. */
  function objectsOf(itemIds: readonly string[]): THREE.Object3D[] {
    const key = itemIds.join('|');
    // The objects of a selection are found once; a rebuild detaches them, which finds them again.
    // An item asked for before it was built (just placed) is looked for again.
    if (
      boxCache?.key !== key ||
      boxCache.objects.length === 0 ||
      boxCache.objects.some((o) => !attached(o))
    ) {
      const wanted = new Set(itemIds.map(userDataKeyOf).filter((k): k is string => k != null));
      const objects: THREE.Object3D[] = [];
      parts.site.traverse((o) => {
        for (const field of ID_FIELDS) {
          const v: unknown = o.userData[field];
          if (typeof v === 'string' && wanted.has(`${field}:${v}`)) {
            objects.push(o);
            return;
          }
        }
      });
      boxCache = { key, objects };
    }
    return boxCache.objects;
  }
  function setRay(at: ClientPoint): void {
    const rect = parts.canvas.getBoundingClientRect();
    ndc.set(
      ((at.clientX - rect.left) / rect.width) * 2 - 1,
      -((at.clientY - rect.top) / rect.height) * 2 + 1,
    );
    ray.setFromCamera(ndc, parts.viewCamera());
  }
  return {
    groundAt(at) {
      setRay(at);
      const hit = ray.ray.intersectPlane(ground, new THREE.Vector3());
      if (hit == null) return null;
      const local = parts.site.worldToLocal(hit);
      return { x: local.x, z: local.z };
    },
    pickAt(at) {
      setRay(at);
      const hits = ray
        .intersectObjects(parts.site.children, true)
        .filter((h) => h.object.type === 'Mesh' && h.object.visible);
      for (const h of hits) {
        // The first owner up the tree that names what it is.
        for (let o: THREE.Object3D | null = h.object; o != null; o = o.parent) {
          const d = o.userData;
          if (typeof d['designElementId'] === 'string')
            return { kind: 'element', id: d['designElementId'] };
          if (typeof d['transformerId'] === 'string')
            return { kind: 'transformer', id: d['transformerId'] };
          if (typeof d['batteryId'] === 'string') return { kind: 'battery', id: d['batteryId'] };
          if (typeof d['solarId'] === 'string') return { kind: 'solar', id: d['solarId'] };
          if (typeof d['panelId'] === 'string') return { kind: 'panel', id: d['panelId'] };
          if (typeof d['stationId'] === 'string') return { kind: 'station', id: d['stationId'] };
        }
      }
      return null;
    },
    screenBoxOf(itemIds) {
      const box = new THREE.Box3();
      for (const o of objectsOf(itemIds)) box.expandByObject(o);
      if (box.isEmpty()) return null;
      const out = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      const camera = parts.viewCamera();
      const { width: w, height: h } = parts.viewSize();
      for (let i = 0; i < 8; i++) {
        const v = new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z,
        ).project(camera);
        if (v.z >= 1) continue;
        const x = (v.x * 0.5 + 0.5) * w;
        const y = (-v.y * 0.5 + 0.5) * h;
        out.minX = Math.min(out.minX, x);
        out.maxX = Math.max(out.maxX, x);
        out.minY = Math.min(out.minY, y);
        out.maxY = Math.max(out.maxY, y);
      }
      return Number.isFinite(out.minX) ? out : null;
    },
    toScreen(p, y = 0) {
      const v = parts.site.localToWorld(new THREE.Vector3(p.x, y, p.z));
      v.project(parts.viewCamera());
      if (v.z >= 1) return null;
      return {
        x: (v.x * 0.5 + 0.5) * parts.viewSize().width,
        y: (-v.y * 0.5 + 0.5) * parts.viewSize().height,
      };
    },
    holdCamera(held) {
      parts.controls.enabled = !held;
    },
    thumbnail(element, key) {
      const dark = parts.builder.theme.dark;
      const { region, roadSigns } = parts.builder.layout;
      // The signs of a country and its language are part of the picture.
      const words = parts.builder.theme.signs.roadEntrance;
      const cacheKey = [key, dark ? 'dark' : 'light', region, roadSigns ?? region, words].join(':');
      const cached = thumbnails.get(cacheKey);
      if (cached !== undefined) return cached;
      const picture = drawThumbnail(parts.builder, pictured(element), dark);
      thumbnails.set(cacheKey, picture);
      return picture;
    },
    setPlan(plan) {
      if (plan == null && planLayer == null) return;
      planLayer ??= createPlanLayer(parts.builder.scene, parts.site);
      planLayer.set(plan);
    },
    focusOn({ ids, at, sizeM }) {
      const elements = parts.builder.layout.designed?.elements ?? [];
      const box = new THREE.Box3();
      const whole: THREE.Vector3[] = [];
      for (const o of objectsOf(ids)) {
        const id: unknown = o.userData['designElementId'];
        const kind = elements.find((e) => e.id === id)?.kind;
        const points = drawnPoints(o);
        const all = new THREE.Box3().setFromPoints(points);
        const looked = lookBox(all, kind);
        box.union(looked);
        for (const p of looked === all ? points : cornersOf(looked)) whole.push(p);
      }
      const point = parts.site.localToWorld(new THREE.Vector3(at.x, 0, at.z));
      if (!box.isEmpty()) point.y = (box.min.y + box.max.y) / 2;
      parts.focusAt(point, Math.max(1, sizeM), whole);
    },
    setPlanSymbols(on) {
      if (!on && planSymbols == null) return;
      planSymbols ??= createPlanSymbols(
        parts.builder.scene,
        parts.site,
        () => parts.builder.theme.dark,
      );
      planSymbols.setOn(on);
    },
  };
}

/**
 * The pixels of an offscreen picture for a canvas. A render target holds linear
 * light (half floats), its colors already multiplied by their coverage at the
 * edges, its rows bottom up; a canvas takes sRGB bytes, not multiplied, top down.
 */
export function screenPixels(linear: Uint16Array, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const from = ((h - 1 - y) * w + x) * 4;
      const to = (y * w + x) * 4;
      const alpha = Math.min(1, THREE.DataUtils.fromHalfFloat(linear[from + 3] ?? 0));
      if (alpha <= 0) continue;
      for (let c = 0; c < 3; c += 1) {
        const v = Math.min(1, THREE.DataUtils.fromHalfFloat(linear[from + c] ?? 0) / alpha);
        out[to + c] = 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
      }
      out[to + 3] = alpha * 255;
    }
  }
  return out;
}

/**
 * How much of a thin line its tile picture shows, in meters: in a picture 72 px
 * wide a whole 10 m curb is a hairline and a 30 m fence only its posts.
 */
const PICTURE_PIECE_M: Partial<Record<ElementKind, number>> = { wall: 3, fence: 3, curb: 1 };

/** The element as its tile picture shows it: a thin line cut to a short piece. */
export function pictured(element: DesignElement): DesignElement {
  const pieceM = PICTURE_PIECE_M[element.kind];
  if (pieceM == null || element.geometry.type !== 'polyline') return element;
  const [from, to] = element.geometry.points;
  if (from == null || to == null) return element;
  const share = pieceM / Math.hypot(to.x - from.x, to.z - from.z);
  if (share >= 1) return element;
  const end = { x: from.x + (to.x - from.x) * share, z: from.z + (to.z - from.z) * share };
  return {
    ...element,
    geometry: { ...element.geometry, points: [from, end] },
  } as DesignElement;
}

/**
 * Draws an element alone in a small scene of its own, with the scene's
 * environment light, into an offscreen target of the scene's renderer, and
 * reads it back as a PNG. Flat elements (spaces, paint, areas) are seen from
 * high up, standing ones from a three-quarter view.
 */
function drawThumbnail(
  builder: BuilderScene & { scene: THREE.Scene },
  element: DesignElement,
  dark: boolean,
): string | null {
  const group = buildElement(builder, element, dark ? SCENE_COLORS.dark : SCENE_COLORS.light);
  if (group == null) return null;
  const stage = new THREE.Scene();
  stage.environment = builder.scene.environment;
  const sun = new THREE.DirectionalLight(0xffffff, DAYLIGHT.light.sun);
  sun.position.set(4, 10, 6);
  stage.add(sun, group);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const { width, height } = THUMBNAIL_PX;
  const camera = new THREE.PerspectiveCamera(30, width / height, 0.01, 2000);
  // A sign is its face, however short its plate: never shot from above.
  const sign =
    element.kind === 'road_sign' || element.kind === 'ev_sign' || element.kind === 'wall_sign';
  const flat = size.y < 0.4 && !sign;
  const half = Math.tan((camera.fov * Math.PI) / 360);
  if (flat) {
    // From straight above, the element's longer side across the picture.
    if (size.z > size.x) group.rotation.y = Math.PI / 2;
    group.updateMatrixWorld(true);
    box.setFromObject(group);
    box.getSize(size);
    box.getCenter(center);
    const distance = (Math.max(size.x / camera.aspect, size.z) / 2 / half) * 1.15 + size.y;
    camera.up.set(0, 0, -1);
    camera.position.set(center.x, center.y + distance, center.z);
  } else {
    const elevation = (25 * Math.PI) / 180;
    const azimuth = (35 * Math.PI) / 180;
    // A sign is its face: frame the plate at the top of the post.
    if (sign) center.y = box.max.y - size.y * 0.15;
    const radius = sign ? Math.max(0.3, size.y * 0.2) : Math.max(0.3, size.length() / 2);
    const distance = (radius / Math.sin((camera.fov * Math.PI) / 360)) * 1.05;
    camera.position.set(
      center.x + distance * Math.cos(elevation) * Math.sin(azimuth),
      center.y + distance * Math.sin(elevation),
      center.z + distance * Math.cos(elevation) * Math.cos(azimuth),
    );
  }
  camera.lookAt(center);
  const renderer = builder.renderer;
  const w = width * 2;
  const h = height * 2;
  const target = new THREE.WebGLRenderTarget(w, h, { samples: 4, type: THREE.HalfFloatType });
  const before = { target: renderer.getRenderTarget(), alpha: renderer.getClearAlpha() };
  const clear = new THREE.Color();
  renderer.getClearColor(clear);
  try {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(stage, camera);
    const pixels = new Uint16Array(w * h * 4);
    renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx == null) return null;
    const image = ctx.createImageData(w, h);
    image.data.set(screenPixels(pixels, w, h));
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL('image/png');
  } catch (err) {
    console.warn('Drawing a palette tile picture failed, showing its icon', err);
    return null;
  } finally {
    renderer.setRenderTarget(before.target);
    renderer.setClearColor(clear, before.alpha);
    target.dispose();
    stage.remove(group);
  }
}

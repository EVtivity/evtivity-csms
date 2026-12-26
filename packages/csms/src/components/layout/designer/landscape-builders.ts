// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The 3D builders of the landscaping set: garden planting beds and ponds on
// their outlines (resized by their corner handles like the other areas) and
// benches.

import * as THREE from 'three';
import { createBenchKit } from '../site-layout-model-bench';
import { createPondEdgeKit } from '../site-layout-model-pond-edge';
import { createShrubBedKit, type ShrubPlace } from '../site-layout-model-shrub';
import { SCENE_COLORS } from '../site-layout-colors';
import type { Palette } from '../site-layout-scene-types';
import { leafMaterials, type BuilderScene } from './builders';
import { PLANTING_BED, POND, type Point, type ElementOf } from '@evtivity/lib/site-layout-design';

/** The distance from `p` to the nearest edge of the closed outline. */
function edgeDistance(points: readonly Point[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a == null || b == null) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
    best = Math.min(best, Math.hypot(x - a.x - t * dx, z - a.z - t * dz));
  }
  return best;
}

/** Whether `p` lies inside the closed outline (even-odd rule). */
function inside(points: readonly Point[], x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    if (a == null || b == null) continue;
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) hit = !hit;
  }
  return hit;
}

function bounds(points: readonly Point[]): { minX: number; minZ: number; w: number; d: number } {
  const xs = points.map((p) => p.x);
  const zs = points.map((p) => p.z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  return { minX, minZ, w: Math.max(...xs) - minX, d: Math.max(...zs) - minZ };
}

/** A flat outline at height `y`, its UVs in meters from the outline's corner. */
function surface(
  scn: BuilderScene,
  points: readonly Point[],
  material: THREE.Material,
  y: number,
): THREE.Mesh {
  const shape = new THREE.Shape(points.map((p) => new THREE.Vector2(p.x, -p.z)));
  const geometry = scn.track(new THREE.ShapeGeometry(shape));
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

/** A canvas texture of `w` by `d` meters drawn by `draw`, tiled or stretched. */
function canvasTexture(
  scn: BuilderScene,
  wPx: number,
  dPx: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(wPx));
  canvas.height = Math.max(1, Math.round(dPx));
  const ctx = canvas.getContext('2d');
  if (ctx != null) draw(ctx);
  const texture = scn.track(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
  return texture;
}

/** Steel edging along the closed outline: a thin strip standing `height` over grade. */
function edging(
  scn: BuilderScene,
  points: readonly Point[],
  height: number,
  material: THREE.Material,
): THREE.Group {
  const group = new THREE.Group();
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a == null || b == null) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len === 0) continue;
    const strip = scn.box(len + 0.006, height, 0.006, material);
    strip.position.set((a.x + b.x) / 2, height / 2, (a.z + b.z) / 2);
    strip.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    group.add(strip);
  }
  return group;
}

/** The most grid steps the shrub placement walks for one bed. */
const SHRUB_GRID_STEPS = 20000;

/** The shrubs of a bed on a triangular grid, kept `PLANTING_BED.insetM` inside its edge, every third in bloom. */
function shrubPlaces(points: readonly Point[]): ShrubPlace[] {
  const b = PLANTING_BED;
  const box = bounds(points);
  const row = (b.shrubPitchM * Math.sqrt(3)) / 2;
  // A huge outline (an imported draft) would spin through millions of empty grid steps: draw no shrubs.
  if ((box.w / b.shrubPitchM) * (box.d / row) > SHRUB_GRID_STEPS) return [];
  const places: ShrubPlace[] = [];
  let r = 0;
  for (let z = box.minZ + b.insetM; z <= box.minZ + box.d - b.insetM + 1e-6; z += row, r += 1) {
    const shift = r % 2 === 0 ? 0 : b.shrubPitchM / 2;
    for (
      let x = box.minX + b.insetM + shift;
      x <= box.minX + box.w - b.insetM + 1e-6;
      x += b.shrubPitchM
    ) {
      if (!inside(points, x, z) || edgeDistance(points, x, z) < b.insetM - 1e-6) continue;
      places.push({ x, z, y: b.bedM, bloom: places.length % 3 === 2 });
      if (places.length >= b.maxShrubs) return places;
    }
  }
  return places;
}

/** A planting bed: ground cover inside steel edging, low shrubs on mulch, some in bloom. */
export function buildPlantingBed(
  scn: BuilderScene,
  e: ElementOf<'planting_bed'>,
  palette: Palette,
): THREE.Group {
  const pts = e.geometry.points;
  const b = PLANTING_BED;
  const group = new THREE.Group();
  // Mulch with a low, leafy ground cover over it: two layers of leaves with gaps between them.
  group.add(
    surface(
      scn,
      pts,
      scn.M(palette.mulch, { roughness: 1, metalness: 0, surface: 'mulch' }),
      b.bedM,
    ),
  );
  const { leaves, shade } = leafMaterials(scn, palette);
  for (const [layer, material] of [
    [0.03, scn.M(palette.grassDark, { roughness: 0.9, metalness: 0, surface: 'foliage' })],
    [0.07, scn.M(palette.grass, { roughness: 0.9, metalness: 0, surface: 'foliage' })],
  ] as const) {
    group.add(surface(scn, pts, material, b.bedM + layer));
  }
  group.add(
    edging(scn, pts, b.edgingM, scn.M(SCENE_COLORS.signPost, { roughness: 0.6, metalness: 0.25 })),
  );
  const places = shrubPlaces(pts);
  if (places.length > 0) {
    const key = places.map((s) => `${s.x.toFixed(2)},${s.z.toFixed(2)}`).join(';');
    group.add(
      scn.modelOf(
        scn.modelKit(`shrub-bed:${key}`, () => createShrubBedKit(places)),
        'shrub-bed',
        {
          leaves,
          shade,
          // Mulch rings under the shrubs, bare of ground cover.
          mulch: scn.M(palette.mulch, { roughness: 1, metalness: 0, surface: 'mulch' }),
          bloom: scn.M(SCENE_COLORS.bloom, { roughness: 0.8 }),
        },
      ),
    );
  }
  return group;
}

/**
 * The water's color by distance from the edge (`POND`): the shallow margin
 * down to the 150 mm bench, the bench, the 1 in 3 slope to the deep water,
 * drawn on the outline's box.
 */
function pondTexture(
  scn: BuilderScene,
  points: readonly Point[],
  palette: Palette,
): THREE.CanvasTexture {
  const p = POND;
  const box = bounds(points);
  const scale = Math.min(25, 512 / Math.max(box.w, box.d, 1));
  const margin = p.benchDepthM * p.slope;
  const benchEnd = margin + p.benchWidthM;
  const deepFrom = benchEnd + (p.maxDepthM - p.benchDepthM) * p.slope;
  const shallow = new THREE.Color(palette.waterShallow);
  const deep = new THREE.Color(palette.water);
  return canvasTexture(scn, box.w * scale, box.d * scale, (ctx) => {
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    const img = ctx.createImageData(w, h);
    const c = new THREE.Color();
    for (let j = 0; j < h; j += 1) {
      for (let i = 0; i < w; i += 1) {
        const x = box.minX + (i + 0.5) / scale;
        const z = box.minZ + (j + 0.5) / scale;
        const dist = edgeDistance(points, x, z);
        const t =
          dist < margin
            ? 0.1 * (dist / margin)
            : dist < benchEnd
              ? 0.15
              : Math.min(1, 0.15 + (0.85 * (dist - benchEnd)) / (deepFrom - benchEnd));
        c.copy(shallow).lerp(deep, t);
        const o = (j * w + i) * 4;
        img.data[o] = Math.round(c.r * 255);
        img.data[o + 1] = Math.round(c.g * 255);
        img.data[o + 2] = Math.round(c.b * 255);
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });
}

/** A pond: the water with its depth zones, rocks along its edge, reeds on the shallow bench. */
export function buildPond(scn: BuilderScene, e: ElementOf<'pond'>, palette: Palette): THREE.Group {
  const pts = e.geometry.points;
  const p = POND;
  const group = new THREE.Group();
  const box = bounds(pts);
  const texture = pondTexture(scn, pts, palette);
  const water = surface(
    scn,
    pts,
    scn.M('#ffffff', { map: texture, roughness: 0.04, metalness: 0, surface: 'water' }),
    0.02,
  );
  // The shape's UVs run in meters; map them onto the outline's box.
  const uv = water.geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(i, (uv.getX(i) - box.minX) / box.w, (uv.getY(i) + box.minZ + box.d) / box.d);
  }
  group.add(water);
  // Rocks along the edge and reed clumps on the bench, a little inside the edge.
  const rocks: Array<{ x: number; z: number }> = [];
  const reeds: Array<{ x: number; z: number }> = [];
  const benchMid = p.benchDepthM * p.slope + p.benchWidthM / 2;
  let twice = 0;
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    if (b != null) twice += a.x * b.z - b.x * a.z;
  });
  const inward = twice > 0 ? 1 : -1;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a == null || b == null) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len === 0) continue;
    const ux = (b.x - a.x) / len;
    const uz = (b.z - a.z) / len;
    const nx = -uz * inward;
    const nz = ux * inward;
    for (let s = 0; s < len; s += p.rockPitchM) rocks.push({ x: a.x + ux * s, z: a.z + uz * s });
    for (let s = p.reedPitchM / 2; s < len; s += p.reedPitchM) {
      const x = a.x + ux * s + nx * benchMid;
      const z = a.z + uz * s + nz * benchMid;
      if (inside(pts, x, z) && edgeDistance(pts, x, z) > benchMid * 0.7) reeds.push({ x, z });
    }
  }
  const key = pts.map((q) => `${q.x.toFixed(2)},${q.z.toFixed(2)}`).join(';');
  group.add(
    scn.modelOf(
      scn.modelKit(`pond-edge:${key}`, () => createPondEdgeKit(rocks, reeds)),
      'pond-edge',
      {
        rock: scn.M(palette.buildingBase, { roughness: 0.95, metalness: 0, surface: 'concrete' }),
        reed: scn.M(palette.grassLight, { roughness: 0.9, side: THREE.DoubleSide }),
      },
    ),
  );
  return group;
}

/** A bench at its point, facing its turn. */
export function buildBench(scn: BuilderScene, e: ElementOf<'bench'>): THREE.Group {
  const out = new THREE.Group();
  out.position.set(e.geometry.at.x, 0, e.geometry.at.z);
  out.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
  out.add(
    scn.modelOf(scn.modelKit('bench', createBenchKit), 'bench', {
      frame: scn.M(SCENE_COLORS.dark1, { roughness: 0.5, metalness: 0.5 }),
      wood: scn.M(SCENE_COLORS.benchWood, { roughness: 0.75, metalness: 0 }),
    }),
  );
  return out;
}

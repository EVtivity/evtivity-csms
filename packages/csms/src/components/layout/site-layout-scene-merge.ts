// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Merges the fixed parts of many station models into few meshes, and takes one
// station out again without merging the others anew.

import * as THREE from 'three';

import type { SceneSlice } from './site-layout-scene-context';
import type { StationObject } from './site-layout-scene-types';
import { evsePlateLights } from './site-layout-scene-evse-plates';
import { OWN_SHADER, cloneMaterial } from './site-layout-surface';

/** From this many stations, the fixed parts of the station models are merged. */
export const MERGE_STATIONS_FROM = 60;

export function mergesStations(stationCount: number): boolean {
  return stationCount >= MERGE_STATIONS_FROM;
}

/**
 * A copy of a geometry as plain triangles with a position, a normal and a uv
 * each (uv 0 where it had none), ready to concatenate; null for a geometry
 * that is not triangles with positions.
 */
export function flatGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry | null {
  if (!source.hasAttribute('position')) return null;
  const g = source.index != null ? source.toNonIndexed() : source.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  if (!g.hasAttribute('normal')) g.computeVertexNormals();
  if (!g.hasAttribute('uv')) {
    const count = g.getAttribute('position').count;
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  g.clearGroups();
  return g;
}

/** One plain geometry (flatGeometry) at its place in the merged mesh. */
interface MergePart {
  source: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
}

/** The vertices of one station in a merged mesh. */
interface VertexRange {
  start: number;
  count: number;
}

/** One merged mesh: everything of the stations that looks the same. */
interface MergedLook {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  ranges: Map<string, VertexRange[]>;
}

function floats(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array {
  if (attr instanceof THREE.BufferAttribute && attr.array instanceof Float32Array)
    return attr.array;
  const out = new Float32Array(attr.count * attr.itemSize);
  for (let i = 0; i < attr.count; i++) {
    for (let c = 0; c < attr.itemSize; c++) out[i * attr.itemSize + c] = attr.getComponent(i, c);
  }
  return out;
}

/** Writes `part` at its place into the merged arrays, from vertex `at` on. */
function writePart(
  part: MergePart,
  to: { position: Float32Array; normal: Float32Array; uv: Float32Array },
  at: number,
): void {
  const m = part.matrix.elements;
  const n = new THREE.Matrix3().getNormalMatrix(part.matrix).elements;
  const position = floats(part.source.getAttribute('position'));
  const normal = floats(part.source.getAttribute('normal'));
  const count = part.source.getAttribute('position').count;
  for (let i = 0; i < count; i++) {
    const from = i * 3;
    const out = (at + i) * 3;
    const x = position[from] ?? 0;
    const y = position[from + 1] ?? 0;
    const z = position[from + 2] ?? 0;
    to.position[out] = m[0] * x + m[4] * y + m[8] * z + m[12];
    to.position[out + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    to.position[out + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    const nx = normal[from] ?? 0;
    const ny = normal[from + 1] ?? 0;
    const nz = normal[from + 2] ?? 0;
    const tx = n[0] * nx + n[3] * ny + n[6] * nz;
    const ty = n[1] * nx + n[4] * ny + n[7] * nz;
    const tz = n[2] * nx + n[5] * ny + n[8] * nz;
    const length = Math.hypot(tx, ty, tz);
    const scale = length > 0 ? 1 / length : 0;
    to.normal[out] = tx * scale;
    to.normal[out + 1] = ty * scale;
    to.normal[out + 2] = tz * scale;
  }
  to.uv.set(floats(part.source.getAttribute('uv')), at * 2);
}

/**
 * The geometry of a merged mesh: what stays of `old` (the ranges of the
 * stations still in it, moved together) followed by the parts of `added`.
 */
export function mergedGeometry(
  old: {
    geometry: THREE.BufferGeometry;
    ranges: ReadonlyMap<string, readonly VertexRange[]>;
  } | null,
  added: ReadonlyMap<string, readonly MergePart[]>,
): { geometry: THREE.BufferGeometry; ranges: Map<string, VertexRange[]> } {
  const ranges = new Map<string, VertexRange[]>();
  let total = 0;
  for (const list of old?.ranges.values() ?? []) for (const r of list) total += r.count;
  for (const parts of added.values()) {
    for (const p of parts) total += p.source.getAttribute('position').count;
  }
  const to = {
    position: new Float32Array(total * 3),
    normal: new Float32Array(total * 3),
    uv: new Float32Array(total * 2),
  };
  let at = 0;
  const note = (id: string, count: number): void => {
    const list = ranges.get(id) ?? [];
    list.push({ start: at, count });
    ranges.set(id, list);
    at += count;
  };
  for (const [id, list] of old?.ranges ?? []) {
    for (const r of list) {
      for (const [name, size] of [
        ['position', 3],
        ['normal', 3],
        ['uv', 2],
      ] as const) {
        const from = floats((old as NonNullable<typeof old>).geometry.getAttribute(name));
        to[name].set(from.subarray(r.start * size, (r.start + r.count) * size), at * size);
      }
      note(id, r.count);
    }
  }
  for (const [id, parts] of added) {
    for (const p of parts) {
      writePart(p, to, at);
      note(id, p.source.getAttribute('position').count);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(to.position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(to.normal, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(to.uv, 2));
  geometry.computeBoundingSphere();
  return { geometry, ranges };
}

/**
 * This many stations built on their own beside the merged ones stay so; one
 * more merges them too. A live status change then builds one station, and the
 * draw calls stay few.
 */
export const MAX_UNMERGED_STATIONS = 8;

type MergeCtx = SceneSlice<
  'built' | 'objects' | 'site',
  'disposeMerge' | 'mergeStations' | 'unmergeStation'
>;

/**
 * The user data field where a merged charger body (`userData.model`) keeps the
 * box of its merged parts in its station's frame (a THREE.Box3): the 2D plan
 * symbols draw the body from it once its meshes are gone.
 */
export const MERGED_BODY_BOX = 'mergedBodyBox';

/** A merged part lower than this lies on the ground (paving, paint): not in its body's box. */
const BODY_GROUND_M = 0.25;
/** What of a charger lies higher than this hangs over the ground (a cable arm, a boom), no tall cabinet. */
const OVERHEAD_M = 3;

/**
 * The part of a mesh that stands on the ground, for the box of its charger body: its corners up to
 * `OVERHEAD_M`. One mesh often holds the cabinet, the mast and the arms over the bays, so its whole
 * box (`bounds`, moved by `matrix` like the mesh) would show the charger beside where it stands.
 */
export function standingBox(
  geometry: THREE.BufferGeometry,
  matrix: THREE.Matrix4,
  bounds: THREE.Box3,
): THREE.Box3 {
  if (bounds.max.y <= OVERHEAD_M) return bounds.clone();
  const box = new THREE.Box3();
  const at = geometry.getAttribute('position');
  const corner = new THREE.Vector3();
  for (let i = 0; i < at.count; i += 1) {
    corner.fromBufferAttribute(at, i).applyMatrix4(matrix);
    if (corner.y <= OVERHEAD_M) box.expandByPoint(corner);
  }
  return box;
}

/** The top object of the EVSE plate `o` is part of (the plate group the scene keeps). */
function plateRoot(o: THREE.Object3D): THREE.Object3D | null {
  let root: THREE.Object3D | null = null;
  for (let p: THREE.Object3D | null = o; p != null; p = p.parent) {
    if (p.userData['evsePlate'] !== true) break;
    root = p;
  }
  return root;
}

/** The models (`userData.model`: a charger body, a gland on it) of station `group` that `o` is part of. */
function modelsAbove(o: THREE.Object3D, group: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  for (let p: THREE.Object3D | null = o; p != null && p !== group; p = p.parent) {
    if (typeof p.userData['model'] === 'string') out.push(p);
  }
  return out;
}

export function installMerge(scn: MergeCtx): void {
  // The merged meshes by look, and what each merged station owns (its pick boxes).
  const looks = new Map<string, MergedLook>();
  const members = new Map<string, THREE.BufferGeometry[]>();
  const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });

  function dropLook(key: string, look: MergedLook): void {
    look.mesh.removeFromParent();
    look.mesh.geometry.dispose();
    look.mesh.material.dispose();
    looks.delete(key);
  }

  function unmergeStation(id: string): void {
    const boxes = members.get(id);
    if (boxes == null) return;
    members.delete(id);
    for (const box of boxes) box.dispose();
    for (const [key, look] of [...looks]) {
      const ranges = look.ranges.get(id);
      if (ranges == null) continue;
      look.ranges.delete(id);
      if (look.ranges.size === 0) {
        dropLook(key, look);
        continue;
      }
      // Its triangles shrink to nothing; the space goes with the next merge.
      const position = look.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (const r of ranges) {
        position.array.fill(0, r.start * 3, (r.start + r.count) * 3);
        position.addUpdateRange(r.start * 3, r.count * 3);
      }
      position.needsUpdate = true;
    }
  }
  scn.unmergeStation = unmergeStation;

  function disposeMerge(): void {
    for (const [key, look] of [...looks]) dropLook(key, look);
    for (const boxes of members.values()) for (const box of boxes) box.dispose();
    members.clear();
    hitMaterial.dispose();
  }
  scn.disposeMerge = disposeMerge;

  // What makes two materials draw the same: merged meshes share the first one.
  function materialKey(m: THREE.Material): string {
    // Only standard materials carry these; a basic material leaves them out.
    const std = m as Partial<
      Pick<
        THREE.MeshStandardMaterial,
        'color' | 'emissive' | 'emissiveIntensity' | 'roughness' | 'metalness' | 'map'
      >
    >;
    return [
      m.type,
      std.color?.getHexString() ?? '',
      std.emissive?.getHexString() ?? '',
      String(std.emissiveIntensity ?? ''),
      String(std.roughness ?? ''),
      String(std.metalness ?? ''),
      std.map?.uuid ?? '',
      String(m.transparent),
      String(m.opacity),
      String(m.side),
      String(m.depthWrite),
      String(m.blending),
      String(m.polygonOffset),
      String(m.toneMapped),
      String(m.userData[OWN_SHADER] ?? ''),
    ].join('|');
  }

  // Merges the fixed parts of every station model into one mesh per look,
  // so a site of 200 stations takes a few dozen draw calls instead of
  // thousands. A pulsing or blinking status light, the charging glow,
  // the selection ring, the charge flow tubes and every additive halo stay
  // separate (they animate or change). Each station keeps an invisible box to pick it by; its group
  // stays where it was, so labels and the popup still follow it.
  function mergeStations(): void {
    const loose = [...scn.objects].filter(([id]) => !members.has(id));
    if (members.size === 0 || loose.length > MAX_UNMERGED_STATIONS) mergeInto(loose);
    for (const look of looks.values()) scn.site.add(look.mesh);
  }
  scn.mergeStations = mergeStations;

  /** Merges the parts of `stations` into the meshes there are, adding a mesh per new look. */
  function mergeInto(stations: ReadonlyArray<[string, StationObject]>): void {
    scn.site.updateMatrixWorld(true);
    const siteInverse = new THREE.Matrix4().copy(scn.site.matrixWorld).invert();
    const buckets = new Map<
      string,
      { material: THREE.Material; parts: Map<string, MergePart[]>; cast: boolean }
    >();
    // Most stations share their model geometries: each is flattened once.
    const flats = new Map<THREE.BufferGeometry, THREE.BufferGeometry | null>();
    const flat = (source: THREE.BufferGeometry): THREE.BufferGeometry | null => {
      let out = flats.get(source);
      if (out === undefined) {
        out = flatGeometry(source);
        out?.computeBoundingBox();
        flats.set(source, out);
      }
      return out;
    };
    // A steady EVSE light merges with its plate; a pulsing or blinking one animates.
    const animatedLights = new Set<THREE.Material>();
    for (const e of evsePlateLights(scn, scn.built)) {
      const lamp = e.station.evseLamps?.[e.index];
      if (e.station.lit && (lamp?.pulsing === true || lamp?.blinking === true)) {
        animatedLights.add(e.light);
      }
    }
    for (const [id, obj] of stations) {
      const boxes: THREE.BufferGeometry[] = [];
      members.set(id, boxes);
      // A steady status light merges too; a pulsing one (charging) animates.
      const keep = new Set<THREE.Material>([obj.ring.material]);
      if (obj.station.pulsing || obj.station.blinking) keep.add(obj.light);
      if (obj.glow != null) keep.add(obj.glow.strip).add(obj.glow.halo);
      const groupInverse = new THREE.Matrix4().copy(obj.group.matrixWorld).invert();
      const bounds = new THREE.Box3();
      const merged: THREE.Object3D[] = [];
      const wholes = new Map<THREE.Object3D, THREE.Box3>();
      // The plates whose fixed parts merge: each keeps an invisible box to pick it by.
      const plates = new Map<THREE.Object3D, THREE.Box3>();
      const addToBucket = (
        o: THREE.Object3D,
        material: THREE.Material,
        part: THREE.BufferGeometry,
      ) => {
        const key = materialKey(material);
        const bucket = buckets.get(key) ?? {
          material,
          parts: new Map<string, MergePart[]>(),
          cast: false,
        };
        const parts = bucket.parts.get(id) ?? [];
        parts.push({ source: part, matrix: siteInverse.clone().multiply(o.matrixWorld) });
        bucket.parts.set(id, parts);
        bucket.cast ||= o.castShadow;
        buckets.set(key, bucket);
        merged.push(o);
      };
      obj.group.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const material = o.material as THREE.Material | THREE.Material[];
        if (Array.isArray(material) || keep.has(material)) return;
        if (material.blending === THREE.AdditiveBlending || o.userData['ring'] === true) return;
        // The charge flow tubes animate their own texture and draw over the cable.
        if (o.userData['chargeFlow'] === true) return;
        // The EVSE plates merge too, each picked by an invisible box for its label;
        // an animated light stays a mesh of its own.
        if (o.userData['evsePlate'] === true || o.userData['evseLight'] === true) {
          if (animatedLights.has(material)) return;
          const part = flat(o.geometry as THREE.BufferGeometry);
          if (part == null) return;
          const plate = o.userData['evseLight'] === true ? null : plateRoot(o);
          if (plate != null) {
            const inverse = new THREE.Matrix4().copy(plate.matrixWorld).invert();
            const box = plates.get(plate) ?? new THREE.Box3();
            if (part.boundingBox != null) {
              box.union(part.boundingBox.clone().applyMatrix4(inverse.multiply(o.matrixWorld)));
            }
            plates.set(plate, box);
          }
          addToBucket(o, material, part);
          return;
        }
        // The box number plates of unit chargers stay pickable for their label.
        if (o.userData['unitPlate'] === true) return;
        // A German charging sign stays pickable for its meaning label.
        if (o.userData['parkingSign'] === true) return;
        const part = flat(o.geometry as THREE.BufferGeometry);
        if (part == null) return;
        if (part.boundingBox != null) {
          const toStation = groupInverse.clone().multiply(o.matrixWorld);
          const inStation = part.boundingBox.clone().applyMatrix4(toStation);
          bounds.union(inStation);
          // The charger body keeps the box of its parts for the 2D plan symbols.
          const basic = material instanceof THREE.MeshBasicMaterial;
          if (!basic && inStation.max.y >= BODY_GROUND_M) {
            const standing = standingBox(part, toStation, inStation);
            for (const body of modelsAbove(o, obj.group)) {
              const box = body.userData[MERGED_BODY_BOX] as THREE.Box3 | undefined;
              if (box == null) body.userData[MERGED_BODY_BOX] = standing.clone();
              else box.union(standing);
              const whole = wholes.get(body);
              if (whole == null) wholes.set(body, inStation.clone());
              else whole.union(inStation);
            }
          }
        }
        addToBucket(o, material, part);
      });
      // A body that hangs as a whole (a pantograph under a roof) has only its whole box.
      for (const [body, whole] of wholes) {
        const box = body.userData[MERGED_BODY_BOX] as THREE.Box3;
        if (box.isEmpty()) box.copy(whole);
      }
      for (const o of merged) o.removeFromParent();
      for (const [plate, box] of plates) {
        if (box.isEmpty()) continue;
        const hit = new THREE.Mesh(
          new THREE.BoxGeometry(...box.getSize(new THREE.Vector3()).toArray()),
          hitMaterial,
        );
        boxes.push(hit.geometry);
        hit.position.copy(box.getCenter(new THREE.Vector3()));
        hit.userData['evsePlate'] = true;
        hit.userData['stationId'] = id;
        plate.add(hit);
      }
      if (!bounds.isEmpty()) {
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());
        const hit = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), hitMaterial);
        boxes.push(hit.geometry);
        hit.position.copy(center);
        hit.userData['stationId'] = id;
        obj.group.add(hit);
      }
    }
    for (const [key, bucket] of buckets) {
      const look = looks.get(key);
      const { geometry, ranges } = mergedGeometry(
        look == null ? null : { geometry: look.mesh.geometry, ranges: look.ranges },
        bucket.parts,
      );
      if (look != null) {
        look.mesh.geometry.dispose();
        look.mesh.geometry = geometry;
        look.mesh.castShadow ||= bucket.cast;
        look.ranges = ranges;
        continue;
      }
      // A material of its own: the one it is like goes with its station.
      const mesh = new THREE.Mesh(geometry, cloneMaterial(bucket.material));
      mesh.castShadow = bucket.cast;
      mesh.receiveShadow = true;
      mesh.raycast = () => undefined;
      looks.set(key, { mesh, ranges });
    }
    for (const g of flats.values()) g?.dispose();
  }
}

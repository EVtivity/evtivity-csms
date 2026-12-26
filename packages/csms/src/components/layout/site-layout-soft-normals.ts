// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as THREE from 'three';

/**
 * Shades the rounded edges of an extruded part as round: a vertex takes the
 * mean normal of the faces meeting there within `creaseDeg` of its own face,
 * weighted by their area, so a large flat panel stays flat and the narrow
 * strips of its rounded edge run smoothly from one face to the next. 46
 * degrees covers the 45 degree steps of a two step bevel and keeps square
 * edges sharp. It adds no triangle. Returns the geometry without an index.
 */
export function softNormals(source: THREE.BufferGeometry, creaseDeg = 46): THREE.BufferGeometry {
  const g = source.index != null ? source.toNonIndexed() : source;
  if (g !== source) source.dispose();
  const pos = g.getAttribute('position');
  const faces = pos.count / 3;
  // Face normals, their length twice the face's area.
  const face = new Float32Array(faces * 3);
  const unit = new Float32Array(faces * 3);
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let f = 0; f < faces; f += 1) {
    a.fromBufferAttribute(pos, f * 3);
    b.fromBufferAttribute(pos, f * 3 + 1).sub(a);
    c.fromBufferAttribute(pos, f * 3 + 2).sub(a);
    b.cross(c);
    b.toArray(face, f * 3);
    b.normalize().toArray(unit, f * 3);
  }
  const at = new Map<string, number[]>();
  const keys: string[] = [];
  const grid = (v: number): number => Math.round(v * 1e5) + 0;
  for (let i = 0; i < pos.count; i += 1) {
    const key = `${String(grid(pos.getX(i)))},${String(grid(pos.getY(i)))},${String(grid(pos.getZ(i)))}`;
    keys.push(key);
    const list = at.get(key);
    const f = Math.floor(i / 3);
    if (list == null) at.set(key, [f]);
    else list.push(f);
  }
  const limit = Math.cos((creaseDeg * Math.PI) / 180);
  const normal = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    const f = Math.floor(i / 3) * 3;
    const [ux, uy, uz] = [unit[f] ?? 0, unit[f + 1] ?? 0, unit[f + 2] ?? 0];
    let [x, y, z] = [0, 0, 0];
    for (const other of at.get(keys[i] ?? '') ?? []) {
      const o = other * 3;
      const dot = ux * (unit[o] ?? 0) + uy * (unit[o + 1] ?? 0) + uz * (unit[o + 2] ?? 0);
      if (dot < limit) continue;
      x += face[o] ?? 0;
      y += face[o + 1] ?? 0;
      z += face[o + 2] ?? 0;
    }
    const length = Math.hypot(x, y, z);
    normal.set(length > 0 ? [x / length, y / length, z / length] : [ux, uy, uz], i * 3);
  }
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  return g;
}

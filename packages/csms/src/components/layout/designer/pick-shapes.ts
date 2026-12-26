// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Invisible shapes that catch the pointer in place of a model with gaps, so a
// click between two pickets, through a mesh or between the leaves of a crown
// still finds the element. They are never drawn (`material.visible` false).

import * as THREE from 'three';
import type { PolylineGeometry } from '@evtivity/lib/site-layout-design';
import type { SceneCtx } from '../site-layout-scene-context';

type PickScene = Pick<SceneCtx, 'track'>;

/** The name of a pick shape: the 2D plan symbol counts it as the model's own size. */
export const PICK_SHAPE = 'pick';

/** One invisible shape; place it like any mesh. */
export function pickShape(scn: PickScene, geometry: THREE.BufferGeometry): THREE.Mesh {
  const mesh = new THREE.Mesh(
    scn.track(geometry),
    scn.track(new THREE.MeshBasicMaterial({ visible: false })),
  );
  mesh.name = PICK_SHAPE;
  return mesh;
}

/** The drawn parts of a model no longer catch the pointer: its pick shapes stand in for them. */
export function unpickable(model: THREE.Object3D): void {
  model.traverse((o) => {
    if (o instanceof THREE.Mesh && o.name !== PICK_SHAPE) o.raycast = () => undefined;
  });
}

/** A box on each segment of a line, at its full width and `height` high (fences). */
export function pickAlongLine(
  scn: PickScene,
  g: PolylineGeometry,
  height: number,
  widthM: number = g.widthM,
): THREE.Group {
  const group = new THREE.Group();
  for (let i = 1; i < g.points.length; i += 1) {
    const a = g.points[i - 1];
    const b = g.points[i];
    if (a == null || b == null) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length === 0) continue;
    const box = pickShape(scn, new THREE.BoxGeometry(length + widthM, height, widthM));
    box.position.set((a.x + b.x) / 2, height / 2, (a.z + b.z) / 2);
    box.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    group.add(box);
  }
  return group;
}

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The hover of a German charging sign (Zeichen 314 with plate 1050-32): the
// sign shows its official German text, and hovering it shows its meaning in
// the viewer's language. The scene marks those
// sign meshes `parkingSign` and keeps them out of the station merge; a hover
// reports `sign:<stationId>` through `onEquipmentHover`, and the label points
// at the top of the sign the pointer is on.

import * as THREE from 'three';

const SIGN_HOVER_PREFIX = 'sign:';

/** The hover key of a station's German charging sign (`onEquipmentHover`). */
export function parkingSignHoverKey(stationId: string): string {
  return `${SIGN_HOVER_PREFIX}${stationId}`;
}

/** The station a sign hover key names, or null for any other key. */
export function parseParkingSignHoverKey(key: string | null): string | null {
  if (key?.startsWith(SIGN_HOVER_PREFIX) !== true) return null;
  const id = key.slice(SIGN_HOVER_PREFIX.length);
  return id === '' ? null : id;
}

/** The sign object under the pointer per station, of the build it was picked in. */
const hoveredByScene = new WeakMap<
  object,
  { built: unknown; signs: Map<string, THREE.Object3D> }
>();

/** The outermost object marked `parkingSign` that holds `o`, or null. */
function signRoot(o: THREE.Object3D): THREE.Object3D | null {
  let found: THREE.Object3D | null = null;
  for (let at: THREE.Object3D | null = o; at != null; at = at.parent) {
    if (at.userData['parkingSign'] === true) found = at;
  }
  return found;
}

/**
 * The hover key of `stationId`'s German sign when the nearest visible part of
 * the station the ray meets is that sign, else null. The invisible hit box a
 * merged station keeps for clicks does not hide the sign.
 */
export function pickParkingSign(
  scene: object,
  built: unknown,
  group: THREE.Object3D | undefined,
  ray: THREE.Raycaster,
  stationId: string,
): string | null {
  if (group == null) return null;
  const nearest = ray.intersectObject(group, true).find((h) => {
    if (!(h.object instanceof THREE.Mesh) || h.object.userData['ring'] === true) return false;
    const material = h.object.material as THREE.Material | THREE.Material[];
    return Array.isArray(material) || material.visible;
  });
  const sign = nearest == null ? null : signRoot(nearest.object);
  if (sign == null) return null;
  const held = hoveredByScene.get(scene);
  const entry =
    held != null && held.built === built
      ? held
      : { built, signs: new Map<string, THREE.Object3D>() };
  hoveredByScene.set(scene, entry);
  entry.signs.set(stationId, sign);
  return parkingSignHoverKey(stationId);
}

/** Where the meaning label of a hovered sign points: just above its top, in world space. */
export function parkingSignAnchor(
  scene: object,
  built: unknown,
  stationId: string,
): THREE.Vector3 | null {
  const entry = hoveredByScene.get(scene);
  const sign = entry != null && entry.built === built ? entry.signs.get(stationId) : undefined;
  if (sign == null) return null;
  const box = new THREE.Box3().setFromObject(sign);
  if (box.isEmpty()) return null;
  return new THREE.Vector3(
    (box.min.x + box.max.x) / 2,
    box.max.y + 0.05,
    (box.min.z + box.max.z) / 2,
  );
}

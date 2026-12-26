// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The imported floor plan on the 3D ground: one textured quad in the site's
// frame, laid where its calibration puts the picture's corners. It lives in
// the scene root, not the site group (a scene rebuild clears that group), and
// takes the site group's transform on every draw.

import * as THREE from 'three';
import { planToSite, type Calibration } from '@evtivity/lib/site-layout-design';

/** Over the paving (0.012 m) and under the paint (0.02 m), so markings drawn over the plan show. */
const PLAN_Y = 0.016;

export interface PlanPicture {
  image: ImageBitmap;
  widthPx: number;
  heightPx: number;
  calibration: Calibration;
  opacity: number;
}

export interface PlanLayer {
  set: (plan: PlanPicture | null) => void;
  dispose: () => void;
}

export function createPlanLayer(scene: THREE.Scene, site: THREE.Object3D): PlanLayer {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
  // Picture pixel (0, 0) is texture (0, 0): the texture is not flipped.
  geometry.setAttribute(
    'uv',
    new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2),
  );
  geometry.setIndex([0, 2, 1, 0, 3, 2]);
  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.visible = false;
  mesh.renderOrder = 1;
  mesh.onBeforeRender = () => {
    mesh.matrixWorld.copy(site.matrixWorld);
  };
  scene.add(mesh);
  let texture: THREE.Texture | null = null;
  let image: ImageBitmap | null = null;

  return {
    set(plan) {
      if (plan == null) {
        mesh.visible = false;
        return;
      }
      if (plan.image !== image) {
        texture?.dispose();
        image = plan.image;
        texture = new THREE.Texture(plan.image);
        texture.flipY = false;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 8;
        texture.needsUpdate = true;
        material.map = texture;
        material.needsUpdate = true;
      }
      const corners = [
        { x: 0, y: 0 },
        { x: plan.widthPx, y: 0 },
        { x: plan.widthPx, y: plan.heightPx },
        { x: 0, y: plan.heightPx },
      ].map((px) => planToSite(plan.calibration, px));
      const position = geometry.getAttribute('position') as THREE.BufferAttribute;
      corners.forEach((p, i) => {
        position.setXYZ(i, p.x, PLAN_Y, p.z);
      });
      position.needsUpdate = true;
      geometry.computeBoundingSphere();
      material.opacity = plan.opacity;
      mesh.visible = true;
    },
    dispose() {
      scene.remove(mesh);
      texture?.dispose();
      material.dispose();
      geometry.dispose();
    },
  };
}

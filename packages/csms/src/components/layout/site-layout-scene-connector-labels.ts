// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The EN 17186 connector labels of the 3D site scene
// (regions/eu/site-layout-model-en17186-label.ts): a hexagon next to each
// socket-outlet and each holstered vehicle connector of a charger in a region
// that labels them, one face texture per letter and role per build.

import * as THREE from 'three';
import { regionProfile } from './regions';
import {
  EN17186_LABEL,
  EN17186_LABEL_PX,
  createEn17186LabelKit,
  drawEn17186Label,
  en17186Colors,
  en17186FaceZ,
  en17186Letter,
  type En17186Role,
} from './regions/eu/site-layout-model-en17186-label';
import type { ConnectorKind } from './site-layout-connectors';
import type { Vec3 } from './site-layout-model-kit';
import type { SceneSlice } from './site-layout-scene-context';
import { SIGN_FONT_FAMILY } from './site-layout-signs';

type ConnectorLabelsCtx = SceneSlice<
  'M' | 'built' | 'layout' | 'modelKit' | 'modelOf' | 'shared' | 'track',
  'addConnectorLabel'
>;

export function installConnectorLabels(scn: ConnectorLabelsCtx): void {
  // The face materials of this build, by letter and role.
  let faces: { built: unknown; byKey: Map<string, THREE.Material | null> } | null = null;
  function face(letter: string, role: En17186Role): THREE.Material | null {
    if (faces?.built !== scn.built) faces = { built: scn.built, byKey: new Map() };
    const key = `${letter}:${role}`;
    const { byKey } = faces;
    if (byKey.has(key)) return byKey.get(key) ?? null;
    return scn.shared(() => {
      const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
      const ctx = canvas?.getContext('2d') ?? null;
      let material: THREE.Material | null = null;
      // fail-open: without a 2D context the label shows its plain plate
      if (canvas != null && ctx != null) {
        canvas.width = EN17186_LABEL_PX.width;
        canvas.height = EN17186_LABEL_PX.height;
        drawEn17186Label(ctx, letter, role, SIGN_FONT_FAMILY);
        const texture = scn.track(new THREE.CanvasTexture(canvas));
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 8;
        material = scn.track(
          new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false }),
        );
      }
      byKey.set(key, material);
      return material;
    });
  }

  /**
   * The label of a connector of `kind` at `at` on the face of `g`, facing +z
   * turned `turnY` about y and tilted `tiltX` about x (a curved fascia): only in a region that labels connectors
   * (`RegionProfile.connectorLabels`) and for a kind with a letter; null otherwise.
   */
  function addConnectorLabel(
    g: THREE.Object3D,
    kind: ConnectorKind,
    role: En17186Role,
    at: Vec3,
    turnY = 0,
    tiltX = 0,
  ): THREE.Group | null {
    if (regionProfile(scn.layout.region).connectorLabels !== 'en17186') return null;
    const letter = en17186Letter(kind);
    if (letter == null) return null;
    const label = scn.modelOf(
      scn.modelKit('en17186-label', createEn17186LabelKit),
      'en17186-label',
      {
        plate: scn.M(en17186Colors(role).ink, { roughness: 0.5 }),
      },
    );
    const material = face(letter, role);
    if (material != null) {
      const plane = new THREE.Mesh(
        scn.track(new THREE.PlaneGeometry(EN17186_LABEL.widthM, EN17186_LABEL.heightM)),
        material,
      );
      plane.position.z = en17186FaceZ();
      label.add(plane);
    }
    label.userData['en17186'] = `${letter}:${role}`;
    label.position.set(at[0], at[1], at[2]);
    label.rotation.set(tiltX, turnY, 0, 'YXZ');
    g.add(label);
    return label;
  }
  scn.addConnectorLabel = addConnectorLabel;
}

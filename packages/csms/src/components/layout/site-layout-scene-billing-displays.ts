// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The billing displays of a charger in the 3D site scene: the AFIR price
// display of a DC charger with the station's tariff
// (regions/eu/site-layout-model-price-display.ts) and
// the Eichrecht meter display with its public key label of each German EVSE
// (regions/de/site-layout-model-eichrecht-display.ts). One face texture of
// each per build (of the price display, one per shown price).

import * as THREE from 'three';
import { regionProfile } from './regions';
import {
  EICHRECHT_DISPLAY,
  EICHRECHT_PX,
  PUBLIC_KEY_LABEL,
  createEichrechtDisplayKit,
  createPublicKeyLabelKit,
  drawEichrechtLcd,
  drawPublicKeyLabel,
  eichrechtLcdFaceZ,
  publicKeyFaceZ,
  type EichrechtContext,
  type EichrechtMount,
} from './regions/de/site-layout-model-eichrecht-display';
import {
  PRICE_DISPLAY_PX,
  createPriceDisplayKit,
  drawPriceDisplay,
  priceDisplayFace,
  priceDisplayFaceZ,
  type PriceDisplayTexts,
} from './regions/eu/site-layout-model-price-display';
import type { Vec3 } from './site-layout-model-kit';
import type { SceneSlice } from './site-layout-scene-context';
import { SIGN_FONT_FAMILY } from './site-layout-signs';

type BillingDisplaysCtx = SceneSlice<
  'M' | 'built' | 'layout' | 'modelKit' | 'modelOf' | 'shared' | 'track',
  'addPriceDisplay' | 'addEichrechtDisplays'
>;

type FaceKey = 'lcd' | 'key' | `price:${string}`;

export function installBillingDisplays(scn: BillingDisplaysCtx): void {
  // The face materials of this build.
  let faces: { built: unknown; byKey: Map<FaceKey, THREE.Material | null> } | null = null;
  function face(key: FaceKey, texts?: PriceDisplayTexts): THREE.Material | null {
    if (faces?.built !== scn.built) faces = { built: scn.built, byKey: new Map() };
    const { byKey } = faces;
    if (byKey.has(key)) return byKey.get(key) ?? null;
    return scn.shared(() => {
      const canvas = typeof document === 'undefined' ? null : document.createElement('canvas');
      const ctx = canvas?.getContext('2d') ?? null;
      let material: THREE.Material | null = null;
      // fail-open: without a 2D context the part shows its plain face
      if (canvas != null && ctx != null) {
        const price = key.startsWith('price:');
        const size = price
          ? PRICE_DISPLAY_PX
          : key === 'lcd'
            ? EICHRECHT_PX.lcd
            : { width: EICHRECHT_PX.label, height: EICHRECHT_PX.label };
        canvas.width = size.width;
        canvas.height = size.height;
        const draw = ctx as EichrechtContext;
        if (price) drawPriceDisplay(draw, SIGN_FONT_FAMILY, texts);
        else if (key === 'lcd') drawEichrechtLcd(draw, SIGN_FONT_FAMILY);
        else drawPublicKeyLabel(draw);
        const texture = scn.track(new THREE.CanvasTexture(canvas));
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 8;
        material = scn.track(new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
      }
      byKey.set(key, material);
      return material;
    });
  }

  function facePlane(
    key: FaceKey,
    w: number,
    h: number,
    z: number,
    y = 0,
    texts?: PriceDisplayTexts,
  ): THREE.Mesh | null {
    const material = face(key, texts);
    if (material == null) return null;
    const plane = new THREE.Mesh(scn.track(new THREE.PlaneGeometry(w, h)), material);
    plane.position.set(0, y, z);
    return plane;
  }

  /**
   * The AFIR price display at `at` on the face of `g`, facing +z, showing
   * `texts` (the station's tariff), dashes without them. One face per text.
   */
  function addPriceDisplay(g: THREE.Object3D, at: Vec3, texts?: PriceDisplayTexts): THREE.Group {
    const plate = scn.modelOf(
      scn.modelKit('price-display', createPriceDisplayKit),
      'price-display',
      {
        frame: scn.M('#1f2328', { roughness: 0.5 }),
        face: scn.M('#f4f4f0', { roughness: 0.6 }),
      },
    );
    const f = priceDisplayFace();
    const plane = facePlane(
      `price:${texts?.perKwh ?? ''}|${texts?.perMinute ?? ''}`,
      f.widthM,
      f.heightM,
      priceDisplayFaceZ(),
      0,
      texts,
    );
    if (plane != null) plate.add(plane);
    plate.userData['priceDisplay'] = true;
    plate.position.set(at[0], at[1], at[2]);
    g.add(plate);
    return plate;
  }

  /**
   * The Eichrecht meter display and public key label of each EVSE at its
   * mount, only in a region whose profile asks for them (`RegionProfile.eichrecht`).
   */
  function addEichrechtDisplays(
    g: THREE.Object3D,
    mounts: readonly EichrechtMount[],
  ): THREE.Group[] {
    if (!regionProfile(scn.layout.region).eichrecht) return [];
    const mats = {
      bezel: scn.M('#2b2f33', { roughness: 0.55 }),
      lcd: scn.M('#b9c4a6', { roughness: 0.3 }),
      led: scn.M('#c8312a', { emissive: '#c8312a', emissiveIntensity: 0.6 }),
      label: scn.M('#ffffff', { roughness: 0.7 }),
    };
    return mounts.map((m, evse) => {
      const parts = new THREE.Group();
      const display = scn.modelOf(
        scn.modelKit('eichrecht-display', createEichrechtDisplayKit),
        'eichrecht-display',
        mats,
      );
      const d = EICHRECHT_DISPLAY;
      const lcd = facePlane('lcd', d.lcd.widthM, d.lcd.heightM, eichrechtLcdFaceZ(), d.lcd.y);
      if (lcd != null) display.add(lcd);
      display.position.set(m.display[0], m.display[1], m.display[2]);
      display.rotation.y = m.turnY;
      const label = scn.modelOf(
        scn.modelKit('public-key-label', createPublicKeyLabelKit),
        'public-key-label',
        mats,
      );
      const l = PUBLIC_KEY_LABEL;
      const code = facePlane('key', l.sizeM, l.sizeM, publicKeyFaceZ());
      if (code != null) label.add(code);
      label.position.set(m.label[0], m.label[1], m.label[2]);
      label.rotation.y = m.turnY;
      parts.add(display, label);
      parts.userData['eichrecht'] = evse;
      g.add(parts);
      return parts;
    });
  }

  scn.addPriceDisplay = addPriceDisplay;
  scn.addEichrechtDisplays = addEichrechtDisplays;
}

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The picture model of a Local Controller style: the controller alone, or on
// the switchboard or charger it is built into, without a scene.

import * as THREE from 'three';
import { SCENE_COLORS } from './site-layout-colors';
import type { ControllerStyleId } from './site-layout-charger-styles';
import {
  CONTROLLER_ENCLOSURE,
  createControllerEnclosureKit,
  createControllerPostKit,
  createControllerStrutFrameKit,
} from './site-layout-model-controller-enclosure';
import { createControllerCabinetKit } from './site-layout-model-controller-cabinet';
import {
  createControllerAntennaKit,
  createControllerWindowKit,
} from './site-layout-model-controller-din';
import {
  OUTDOOR_SWITCHBOARD,
  createOutdoorSwitchboardKit,
} from './regions/us/site-layout-model-switchboard';
import type { ModelKit } from './site-layout-model-kit';

import type { SceneCtx } from './site-layout-scene-context';
import { installKit } from './site-layout-scene-kit';
import { controllerMaterials } from './site-layout-scene-controllers';

/**
 * A controller style alone, for its picker tile: the enclosure on its strut
 * frame or post, the cabinet, a switchboard with the window, or a DC
 * dispenser class block with the antenna. `dispose` frees what it made.
 */
export function buildControllerThumbnailModel(
  style: ControllerStyleId,
  dark: boolean,
  host: () => { group: THREE.Group; dispose: () => void },
): { group: THREE.Group; dispose: () => void } {
  const palette = dark ? SCENE_COLORS.dark : SCENE_COLORS.light;
  const made: Array<{ dispose: () => void }> = [];
  const scn = {} as SceneCtx;
  installKit(scn);
  const { M } = scn;
  const m = controllerMaterials(scn, palette);
  const group = new THREE.Group();
  const add = <S extends string>(k: ModelKit<S>, mats: Record<S, THREE.Material>) => {
    const built = k.build(mats);
    for (const g of k.geometries) made.push(g);
    group.add(built);
    return built;
  };
  const e = CONTROLLER_ENCLOSURE;
  if (style === 'wall_enclosure') {
    add(createControllerStrutFrameKit(), m);
    add(createControllerEnclosureKit(e.bottomOnFrameM), m);
  } else if (style === 'post_enclosure') {
    add(createControllerPostKit(), m);
    add(createControllerEnclosureKit(e.bottomOnFrameM), m);
  } else if (style === 'outdoor_cabinet') {
    add(createControllerCabinetKit(), m);
  } else if (style === 'in_switchboard') {
    const s = OUTDOOR_SWITCHBOARD;
    add(createOutdoorSwitchboardKit(), {
      concrete: m.concrete,
      body: M(palette.switchboard, { roughness: 0.6 }),
      door: M(palette.switchboardDoor, { roughness: 0.55 }),
      seam: m.trim,
      metal: m.metal,
      plate: M(palette.signPlate),
      sign: M(palette.signPlate),
      ink: M(palette.signText),
    });
    const win = add(createControllerWindowKit(), m);
    win.position.set(
      s.widthM / 3,
      s.pad.heightM + s.baseM + s.bodyHeightM * 0.7,
      s.depthM / 2 + 0.018,
    );
    const ant = add(createControllerAntennaKit(), m);
    ant.position.set(
      s.widthM / 3,
      s.pad.heightM + s.baseM + s.bodyHeightM + s.roof.riseM + 0.02,
      0,
    );
  } else {
    const h = host();
    made.push(h);
    group.add(h.group);
    const box = new THREE.Box3().setFromObject(h.group);
    const ant = add(createControllerAntennaKit(), m);
    ant.position.set(0, box.max.y, 0);
  }
  return {
    group,
    dispose: () => {
      for (const d of [...made, ...scn.built, ...scn.surfaceTextures.values()]) d.dispose();
    },
  };
}

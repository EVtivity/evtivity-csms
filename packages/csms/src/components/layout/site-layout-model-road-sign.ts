// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A road sign on its own post for the site layout designer: the plate of one
// face in its country's form (`regions/road-signs.ts`), on a galvanized square
// tube in its anchor (US, like the R7-113 post of the generated layout) or on a
// round post. The face itself is a texture the scene draws on a plane of its own
// (`roadSignFacePlace`), since kit parts carry no texture coordinates. Frame: y
// up, on y = 0, the face toward +z.

import { EV_SIGNS } from '@evtivity/lib/site-layout';
import type { RoadSignMount, RoadSignPlate } from './regions/road-signs';
import { ModelParts, boxG, cylG, type ModelKit } from './site-layout-model-kit';

export const ROAD_SIGN_SLOTS = ['post', 'back'] as const;
export type RoadSignSlot = (typeof ROAD_SIGN_SLOTS)[number];

/** The aluminum blank and its face sheeting, in meters (the R7-113 blank of the scene). */
const PLATE_M = 0.004;
const FACE_M = 0.0015;

/** The height of a plate as it stands: a diamond on its corner. */
function standingHeight(plate: RoadSignPlate): number {
  return plate.shape === 'diamond' ? plate.heightM * Math.SQRT2 : plate.heightM;
}

/** Where the face plane of a sign goes: its middle and its turn about the facing axis. */
export function roadSignFacePlace(
  plate: RoadSignPlate,
  mount: RoadSignMount,
): { y: number; z: number; turn: number } {
  return {
    y: mount.bottomM + standingHeight(plate) / 2,
    z: mount.post.widthM / 2 + PLATE_M + FACE_M,
    turn: plate.shape === 'diamond' ? Math.PI / 4 : 0,
  };
}

export function createRoadSignKit(
  plate: RoadSignPlate,
  mount: RoadSignMount,
): ModelKit<RoadSignSlot> {
  const p = new ModelParts<RoadSignSlot>();
  const tall = standingHeight(plate);
  const centerY = mount.bottomM + tall / 2;
  const top = mount.bottomM + tall;
  const post = mount.post.widthM;
  const faceZ = post / 2 + PLATE_M / 2;
  if (mount.post.shape === 'square') {
    p.add('post', boxG(post, top, post), { at: [0, top / 2, 0] });
    p.add('post', boxG(EV_SIGNS.anchorWidthM, EV_SIGNS.anchorAboveGroundM, EV_SIGNS.anchorWidthM), {
      at: [0, EV_SIGNS.anchorAboveGroundM / 2, 0],
    });
  } else {
    p.add('post', cylG(post / 2, post / 2, top, 16), { at: [0, top / 2, 0] });
  }
  if (plate.shape === 'round') {
    p.add('back', cylG(plate.widthM / 2, plate.widthM / 2, PLATE_M, 48), {
      at: [0, centerY, faceZ],
      rot: [Math.PI / 2, 0, 0],
    });
  } else {
    p.add('back', boxG(plate.widthM, plate.heightM, PLATE_M), {
      at: [0, centerY, faceZ],
      rot: [0, 0, plate.shape === 'diamond' ? Math.PI / 4 : 0],
    });
  }
  // The bolts that hold a US plate, their heads proud of the face; elsewhere clamps grip the post behind it.
  for (const dy of [-0.33, 0.33]) {
    if (mount.post.shape === 'square') {
      p.add('post', cylG(0.008, 0.008, 0.008, 8), {
        at: [0, centerY + dy * tall, post / 2 + PLATE_M + 0.003],
        rot: [Math.PI / 2, 0, 0],
      });
    } else {
      // Without end faces: seen edge on they would show through the thin plate.
      p.add('post', cylG(post / 2 + 0.003, post / 2 + 0.003, 0.03, 16, true), {
        at: [0, centerY + dy * tall, 0],
      });
    }
  }
  return p.kit();
}

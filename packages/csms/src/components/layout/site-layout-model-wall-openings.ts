// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Places the openings of one wall (windows, doors) of a building type model:
// they are built in that wall's facade frame (x from its left end seen from
// outside, its outer face at z = 0 facing +z) and turned onto the wall.

import { ModelParts } from './site-layout-model-kit';
import type { BuildingSlot } from './site-layout-model-building-parts';

/** Adds the parts `build` makes, turned by `turn` about y and moved to the wall's left end `at`. */
export function onWall(
  p: ModelParts<BuildingSlot>,
  build: (local: ModelParts<BuildingSlot>) => void,
  at: readonly [number, number, number],
  turn: number,
): void {
  const local = new ModelParts<BuildingSlot>();
  build(local);
  p.addAll(local, { at, rot: [0, turn, 0] });
}

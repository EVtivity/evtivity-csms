// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What kind of device draws the 3D site layout: a phone or tablet gets fewer
// pixels, smaller surface textures and simpler trees.

/** Whether the main pointer is a finger (a phone or tablet). */
export function coarsePointer(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

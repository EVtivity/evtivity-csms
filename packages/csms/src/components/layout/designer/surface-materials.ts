// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The look of a wall, floor or structure the operator picked: the finish of a
// surface material, tinted by the chosen color, its texture laid on in meters so
// a brick stays a brick at any wall length (site-layout-surface.ts).

import type * as THREE from 'three';
import type { Appearance, SurfaceMaterial } from '@evtivity/lib/site-layout-design';
import type { SurfaceLook } from '../site-layout-surface';
import type { BuilderScene } from './builders';

/** The color and finish of each material when no color was picked. */
export const MATERIAL_LOOK: Readonly<
  Record<SurfaceMaterial, { color: string; roughness: number; metalness: number }>
> = {
  concrete: { color: '#8b9097', roughness: 0.9, metalness: 0 },
  brick: { color: '#a0523d', roughness: 0.9, metalness: 0 },
  stone: { color: '#9d968a', roughness: 0.85, metalness: 0 },
  stucco: { color: '#e4ddd0', roughness: 0.95, metalness: 0 },
  wood: { color: '#9c6b3f', roughness: 0.7, metalness: 0 },
  metal: { color: '#9aa3ad', roughness: 0.4, metalness: 0.6 },
  asphalt: { color: '#4a515c', roughness: 0.95, metalness: 0 },
};

/** Common finishes the color picker offers besides each material's own color. */
export const SURFACE_SWATCHES = [
  '#8b9097',
  '#6b7280',
  '#e4ddd0',
  '#a0523d',
  '#7c4a2d',
  '#f2f2ef',
  '#3f4651',
] as const;

/** The fine surface each material is drawn with, at its real size (site-layout-surface.ts). */
const LOOK_OF: Readonly<Record<SurfaceMaterial, SurfaceLook>> = {
  concrete: 'concrete',
  brick: 'brick',
  stone: 'stone',
  stucco: 'stucco',
  wood: 'wood',
  metal: 'ribs',
  asphalt: 'asphalt',
};

/**
 * The material of a surface: the picked material and color, or `fallback`
 * (the kind's own look) for what was not picked.
 */
export function surfaceMaterial(
  scn: BuilderScene,
  look: Appearance | undefined,
  fallback: { color: string; roughness: number; metalness?: number; surface?: SurfaceLook },
): THREE.Material {
  const material = look?.material;
  const own = material != null ? MATERIAL_LOOK[material] : null;
  return scn.M(look?.color ?? own?.color ?? fallback.color, {
    roughness: own?.roughness ?? fallback.roughness,
    metalness: own?.metalness ?? fallback.metalness ?? 0,
    surface: material != null ? LOOK_OF[material] : fallback.surface,
  });
}

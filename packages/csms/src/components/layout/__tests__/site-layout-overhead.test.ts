// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the frame loop puts the label of hovered equipment inside the stage.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SiteScene } from '../site-layout-scene-types';
import { emptyOverhead, placeOverhead } from '../site-layout-overhead';

/** Places a label of 200 by 24 px at `at` in a stage of 1000 by 600 px: its left and top. */
function placed(at: { x: number; y: number }): [number, number] {
  const sizes = { offsetWidth: 200, offsetHeight: 24, clientWidth: 1000, clientHeight: 600 };
  for (const [name, px] of Object.entries(sizes)) {
    vi.spyOn(HTMLElement.prototype, name as keyof typeof sizes, 'get').mockReturnValue(px);
  }
  const label = document.createElement('div');
  const overhead = emptyOverhead();
  overhead.transformers.set('tfm_1', label);
  overhead.hoveredEquipment = 'transformer:tfm_1';
  const scene = {
    viewDistance: () => 10,
    transformerLabelPoint: () => ({ ...at, depth: 0.5, distance: 20, visible: true }),
  } as unknown as SiteScene;
  placeOverhead(scene, document.createElement('div'), overhead);
  return [Number.parseFloat(label.style.left), Number.parseFloat(label.style.top)];
}

describe('the label of hovered equipment', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stays over its equipment while it fits', () => {
    expect(placed({ x: 500, y: 300 })).toEqual([500, 300]);
  });

  it('shows in full at the sides of the stage, which cut what passes them', () => {
    expect(placed({ x: 950, y: 300 })).toEqual([896, 300]);
    expect(placed({ x: 40, y: 10 })).toEqual([104, 28]);
    expect(placed({ x: 500, y: 610 })).toEqual([500, 596]);
  });

  it('does not stick to a side once its equipment is out of the picture', () => {
    expect(placed({ x: 1200, y: 300 })).toEqual([1200, 300]);
  });
});

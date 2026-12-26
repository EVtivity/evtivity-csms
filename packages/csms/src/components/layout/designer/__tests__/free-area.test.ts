// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Fit to View frames the site in what the panels leave free.

import { describe, expect, it } from 'vitest';
import { freeAreaOf } from '../../site-layout-scene-camera';
import { insetsOf } from '../use-free-area';

const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
});

describe('the free area of the stage', () => {
  it('leaves out the panels at its edges', () => {
    const stage = box(100, 50, 1100, 650);
    const insets = insetsOf(stage, [
      { edge: 'left', box: box(112, 150, 380, 500) },
      { edge: 'top', box: box(112, 62, 1088, 130) },
      { edge: 'bottom', box: box(112, 590, 1088, 638) },
      { edge: 'right', box: box(0, 0, 0, 0) },
    ]);
    expect(insets).toEqual({ left: 280, top: 80, right: 0, bottom: 60 });
    expect(freeAreaOf({ width: 1000, height: 600 }, insets)).toEqual({
      width: 720,
      height: 460,
      shiftX: 140,
      shiftY: 10,
    });
  });

  it('keeps a part of a small stage, however much covers it', () => {
    const free = freeAreaOf(
      { width: 300, height: 400 },
      { left: 280, top: 0, right: 100, bottom: 0 },
    );
    expect(free.width).toBeCloseTo(120);
    expect(free.height).toBe(400);
  });
});

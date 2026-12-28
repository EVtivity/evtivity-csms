// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { POPUP_MARGIN, layoutPopupPosition } from '../layout-popup-position';

const size = { width: 280, height: 300 };

describe('layoutPopupPosition', () => {
  it('stands right of the station, vertically centered on it', () => {
    const p = layoutPopupPosition(
      { left: 100, right: 260, top: 200, bottom: 300 },
      size,
      { left: 0, top: 0, width: 1000, height: 700 },
      8,
    );
    expect(p).toEqual({ left: 268, top: 100 });
  });

  it('flips left of the station near the right edge and stays inside the visible area', () => {
    const p = layoutPopupPosition(
      { left: 800, right: 960, top: 20, bottom: 120 },
      size,
      { left: 0, top: 0, width: 1000, height: 700 },
      8,
    );
    expect(p).toEqual({ left: 512, top: POPUP_MARGIN });
  });

  it('follows a scrolled board and clamps on a phone-wide container', () => {
    const p = layoutPopupPosition(
      { left: 600, right: 760, top: 900, bottom: 1000 },
      size,
      { left: 400, top: 800, width: 330, height: 700 },
      8,
    );
    expect(p.left).toBe(400 + POPUP_MARGIN);
    expect(p.top).toBe(800 + POPUP_MARGIN);
  });

  // The stage of the Layout tab beside the menu, and the window Live OCPP Commands in it:
  // 176 px from the right edge, 38rem wide at most and 100% - 30rem.
  it.each([
    [1440, 900, 1136],
    [1280, 800, 976],
  ])('stands beside an open window and inside the stage at %s x %s', (_w, height, width) => {
    const stage = { left: 0, top: 0, width, height: height - 220 };
    const right = width - 176;
    const window = { left: right - Math.min(608, width - 480), right, top: 112, bottom: 432 };
    const tall = { width: 280, height: 420 };
    // Wherever the station stands on the stage.
    for (let x = 0; x <= width; x += 40) {
      for (let y = 0; y <= stage.height; y += 40) {
        const at = layoutPopupPosition(
          { left: x - 60, right: x + 60, top: y, bottom: y },
          tall,
          stage,
          18,
          window,
        );
        const overlaps =
          at.left < window.right &&
          at.left + tall.width > window.left &&
          at.top < window.bottom &&
          at.top + tall.height > window.top;
        expect(overlaps, `${String(x)},${String(y)}`).toBe(false);
        expect(at.left).toBeGreaterThanOrEqual(POPUP_MARGIN);
        expect(at.left + tall.width).toBeLessThanOrEqual(width - POPUP_MARGIN);
        expect(at.top).toBeGreaterThanOrEqual(POPUP_MARGIN);
        expect(at.top + tall.height).toBeLessThanOrEqual(stage.height - POPUP_MARGIN);
      }
    }
  });

  it('keeps its place beside the station where a window leaves no room, as on a phone', () => {
    const at = (window: { left: number; right: number; top: number; bottom: number } | null) =>
      layoutPopupPosition(
        { left: 100, right: 140, top: 200, bottom: 200 },
        size,
        { left: 0, top: 0, width: 360, height: 640 },
        18,
        window,
      );
    expect(at({ left: 12, right: 348, top: 88, bottom: 376 })).toEqual(at(null));
  });
});

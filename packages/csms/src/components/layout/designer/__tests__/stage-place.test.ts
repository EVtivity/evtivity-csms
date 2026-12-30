// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The bar of a selection keeps clear of the item's handles, and a menu opens
// beside the item inside what the panels leave free.

import { describe, expect, it } from 'vitest';
import { rectsMeet, type Rect } from '../label-places';
import { barPlace, menuPlace, noteSide } from '../stage-place';

const free: Rect = { left: 280, top: 100, right: 1080, bottom: 500 };
const size = { width: 250, height: 44 };
const barAt = (p: { left: number; top: number }): Rect => ({
  ...p,
  right: p.left + size.width,
  bottom: p.top + size.height,
});
const around = (x: number, y: number, half = 10): Rect => ({
  left: x - half,
  right: x + half,
  top: y - half,
  bottom: y + half,
});
const inside = (r: Rect): boolean =>
  r.left >= free.left && r.right <= free.right && r.top >= free.top && r.bottom <= free.bottom;

describe('the bar of a selection', () => {
  it('stands over the item, or under it without room over it', () => {
    const at = barPlace({ box: around(600, 300, 20), taken: [], free, size });
    expect(at).toEqual({ left: 475, top: 224 });
    expect(barPlace({ box: around(600, 130, 20), taken: [], free, size }).top).toBe(162);
  });

  it.each([20, 40, 60, 90, 120, 160, 200])(
    'never covers the turn handle and its angle, at %s px per meter',
    (px) => {
      // A sign 1.2 m across: its turn handle 1.5 m and its angle 2.9 m over it, its text on it.
      const box = around(600, 330, 0.6 * px);
      const taken = [around(600, 330 - 1.5 * px), around(600, 330 - 2.9 * px), around(600, 330)];
      const bar = barAt(barPlace({ box, taken, free, size }));
      expect(taken.some((r) => rectsMeet(r, bar))).toBe(false);
      expect(inside(bar)).toBe(true);
    },
  );

  it('stays inside the free area over an item larger than the view, clear of its handles', () => {
    const box: Rect = { left: 0, right: 1400, top: -200, bottom: 900 };
    const taken = [around(680, 110)];
    const bar = barAt(barPlace({ box, taken, free, size }));
    expect(inside(bar)).toBe(true);
    expect(rectsMeet(bar, taken[0] as Rect)).toBe(false);
  });

  it('never covers an item near the top whose distance stands under it', () => {
    // A battery with its distance to the car park in the only place for the bar under it.
    const box: Rect = { left: 580, right: 620, top: 135, bottom: 170 };
    const taken = [around(600, 215)];
    const bar = barAt(barPlace({ box, taken, free, size }));
    expect(rectsMeet(bar, box)).toBe(false);
    expect(taken.some((r) => rectsMeet(r, bar))).toBe(false);
    expect(inside(bar)).toBe(true);
  });

  it('goes out of sight with its item', () => {
    for (const y of [-300, 1200]) {
      const bar = barAt(barPlace({ box: around(600, y), taken: [], free, size }));
      expect(bar.bottom < free.top || bar.top > free.bottom - 1).toBe(true);
    }
  });
});

describe('a menu of the selection', () => {
  const menu = { width: 256, height: 360 };
  const anchor = around(560, 250, 18);

  it.each([
    ['right of the item', { left: 480, right: 760, top: 230, bottom: 340 }],
    ['left of it', { left: 560, right: 900, top: 230, bottom: 340 }],
  ])('opens %s, so its look shows', (_name, avoid) => {
    const at = menuPlace({ anchor, avoid, free, size: menu });
    const box = { ...at, right: at.left + menu.width, bottom: at.top + menu.height };
    expect(rectsMeet(box, avoid)).toBe(false);
    expect(inside(box)).toBe(true);
  });

  it('scrolls beside its button when it does not fit whole', () => {
    const avoid = { left: 300, right: 1070, top: 230, bottom: 400 };
    const at = menuPlace({ anchor, avoid, free, size: menu });
    expect(at.maxHeight).toBeLessThan(menu.height);
    expect(at.top).toBeGreaterThanOrEqual(anchor.bottom);
    expect(at.top + at.maxHeight).toBeLessThanOrEqual(free.bottom);
  });
});

describe('the note of a field', () => {
  const field: Rect = { left: 552, right: 648, top: 300, bottom: 336 };
  const note = { width: 192, height: 44 };
  const side = (bar: Rect | null, at = field) =>
    noteSide({ field: at, size: note, free, avoid: bar });
  /** The bar of a small item, close under or over the field. */
  const bar = (top: number): Rect => ({ left: 480, right: 720, top, bottom: top + 44 });

  it('stands under the field, or on the other side of the bar of a small item', () => {
    expect(side(null)).toBe('under');
    expect(side(bar(430))).toBe('under');
    expect(side(bar(348))).toBe('over');
    expect(side(bar(244))).toBe('under');
  });

  it('stands beside the field between the bar and the end of the view', () => {
    const low: Rect = { left: 552, right: 648, top: 440, bottom: 476 };
    expect(side(bar(384), low)).toBe('right');
    expect(side(bar(384), { ...low, left: 960, right: 1056 })).toBe('over');
    expect(side({ ...bar(384), left: 840, right: 1080 }, { ...low, left: 960, right: 1056 })).toBe(
      'left',
    );
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { fittingLabels, labelRect, placedLabels, rectsMeet } from '../label-places';

describe('names of chargers in the plan view', () => {
  it('leaves out a name that would cover the one before it', () => {
    const at = (x: number) => labelRect(x, 0, 'RIV-05');
    expect(fittingLabels([at(0), at(30), at(80)])).toEqual([true, false, true]);
  });
});

describe('measurements over an item', () => {
  it('moves one aside that lies on a handle or on another measurement', () => {
    const handle = { left: 91, right: 109, top: 91, bottom: 109 };
    const places = placedLabels(
      [
        { x: 100, y: 100, text: '2.00 m' },
        { x: 104, y: 104, text: '16.00 m' },
        { x: 400, y: 100, text: '5.00 m' },
      ],
      [handle],
    );
    const [a, b, c] = places.map((p) => p.rect);
    if (a == null || b == null) throw new Error('no place');
    expect(rectsMeet(a, handle)).toBe(false);
    expect(rectsMeet(b, handle)).toBe(false);
    expect(rectsMeet(a, b)).toBe(false);
    // With nothing in its way a measurement keeps its place.
    expect(places[2]).toMatchObject({ x: 400, y: 100 });
    expect(c).toBeDefined();
  });
});

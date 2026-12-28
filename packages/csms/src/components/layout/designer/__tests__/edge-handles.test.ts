// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The handles of a line: the one that moves it never lies under the one that
// adds a point to it.

import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@evtivity/lib/site-layout-design';
import { draggedHandle, handlesOf } from '../shape-ops';

const lane = (points: Array<[number, number]>): DesignElement => ({
  id: 'l1',
  kind: 'lane',
  v: 1,
  oneWay: false,
  geometry: { type: 'polyline', widthM: 7, points: points.map(([x, z]) => ({ x, z })) },
});
const at = (e: DesignElement, kind: string) =>
  handlesOf(e).flatMap((h) => (h.kind === kind ? [h] : []));

describe('the handles of an entrance', () => {
  const entrance = lane([
    [0, 0],
    [0, 12],
  ]);

  it('moves it by the handle in its middle, as straight as it was', () => {
    const [move] = at(entrance, 'move');
    expect(move?.at).toEqual({ x: 0, z: 6 });
    for (const h of at(entrance, 'midpoint')) {
      expect(Math.hypot(h.at.x - 0, h.at.z - 6)).toBeGreaterThanOrEqual(3);
    }
    expect(draggedHandle(entrance, 'move', { x: 5, z: 6 }, 15).geometry).toMatchObject({
      points: [
        { x: 5, z: 0 },
        { x: 5, z: 12 },
      ],
    });
  });

  it('keeps the middles of the edges that are free', () => {
    const bent = lane([
      [0, 0],
      [0, 12],
      [20, 12],
    ]);
    expect(at(bent, 'midpoint').map((h) => h.at)).toEqual([
      { x: 0, z: 6 },
      { x: 10, z: 12 },
    ]);
  });
});

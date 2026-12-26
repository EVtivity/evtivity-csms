// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The points of a designed floor that Fit to View takes in: every drawn
// element's outline, but not a street, its curbs and its sidewalks, which run
// on past the site.

import type { Point, DesignElement } from '@evtivity/lib/site-layout-design';
import { outlineOf } from './shape-ops';

export function designedFramePoints(elements: readonly DesignElement[]): Point[] {
  const street = elements.some((e) => e.kind === 'street');
  return elements
    .filter((e) => e.kind !== 'street' && !(street && (e.kind === 'curb' || e.kind === 'walkway')))
    .flatMap(outlineOf);
}

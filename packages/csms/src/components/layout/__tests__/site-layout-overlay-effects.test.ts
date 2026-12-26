// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The signs over the 3D scene move on every frame while the view turns. A CSS
// filter on them is drawn again for each sign on each frame, which held a site
// of 105 stations at 16 frames a second; a box shadow is not.

import { describe, expect, it } from 'vitest';
import labels from '../SceneLabels.tsx?raw';
import overhead from '../site-layout-overhead.ts?raw';

describe('the signs over the 3D scene', () => {
  it.each([
    ['SceneLabels.tsx', labels],
    ['site-layout-overhead.ts', overhead],
  ])('use no filter: %s', (_file, source) => {
    expect(source.length).toBeGreaterThan(1000);
    const classes = [...source.matchAll(/'[^'\n]*'|`[^`]*`/g)].map((m) => m[0]);
    expect(
      classes.filter((c) => /\[filter:|drop-shadow|backdrop-blur|(?:^|[\s'])blur-/.test(c)),
    ).toEqual([]);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A label that shows on hover or a tap lies above every bar, button, window and
// card of the stage, so nothing covers its text.

import { expect, it } from 'vitest';
import { HOVER_LABEL_LAYER } from '../site-layout-overhead';

const SOURCES = import.meta.glob<string>('../**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const layerOf = (classes: string): number => Number(/z-\[(\d+)\]/.exec(classes)?.[1] ?? 0);

it('has the top layer of the stage and takes no pointer', () => {
  const others = Object.entries(SOURCES)
    .filter(([file]) => !file.includes('.test.'))
    .flatMap(([, source]) => [...source.matchAll(/z-\[\d+\]/g)].map((m) => layerOf(m[0])));
  expect(others.length).toBeGreaterThan(5);
  expect(layerOf(HOVER_LABEL_LAYER)).toBeGreaterThan(Math.max(...others));
  expect(HOVER_LABEL_LAYER).toContain('pointer-events-none');
});

it.each(['SceneLabels.tsx', 'ScreenMessageZoom.tsx'])('covers every tooltip of %s', (file) => {
  const source = SOURCES[`../${file}`] ?? '';
  // Each label the frame loop hides until its equipment is hovered, markers and avatars aside.
  let labels = 0;
  for (const tag of source.matchAll(/<div\b[^]*?(?:\n\s*>)/g)) {
    const ref = /overhead\.(\w+)|role="(tooltip)"/.exec(tag[0]);
    if (ref == null || ref[1] === 'markers' || ref[1] === 'avatars') continue;
    expect(tag[0], tag[0]).toMatch(/HOVER_LABEL_LAYER|EQUIPMENT_LABEL_CLASS/);
    labels += 1;
  }
  expect(labels).toBeGreaterThan(0);
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The name of an element in the item list and in a refusal.

import { expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { DesignElement } from '@evtivity/lib/site-layout-design';
import { PALETTE, paletteElement, tileName } from '../palette-defaults';
import { elementName } from '../save-refusal';

const t = ((key: string) => key) as unknown as TFunction;

/** An entrance is drawn as any lane: nothing on it tells them apart. */
const SHOWN_AS: Record<string, string> = { 'lane:entrance': 'layoutDesigner.kinds.lane' };

it.each(Object.values(PALETTE).flat())('names an item as its tile does: $key', (tile) => {
  const e = paletteElement(tile, { x: 0, z: 0 }, 'e', 'Label');
  const own = e.kind === 'label' ? 'Label' : undefined;
  expect(elementName(e, t)).toBe(own ?? SHOWN_AS[tile.key] ?? tileName(tile, t));
});

it('names an item by its own name, and one no tile draws by its kind', () => {
  const [first] = PALETTE.structures;
  if (first == null) throw new Error('no building tile');
  const building = paletteElement(first, { x: 0, z: 0 }, 'b', 'Label');
  expect(elementName({ ...building, label: 'Main Hall' }, t)).toBe('Main Hall');
  expect(elementName({ ...building, style: undefined } as DesignElement, t)).toBe(
    'layoutDesigner.kinds.building',
  );
});

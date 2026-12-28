// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PALETTE_DRAG } from './PaletteStrip';
import { SITE_TYPE_DRAG } from './SiteTypeTiles';

/** Says to the browser that the designer takes this drag: a file, an element tile or a site type. */
export function acceptDrag(e: React.DragEvent): void {
  const types = ['Files', PALETTE_DRAG, SITE_TYPE_DRAG];
  if (!types.some((type) => e.dataTransfer.types.includes(type))) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
}

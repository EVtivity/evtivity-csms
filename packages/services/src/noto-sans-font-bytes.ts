// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';

/**
 * The Noto Sans fonts (SIL Open Font License 1.1, assets/fonts/OFL.txt) of
 * invoice templates set to Noto Sans: Latin, Latin Extended, Greek and
 * Cyrillic. Read from the package in development; the production bundles
 * embed them (scripts/build.mjs), so the images need no font files.
 */
export function getNotoSansFontBytes(): { regular: Buffer; bold: Buffer } {
  const dir = new URL('../assets/fonts/', import.meta.url);
  return {
    regular: readFileSync(new URL('NotoSans-Regular.ttf', dir)),
    bold: readFileSync(new URL('NotoSans-Bold.ttf', dir)),
  };
}

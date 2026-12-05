// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';

/**
 * Reads one invoice font file (SIL Open Font License 1.1, see
 * assets/fonts/<family>/OFL.txt) by its path under assets/fonts, for example
 * `inter/Inter-Regular.ttf`. Read from the package in development; the
 * production bundles embed every file (scripts/build.mjs), so the images need
 * no font files.
 */
export function readInvoiceFontFile(path: string): Buffer {
  return readFileSync(new URL(`../assets/fonts/${path}`, import.meta.url));
}

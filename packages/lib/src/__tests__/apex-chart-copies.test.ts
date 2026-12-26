// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// The CSMS and the portal keep their UI components apart; this one is the same file in both.
it.each(['apex-chart.tsx', 'apex-chart-stops.ts'])('%s is the same in both apps', (file) => {
  const read = (app: string): string =>
    readFileSync(
      fileURLToPath(new URL(`../../../${app}/src/components/ui/${file}`, import.meta.url)),
      'utf8',
    );
  expect(read('portal')).toBe(read('csms'));
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CERTIFICATE_BEHAVIORS,
  ROOT_BEHAVIORS,
} from '@evtivity/lib/simulator-certificate-behavior';

const release = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '0496_release_0_1_57.sql'),
  'utf8',
);

describe('ROOT_BEHAVIORS', () => {
  it('is the value list of the css_stations root behaviors CHECK', () => {
    const check = /"root_behaviors" <@ ARRAY\[([^\]]*)\]/.exec(release)?.[1] ?? '';
    expect([...check.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([...ROOT_BEHAVIORS]);
  });
});

describe('CERTIFICATE_BEHAVIORS', () => {
  it('is the value list of the css_stations certificate behavior CHECK', () => {
    const check = /"certificate_behavior" IN \(([^)]*)\)/.exec(release)?.[1] ?? '';
    const migrated = [...check.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(migrated).toEqual([...CERTIFICATE_BEHAVIORS]);
    for (const value of CERTIFICATE_BEHAVIORS) expect(value.length).toBeLessThanOrEqual(24);
  });
});

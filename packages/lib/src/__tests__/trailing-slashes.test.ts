// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { trimTrailingSlashes } from '../trailing-slashes.js';

describe('trimTrailingSlashes', () => {
  it.each([
    ['https://a.example/ocpi', 'https://a.example/ocpi'],
    ['https://a.example/ocpi///', 'https://a.example/ocpi'],
    ['//', ''],
    ['', ''],
  ])('%s becomes %s', (value, trimmed) => {
    expect(trimTrailingSlashes(value)).toBe(trimmed);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { analyticsPage } from '../google-analytics.js';

const PAGES = ['/', '/sites', '/sites/new', '/sites/:id', '/sites/:id/pricing/add'];

describe('analyticsPage', () => {
  it.each([
    ['/', '/'],
    ['/sites/', '/sites'],
    ['/sites/sit_123', '/sites/:id'],
    ['/sites/new', '/sites/new'],
    ['/sites/sit_123/pricing/add', '/sites/:id/pricing/add'],
  ])('answers the route pattern of %s', (path, pattern) => {
    expect(analyticsPage(path, PAGES)).toBe(pattern);
  });

  it.each(['/reset-password', '/sites/a/b', '/sites/a/pricing/add/more'])(
    'answers null for %s, which is not on the list',
    (path) => {
      expect(analyticsPage(path, PAGES)).toBeNull();
    },
  );
});

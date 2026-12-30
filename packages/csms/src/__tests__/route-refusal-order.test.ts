// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import app from '../App.tsx?raw';

it('names the missing permission of a page before the access to every site', () => {
  // With both missing, access to every site would not open the page.
  expect(app).toContain('<AllSiteRoute');
  expect(app).not.toMatch(/<AllSiteRoute[^>]*>\s*<AdminRoute/);
});

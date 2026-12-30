// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { batchScopeView } from '../routes/certificate-batches.js';

const scope = { type: 'filter', siteId: 'sit_b', search: 'North Hall', status: 'none' } as const;
const shown = { siteName: 'Harbor Garage', search: 'North Hall', siteHidden: false };

it('names the site and the search text of a filter only to who may see the site', () => {
  expect(batchScopeView(scope, 'Harbor Garage', null)).toMatchObject(shown);
  expect(batchScopeView(scope, 'Harbor Garage', ['sit_b'])).toMatchObject(shown);
  expect(batchScopeView(scope, 'Harbor Garage', ['sit_a'])).toEqual({
    type: 'filter',
    siteName: null,
    search: null,
    status: 'none',
    siteHidden: true,
  });
});

it('keeps a filter without a site as it is', () => {
  expect(batchScopeView({ type: 'filter', search: 'North Hall' }, null, ['sit_a'])).toMatchObject({
    search: 'North Hall',
    siteHidden: false,
  });
});

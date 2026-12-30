// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { LIST_SEARCH_MAX, listSearchText } from '../list-search.js';

describe('listSearchText', () => {
  it('cuts at the limit and never leaves half a character', () => {
    expect(listSearchText('INV-1')).toBe('INV-1');
    expect(listSearchText('x'.repeat(LIST_SEARCH_MAX + 1))).toBe('x'.repeat(LIST_SEARCH_MAX));
    const start = 'x'.repeat(LIST_SEARCH_MAX - 1);
    expect(listSearchText(`${start}\u{1F697}`)).toBe(start);
  });
});

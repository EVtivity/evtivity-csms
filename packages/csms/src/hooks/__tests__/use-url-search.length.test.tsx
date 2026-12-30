// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { LIST_SEARCH_MAX } from '@evtivity/lib/list-search';
import { useUrlSearch } from '../use-url-search';

it('cuts a search text from a link, or the list would refuse to load', () => {
  const { result } = renderHook(() => useUrlSearch(), {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={[`/invoices?search=${'x'.repeat(500)}`]}>
        {children}
      </MemoryRouter>
    ),
  });
  expect(result.current.value).toHaveLength(LIST_SEARCH_MAX);
});

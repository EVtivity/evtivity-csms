// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { listSearchText } from '@evtivity/lib/list-search';

/** A list search term and its setter, as `usePaginatedQuery` takes it. */
export interface ListSearchState {
  value: string;
  set: (value: string) => void;
}

/**
 * The search term of a list page, kept in the URL (`?search=` by default), so
 * a reload, Back and a shared link keep it, and a link can open the list
 * already searched. Pass it to `usePaginatedQuery` (its `search` option) and
 * draw it with the shared `SearchInput`.
 *
 * The term replaces the history entry instead of adding one per keystroke.
 * The next URL starts from the URL as it is now, not react-router's `prev`
 * (the last rendered params), so a filter written right after the debounced
 * search keeps both.
 */
export function useUrlSearch(param = 'search'): ListSearchState {
  const [searchParams, setSearchParams] = useSearchParams();
  // A longer text from a link is cut, or the list would refuse to load.
  const value = listSearchText(searchParams.get(param) ?? '');
  const set = useCallback(
    (next: string) => {
      setSearchParams(
        () => {
          const params = new URLSearchParams(window.location.search);
          if (next === '') params.delete(param);
          else params.set(param, next);
          return params;
        },
        { replace: true },
      );
    },
    [param, setSearchParams],
  );
  return { value, set };
}

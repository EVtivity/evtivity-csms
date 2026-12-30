// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { pageKeepingFirstRow } from '@evtivity/lib/list-page-size';
import { usePageSize } from '@/hooks/use-page-size';

export interface ListPage {
  /** The page on screen, 1-based. */
  page: number;
  /** Shows another page. Stable across renders. */
  setPage: (page: number) => void;
  /** Rows per page for the current viewport (`usePageSize`), the `limit` to send. */
  pageSize: number;
  /**
   * The number of pages for this many rows, at least 1. Called while the list renders: a page
   * that has no rows any more (the last one on it was removed) gives way to the last page.
   */
  pageCount: (total: number) => number;
}

/**
 * The page and page size of a paged list: the one place a list keeps its page
 * (`usePaginatedQuery` and `useClientPage` build on it; a list with its own
 * query shape calls it directly). When the page size changes (the window
 * crosses a breakpoint, the setting changes) the page moves so the first row
 * on screen stays on screen. A new `resetKey` starts at page 1.
 */
export function useListPage(resetKey = ''): ListPage {
  const pageSize = usePageSize();
  const [state, setState] = useState({ key: resetKey, page: 1, size: pageSize });
  const current = useRef({ key: resetKey, size: pageSize });
  useLayoutEffect(() => {
    current.current = { key: resetKey, size: pageSize };
  }, [resetKey, pageSize]);

  const page = state.key === resetKey ? pageKeepingFirstRow(state.page, state.size, pageSize) : 1;
  const setPage = useCallback((next: number) => {
    setState({ key: current.current.key, page: next, size: current.current.size });
  }, []);
  const pageCount = useCallback(
    (total: number) => {
      const count = Math.max(1, Math.ceil(total / pageSize));
      // A total of 0 is also what a list says that is still loading.
      if (total > 0 && page > count) setState({ key: resetKey, page: count, size: pageSize });
      return count;
    },
    [page, pageSize, resetKey],
  );
  return { page, setPage, pageSize, pageCount };
}

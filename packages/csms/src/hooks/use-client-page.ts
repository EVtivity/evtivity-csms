// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useState } from 'react';

/** Rows per page of a list paged in the browser. */
export const CLIENT_PAGE_SIZE = 10;

interface ClientPage<T> {
  pageItems: T[];
  page: number;
  totalPages: number;
  setPage: (page: number) => void;
}

/**
 * Pages a list the server returns whole, for a list whose totals cover every
 * row (a month's invoice preview). A new `resetKey` (another month) starts at
 * page 1, and a list that shrinks below the current page shows its last page.
 */
export function useClientPage<T>(
  items: readonly T[],
  resetKey = '',
  pageSize = CLIENT_PAGE_SIZE,
): ClientPage<T> {
  const [state, setState] = useState({ key: resetKey, page: 1 });
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const requested = state.key === resetKey ? state.page : 1;
  const page = Math.min(requested, totalPages);
  const start = (page - 1) * pageSize;
  const setPage = useCallback(
    (next: number) => {
      setState({ key: resetKey, page: next });
    },
    [resetKey],
  );
  return { pageItems: items.slice(start, start + pageSize), page, totalPages, setPage };
}

// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useListPage } from '@/hooks/use-list-page';

interface ClientPage<T> {
  pageItems: T[];
  page: number;
  totalPages: number;
  setPage: (page: number) => void;
}

/**
 * Pages a list the server returns whole, for a list whose totals cover every
 * row (a month's invoice preview), at the list page size of this viewport
 * (`usePageSize`). A new `resetKey` (another month) starts at page 1, and a
 * list that shrinks below the current page shows its last page.
 */
export function useClientPage<T>(items: readonly T[], resetKey = ''): ClientPage<T> {
  const { page: requested, setPage, pageSize, pageCount } = useListPage(resetKey);
  const totalPages = pageCount(items.length);
  const page = Math.min(requested, totalPages);
  const start = (page - 1) * pageSize;
  return { pageItems: items.slice(start, start + pageSize), page, totalPages, setPage };
}

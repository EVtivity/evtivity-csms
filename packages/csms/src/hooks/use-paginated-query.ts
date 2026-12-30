// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useCallback, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ListSearchState } from '@/hooks/use-url-search';
import { useListPage } from '@/hooks/use-list-page';

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  /** What a list of one currency leaves out (`GET /v1/sessions?status=uncollected`). */
  otherCurrencies?: { currency: string; sessionCount: number }[];
}

interface UsePaginatedQueryResult<T> {
  data: T[] | undefined;
  otherCurrencies: { currency: string; sessionCount: number }[] | undefined;
  total: number;
  /** The total for `SearchInput`: null while the page loads or did not load, which is not "0 results". */
  resultCount: number | null;
  page: number;
  totalPages: number;
  /** Rows per page, from Settings > System > List Page Size for this viewport. */
  pageSize: number;
  setPage: (page: number) => void;
  search: string;
  setSearch: (search: string) => void;
  isLoading: boolean;
  /** The page could not be loaded and there is nothing to show; false while only a refresh failed. */
  isError: boolean;
  /** Loads the current page again (the Retry of a load error). */
  refetch: () => void;
}

interface UsePaginatedQueryOptions {
  /**
   * The search term from outside the hook: a list page passes
   * `useUrlSearch()` so the term lives in the URL. Without it the hook keeps
   * the term in its own state (a tab or a dialog list).
   */
  search?: ListSearchState;
}

/**
 * A paginated list query. `queryKey` is the key prefix: a string or an array
 * such as `['sessions', id, 'meter-values']`, so an invalidation of the
 * prefix (live events) refreshes the list. The full request URL ends the key,
 * so two lists with the same prefix and different URLs (another record's
 * events, another filter) never share a cache entry.
 */
export function usePaginatedQuery<T>(
  queryKey: string | readonly unknown[],
  baseUrl: string,
  extraParams?: Record<string, string>,
  options: UsePaginatedQueryOptions = {},
): UsePaginatedQueryResult<T> {
  const { page, setPage, pageSize, pageCount } = useListPage();
  const [ownSearch, setOwnSearch] = useState('');
  const search = options.search?.value ?? ownSearch;
  const setOuterSearch = options.search?.set;

  const setSearch = useCallback(
    (value: string) => {
      if (setOuterSearch != null) setOuterSearch(value);
      else setOwnSearch(value);
      setPage(1);
    },
    [setOuterSearch, setPage],
  );

  // Reset to page 1 when the search or a filter changes, also from outside
  // (Back to an earlier search in the URL). Without this a user sitting on
  // page 5 of an unfiltered list who picks a filter that shrinks the result
  // to a single page would be stuck rendering page 5 of 1.
  const extraParamsKey = extraParams != null ? JSON.stringify(extraParams) : '';
  useEffect(() => {
    setPage(1);
  }, [extraParamsKey, search, setPage]);

  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('limit', String(pageSize));
  if (search) {
    params.set('search', search);
  }
  if (extraParams) {
    for (const [key, val] of Object.entries(extraParams)) {
      if (val) params.set(key, val);
    }
  }

  const url = `${baseUrl}?${params.toString()}`;

  // The full URL ends the query key, so each term has its own cache entry: a
  // late reply to an earlier term fills only that entry and never replaces
  // the rows of the term on screen.
  const {
    data: response,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...(typeof queryKey === 'string' ? [queryKey] : queryKey), url],
    queryFn: () => api.get<PaginatedResponse<T>>(url),
  });

  const total = response?.total ?? 0;
  const totalPages = pageCount(total);

  return {
    data: response?.data,
    otherCurrencies: response?.otherCurrencies,
    total,
    resultCount: response?.total ?? null,
    page,
    totalPages,
    pageSize,
    setPage,
    search,
    setSearch,
    isLoading,
    isError,
    refetch: () => {
      void refetch();
    },
  };
}

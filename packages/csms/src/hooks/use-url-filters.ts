// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

export interface UrlFilters<K extends string> {
  /** The value of each filter, '' when it is not set. */
  values: Record<K, string>;
  /** Changes one or more filters; '' removes one. */
  set: (changes: Partial<Record<K, string>>) => void;
  clear: () => void;
  /** The filters that are set, as the list request takes them. */
  params: Record<string, string>;
}

/**
 * The filters of a list page, kept in the URL under their request names, so
 * Back, a reload and a shared link keep them and another page can link to the
 * filtered list. The next URL starts from the URL as it is now, not
 * react-router's `prev` (the last rendered params), so two changes before a
 * render keep both.
 *
 * `keys` is a module constant of the page.
 */
export function useUrlFilters<K extends string>(keys: readonly K[]): UrlFilters<K> {
  const [searchParams, setSearchParams] = useSearchParams();
  const values = useMemo(
    () =>
      Object.fromEntries(keys.map((key) => [key, searchParams.get(key) ?? ''])) as Record<
        K,
        string
      >,
    [keys, searchParams],
  );
  const set = useCallback(
    (changes: Partial<Record<K, string>>) => {
      setSearchParams(
        () => {
          const next = new URLSearchParams(window.location.search);
          for (const [key, value] of Object.entries(changes) as [K, string][]) {
            if (value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const clear = useCallback(() => {
    set(Object.fromEntries(keys.map((key) => [key, ''])) as Record<K, string>);
  }, [keys, set]);
  const params = useMemo(
    () => Object.fromEntries(Object.entries<string>(values).filter(([, value]) => value !== '')),
    [values],
  );
  return { values, set, clear, params };
}

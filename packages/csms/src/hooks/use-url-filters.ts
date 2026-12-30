// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

/**
 * What a filter of the address may hold: one of the choices, an id of its form, or any text. The
 * API refuses the rest of the first two, so such a value (an old or a broken link) reads as not set
 * and the list loads without it, never an error page.
 */
export type UrlFilterRule = readonly string[] | RegExp | 'any';

/** The form of the ids the API takes (`prefixedId` in `api/src/lib/id-validation.ts`). */
export const URL_IDS = {
  site: /^sit_[a-z0-9]{12}$/,
  station: /^sta_[a-z0-9]{12}$/,
  driver: /^drv_[a-z0-9]{12}$/,
  role: /^rol_[a-z0-9]{12}$/,
  user: /^usr_[a-z0-9]{12}$/,
} as const;

/** The two values of a yes or no filter. */
export const URL_YES_NO = ['true', 'false'] as const;

/** The value of a filter in the address, '' when it is missing or not one the filter takes. */
export function urlFilterValue(value: string | null, rule: UrlFilterRule): string {
  if (value == null || rule === 'any') return value ?? '';
  const taken = rule instanceof RegExp ? rule.test(value) : rule.includes(value);
  return taken ? value : '';
}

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
 * `rules` names each filter with the values it takes; it is a module constant of the page.
 */
export function useUrlFilters<K extends string>(
  rules: Readonly<Record<K, UrlFilterRule>>,
): UrlFilters<K> {
  const [searchParams, setSearchParams] = useSearchParams();
  const values = useMemo(
    () =>
      Object.fromEntries(
        Object.entries<UrlFilterRule>(rules).map(([key, rule]) => [
          key,
          urlFilterValue(searchParams.get(key), rule),
        ]),
      ) as Record<K, string>,
    [rules, searchParams],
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
    set(Object.fromEntries(Object.keys(rules).map((key) => [key, ''])) as Record<K, string>);
  }, [rules, set]);
  const params = useMemo(
    () => Object.fromEntries(Object.entries<string>(values).filter(([, value]) => value !== '')),
    [values],
  );
  return { values, set, clear, params };
}

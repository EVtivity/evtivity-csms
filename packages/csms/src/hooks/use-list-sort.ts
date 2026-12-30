// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

export type ListSortOrder = 'asc' | 'desc';

/** The sort of one list table, kept in the URL (`sort`, `order`). */
export interface ListSort<K extends string = string> {
  /** The sorted column key, or null for the list's default order. */
  sort: K | null;
  order: ListSortOrder;
  /** Ascending, then descending, then back to the default order. */
  toggle: (key: K) => void;
  /**
   * The query params to send with the list request (`sort`, `order`), empty for the
   * default order. Pass them to `usePaginatedQuery` with the filters, so a new sort
   * starts again at page 1.
   */
  params: Record<string, string>;
}

type Named<Name extends string> = Name | `${string}${Capitalize<Name>}`;

/** The columns whose values a page usually shows as texts, by their key. */
type WordedColumn =
  | Named<
      | 'status'
      | 'state'
      | 'type'
      | 'action'
      | 'source'
      | 'reason'
      | 'method'
      | 'role'
      | 'provider'
      | 'kind'
      | 'purpose'
      | 'category'
      | 'operation'
      | 'outcome'
      | 'phase'
      | 'command'
      | 'direction'
      | 'priority'
      | 'severity'
      | 'online'
      | 'result'
    >
  | 'confirmed'
  | 'loadManagement'
  | 'withinLimits';

/**
 * The text of each value, per column. A column named like one that shows texts must be here, so
 * no list forgets it: `null` when the page shows the value as stored, or when the column has an
 * order of its own (Low to Urgent).
 */
export type SortTexts<K extends string> = {
  readonly [P in Extract<K, WordedColumn>]: Readonly<Record<string, string>> | null;
};

/** The values in the order of their texts in this language, the `valueOrder` of the API. */
export function valueOrderOf(texts: Readonly<Record<string, string>>, language: string): string {
  return Object.entries(texts)
    .sort(([, a], [, b]) => a.localeCompare(b, language))
    .map(([value]) => value)
    .join(',');
}

/**
 * The URL sort of a list table (`frontend/ui.md`, "Sortable columns"). Only keys in `keys`
 * count: a `sort` in the URL that this table does not offer (an old link, another tab's
 * sort) is ignored, so the request never carries a key the API would refuse.
 *
 * @param emptyTexts per column, the text the page shows for an empty value ("Unnamed reservation"):
 *   such rows sort by it (`emptyText`, `standIn` in the API)
 * @param texts per column whose values are shown as translated texts, the text of each value:
 *   the list then follows the texts, not the values (`valueOrder`, `worded` in the API)
 */
export function useListSort<K extends string>(
  keys: readonly K[],
  ...[texts, emptyTexts]: [Extract<K, WordedColumn>] extends [never]
    ? []
    : [texts: SortTexts<K>, emptyTexts?: { readonly [P in K]?: string }]
): ListSort<K> {
  const { i18n } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawSort = searchParams.get('sort');
  const rawOrder = searchParams.get('order');
  const sort =
    rawSort != null && (keys as readonly string[]).includes(rawSort) ? (rawSort as K) : null;
  const order: ListSortOrder = sort != null && rawOrder === 'desc' ? 'desc' : 'asc';

  const toggle = useCallback(
    (key: K) => {
      setSearchParams(
        () => {
          // From the URL as it is now, not `prev` (see `useTab`).
          const next = new URLSearchParams(window.location.search);
          const currentSort = next.get('sort');
          const currentOrder = next.get('order') === 'desc' ? 'desc' : 'asc';
          if (currentSort !== key) {
            next.set('sort', key);
            next.set('order', 'asc');
          } else if (currentOrder === 'asc') {
            next.set('order', 'desc');
          } else {
            next.delete('sort');
            next.delete('order');
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const words =
    sort == null
      ? undefined
      : (texts as Partial<Record<string, Readonly<Record<string, string>> | null>> | undefined)?.[
          sort
        ];
  const valueOrder = words == null ? null : valueOrderOf(words, i18n.language);
  const emptyText = sort == null ? undefined : emptyTexts?.[sort];
  const params = useMemo<Record<string, string>>(
    () =>
      sort == null
        ? {}
        : {
            sort,
            order,
            ...(valueOrder == null || valueOrder === '' ? {} : { valueOrder }),
            ...(emptyText == null ? {} : { emptyText }),
          },
    [sort, order, valueOrder, emptyText],
  );

  return { sort, order, toggle, params };
}

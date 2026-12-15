// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import type { ListSort, ListSortOrder } from '@/hooks/use-list-sort';

/** The value a row sorts by in one column; null or an empty text sorts last. */
export type ClientSortValue = string | number | null | undefined;

/** One value reader per sort key of a table sorted in the browser. */
export type ClientSortAccessors<T, K extends string> = Record<K, (row: T) => ClientSortValue>;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function isBlank(value: ClientSortValue): value is null | undefined | '' {
  return value == null || value === '';
}

/**
 * The rows in the order of `sort` (null: the order they came in). Numbers compare as
 * numbers, texts with the locale collator; blank values stay last in both orders, and
 * equal values keep their incoming order.
 */
export function sortRows<T, K extends string>(
  rows: readonly T[],
  sort: K | null,
  order: ListSortOrder,
  accessors: ClientSortAccessors<T, K>,
): T[] {
  if (sort == null) return [...rows];
  const read = accessors[sort];
  const direction = order === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const va = read(a);
    const vb = read(b);
    if (isBlank(va) || isBlank(vb)) {
      if (isBlank(va) && isBlank(vb)) return 0;
      return isBlank(va) ? 1 : -1;
    }
    const cmp =
      typeof va === 'number' && typeof vb === 'number'
        ? va - vb
        : collator.compare(String(va), String(vb));
    return cmp * direction;
  });
}

/**
 * Sorts a list loaded whole (and paged in the browser with `useClientPage`) by its URL
 * sort (`useListSort`). `pageKey` changes with the sort: pass it in the `useClientPage`
 * reset key, so a new sort starts at page 1. Keep `accessors` a module constant.
 */
export function useClientSort<T, K extends string>(
  rows: readonly T[],
  listSort: ListSort<K>,
  accessors: ClientSortAccessors<T, K>,
): { rows: T[]; pageKey: string } {
  const { sort, order } = listSort;
  const sorted = useMemo(
    () => sortRows(rows, sort, order, accessors),
    [rows, sort, order, accessors],
  );
  return { rows: sorted, pageKey: sort == null ? '' : `${sort}:${order}` };
}

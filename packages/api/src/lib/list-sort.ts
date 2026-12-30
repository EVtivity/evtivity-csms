// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { z } from 'zod';

/** The direction of a list sort. */
export type ListSortOrder = 'asc' | 'desc';

/** What a list route reads from its query: an allowlisted sort key and a direction. */
export interface ListSortParams {
  sort?: string | undefined;
  order?: ListSortOrder | undefined;
  /** The values of a `worded` column in the order of their texts, separated by commas. */
  valueOrder?: string | undefined;
  /** The text the page shows for an empty value of a `standIn` column. */
  emptyText?: string | undefined;
}

/**
 * The query field of a list with `worded` columns. The page shows such a value as a text in the
 * reader's language, and only the page knows the order of those texts.
 */
const valueOrderQuery = {
  valueOrder: z
    .string()
    // The actions of the audit log are the longest list, about 3600 characters.
    .max(5000)
    .optional()
    .describe(
      'The values of the sorted column in the order to list them, separated by commas, for a column whose values are shown as translated texts. Values left out come last.',
    ),
};

/** The query field of a list with `standIn` columns: only the page knows the text in its language. */
const emptyTextQuery = {
  emptyText: z
    .string()
    .max(200)
    .optional()
    .describe(
      'The text shown for an empty value of the sorted column, such as "Unnamed reservation". Rows without a value then sort by this text instead of last.',
    ),
};

/** A sortable column of a list: a Drizzle column or an SQL expression over the list's FROM. */
export type ListSortExpression = AnyColumn | SQL;

/**
 * One list's sortable columns. The keys are what clients send (`sort=name`), never a raw
 * column name: the route schema accepts only these keys (400 `VALIDATION_ERROR` otherwise),
 * and each maps to its own SQL expression.
 */
export interface ListSortDefinition<K extends string> {
  /** The sort keys, for the route schema enum and the OpenAPI spec. */
  readonly keys: readonly [K, ...K[]];
  /** Query schema fields to spread into the list route's querystring schema. */
  readonly query: {
    sort: z.ZodOptional<z.ZodEnum<{ [P in K]: P }>>;
    order: z.ZodOptional<z.ZodEnum<{ asc: 'asc'; desc: 'desc' }>>;
  };
  /**
   * The ORDER BY of one request: the chosen column in the chosen direction with NULLS LAST,
   * then the tie-breaker (the primary key) in the same direction, so paging is stable.
   * Without a sort key, the list's default order, unchanged.
   */
  orderBy(params: ListSortParams): SQL[];
}

/** A list with `worded` columns: its query takes the `valueOrder` of the page too. */
export interface WordedListSortDefinition<K extends string> extends ListSortDefinition<K> {
  readonly query: ListSortDefinition<K>['query'] & typeof valueOrderQuery;
}

/** A list with `standIn` columns: its query takes the `emptyText` of the page too. */
export interface StandInListSortDefinition<K extends string> extends WordedListSortDefinition<K> {
  readonly query: WordedListSortDefinition<K>['query'] & typeof emptyTextQuery;
}

function isNotNullColumn(expression: ListSortExpression): boolean {
  // Read as data, not with drizzle's is(): route tests mock drizzle-orm and the tables.
  const value: unknown = expression;
  return (
    typeof value === 'object' && value !== null && 'notNull' in value && value.notNull === true
  );
}

/**
 * A person's name as one sort expression, the way lists show it ("First Last"); null when
 * both parts are empty, so rows without a person sort last.
 */
export function sortablePersonName(firstName: AnyColumn | SQL, lastName: AnyColumn | SQL): SQL {
  return sql`nullif(trim(concat_ws(' ', ${firstName}, ${lastName})), '')`;
}

function isColumnList(
  value: ListSortExpression | readonly ListSortExpression[],
): value is readonly ListSortExpression[] {
  return Array.isArray(value);
}

interface ListSortOptions<K extends string> {
  /**
   * The primary key of the listed rows: the last ORDER BY term of every sorted request.
   * A key of several columns lists them, each sorted in the chosen direction.
   */
  tieBreaker: ListSortExpression | readonly ListSortExpression[];
  /** The order of a request without a sort key (the list's order before sorting existed). */
  defaultOrder: SQL[];
  /** Columns whose values are shown as translated texts: they follow `valueOrder` when it is sent. */
  worded?: readonly NoInfer<K>[];
  /** The value the text of a worded column depends on, where it is not the column alone. */
  shownAs?: { readonly [P in NoInfer<K>]?: ListSortExpression };
  /** Text columns whose empty value the page shows as a text of its own ("Unnamed reservation"). */
  standIn?: readonly NoInfer<K>[];
}

/**
 * Defines the server-side sort of one list (`api/routes.md`, "List sorting"). Spread
 * `query` into the route's querystring schema and call `orderBy(request.query)` in the
 * SELECT. A sort key the definition does not hold never reaches SQL: the schema refuses it,
 * and `orderBy` falls back to the default order.
 */
export function defineListSort<const K extends string>(
  columns: { readonly [P in K]: ListSortExpression },
  options: ListSortOptions<K> & {
    worded: readonly NoInfer<K>[];
    standIn: readonly NoInfer<K>[];
  },
): StandInListSortDefinition<K>;
export function defineListSort<const K extends string>(
  columns: { readonly [P in K]: ListSortExpression },
  options: ListSortOptions<K> & { worded: readonly NoInfer<K>[] },
): WordedListSortDefinition<K>;
export function defineListSort<const K extends string>(
  columns: { readonly [P in K]: ListSortExpression },
  options: ListSortOptions<K>,
): ListSortDefinition<K>;
export function defineListSort<const K extends string>(
  columns: { readonly [P in K]: ListSortExpression },
  options: ListSortOptions<K>,
): ListSortDefinition<K> {
  const keys = Object.keys(columns) as K[];
  if (keys.length === 0) {
    throw new Error('defineListSort needs at least one sortable column');
  }
  const keyTuple = keys as [K, ...K[]];
  const sortSchema = z
    .enum(keyTuple)
    .optional()
    .describe(`Column to sort by: ${keys.join(', ')}. Without it, the default order applies.`);
  const orderSchema = z
    .enum(['asc', 'desc'])
    .optional()
    .describe('Sort direction (default asc). Used only with sort.');
  return {
    keys: keyTuple,
    query: {
      sort: sortSchema,
      order: orderSchema,
      ...(options.worded == null ? {} : valueOrderQuery),
      ...(options.standIn == null ? {} : emptyTextQuery),
    },
    orderBy(params: ListSortParams): SQL[] {
      const key = params.sort;
      if (key == null || !Object.prototype.hasOwnProperty.call(columns, key)) {
        return options.defaultOrder;
      }
      const expression = columns[key as K];
      const direction = params.order === 'desc' ? sql.raw('desc') : sql.raw('asc');
      // Tagged templates only (no sql.join): route tests mock drizzle-orm's sql tag.
      const [first, ...rest] = isColumnList(options.tieBreaker)
        ? options.tieBreaker
        : [options.tieBreaker];
      const tieBreaker = rest.reduce<SQL>(
        (order, column) => sql`${order}, ${column} ${direction}`,
        sql`${first} ${direction}`,
      );
      if (params.valueOrder != null && options.worded?.includes(key as K) === true) {
        return [
          sql`array_position(string_to_array(${params.valueOrder}, ','), (${options.shownAs?.[key as K] ?? expression})::text) ${direction} nulls last`,
          tieBreaker,
        ];
      }
      if (params.emptyText != null && options.standIn?.includes(key as K) === true) {
        return [
          sql`coalesce(nullif(${expression}, ''), ${params.emptyText}) ${direction}`,
          tieBreaker,
        ];
      }
      // A NOT NULL column has no nulls to place: leaving NULLS LAST out lets a plain index
      // serve the descending sort too (a backward scan reads DESC NULLS FIRST).
      if (isNotNullColumn(expression)) {
        return [sql`${expression} ${direction}`, tieBreaker];
      }
      return [sql`${expression} ${direction} nulls last`, tieBreaker];
    },
  };
}

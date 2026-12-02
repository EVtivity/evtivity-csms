// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * A small in-memory stand-in for the drizzle query builder in unit tests that
 * must check what a service writes, not only what it reads: tables are arrays
 * of rows, `where` conditions are evaluated, updates change rows, inserts add
 * them, unique keys raise 23505 and a transaction that throws rolls back.
 *
 * Use it with `vi.mock('drizzle-orm', ...)` returning `drizzleOps` and with the
 * tables of `makeTable` in the `@evtivity/database` mock. Supported: select
 * (columns, count(), innerJoin, where, orderBy, limit, offset, for), update
 * (set, where, returning), insert (values, onConflictDoNothing, returning),
 * transaction. Conditions: eq, and, gt, isNull, isNotNull; `sql` fragments
 * `lower(<col>)` and a custom resolver for anything else.
 */

type Row = Record<string, unknown>;
type Ctx = Record<string, Row>;

interface ColRef {
  __col: true;
  table: string;
  name: string;
}

type Expr =
  | ColRef
  | { op: 'eq' | 'gt'; a: unknown; b: unknown }
  | { op: 'and'; xs: unknown[] }
  | { op: 'isNull' | 'isNotNull' | 'desc' | 'asc'; a: unknown }
  | { op: 'count' }
  | { op: 'sql'; text: string; values: unknown[] };

export interface Table {
  __table: string;
  [column: string]: unknown;
}

/** A table object whose every property is a column reference. */
export function makeTable(name: string): Table {
  return new Proxy({} as Table, {
    get(_target, prop) {
      if (prop === '__table') return name;
      if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
      return { __col: true, table: name, name: prop } satisfies ColRef;
    },
  });
}

/** The drizzle-orm operators the services use, as plain expression objects. */
export const drizzleOps = {
  eq: (a: unknown, b: unknown) => ({ op: 'eq', a, b }),
  gt: (a: unknown, b: unknown) => ({ op: 'gt', a, b }),
  and: (...xs: unknown[]) => ({ op: 'and', xs: xs.filter((x) => x != null) }),
  isNull: (a: unknown) => ({ op: 'isNull', a }),
  isNotNull: (a: unknown) => ({ op: 'isNotNull', a }),
  desc: (a: unknown) => ({ op: 'desc', a }),
  asc: (a: unknown) => ({ op: 'asc', a }),
  count: () => ({ op: 'count' }),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({
      op: 'sql',
      text: strings.join('?'),
      values,
    }),
    { raw: (text: string) => ({ op: 'sql', text, values: [] }) },
  ),
};

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function isCol(x: unknown): x is ColRef {
  return typeof x === 'object' && x != null && '__col' in x;
}

/** An operator node (eq, and, count, sql, ...); a column reference is not one. */
function isExpr(x: unknown): x is Exclude<Expr, ColRef> {
  return typeof x === 'object' && x != null && 'op' in x;
}

function comparable(v: unknown): unknown {
  if (v instanceof Date) return v.getTime();
  return v;
}

export interface MiniDbOptions {
  /** Default column values per table for an insert. */
  defaults?: Record<string, (now: Date) => Row>;
  /** Unique keys per table (each a list of columns). */
  unique?: Record<string, string[][]>;
  /** Resolves an `sql` fragment the helper does not know (for example an exists subquery). */
  sqlValue?: (text: string, ctx: Ctx, db: MiniDb) => unknown;
  /** The clock of inserted rows. */
  now?: () => Date;
}

export interface Lock {
  table: string;
  mode: string;
  rows: number;
}

export interface MiniDb {
  tables: Record<string, Row[]>;
  locks: Lock[];
  /** Every statement in order: `select:<table>`, `update:<table>`, `insert:<table>`. */
  log: string[];
  db: Record<string, unknown>;
  /** Called before each inserted row; throw to make the insert fail. */
  onInsert: ((table: string, row: Row) => void) | null;
  reset: () => void;
}

export function createMiniDb(opts: MiniDbOptions = {}): MiniDb {
  const state: MiniDb = {
    tables: {},
    locks: [],
    log: [],
    db: {},
    onInsert: null,
    reset: () => {
      state.onInsert = null;
      state.tables = {};
      state.locks = [];
      state.log = [];
      seq = 0;
    },
  };
  let seq = 0;
  const now = opts.now ?? (() => new Date());

  const rowsOf = (t: string): Row[] => (state.tables[t] ??= []);

  function value(expr: unknown, ctx: Ctx): unknown {
    if (isCol(expr)) return ctx[expr.table]?.[expr.name];
    if (isExpr(expr) && expr.op === 'sql') {
      if (expr.text.startsWith('lower(')) {
        const v = value(expr.values[0], ctx);
        return typeof v === 'string' ? v.toLowerCase() : v;
      }
      if (opts.sqlValue != null) return opts.sqlValue(expr.text, ctx, state);
      throw new Error(`mini-drizzle: unknown sql fragment ${expr.text}`);
    }
    return expr;
  }

  function test(cond: unknown, ctx: Ctx): boolean {
    if (cond == null) return true;
    const e = cond as Expr;
    switch ((e as { op?: string }).op) {
      case 'and':
        return (e as { xs: unknown[] }).xs.every((x) => test(x, ctx));
      case 'eq': {
        const { a, b } = e as { a: unknown; b: unknown };
        return comparable(value(a, ctx)) === comparable(value(b, ctx));
      }
      case 'gt': {
        const { a, b } = e as { a: unknown; b: unknown };
        const va = comparable(value(a, ctx));
        const vb = comparable(value(b, ctx));
        return va != null && vb != null && (va as number) > (vb as number);
      }
      case 'isNull':
        return value((e as { a: unknown }).a, ctx) == null;
      case 'isNotNull':
        return value((e as { a: unknown }).a, ctx) != null;
      default:
        throw new Error(`mini-drizzle: unknown condition ${JSON.stringify(cond)}`);
    }
  }

  function project(cols: Record<string, unknown> | undefined, ctx: Ctx, main: string): Row {
    if (cols == null) return { ...ctx[main] };
    const out: Row = {};
    for (const [k, v] of Object.entries(cols)) out[k] = value(v, ctx);
    return out;
  }

  function checkUnique(table: string, row: Row): boolean {
    for (const key of opts.unique?.[table] ?? []) {
      const clash = rowsOf(table).some((r) =>
        key.every((c) => r[c] != null && comparable(r[c]) === comparable(row[c])),
      );
      if (clash) return false;
    }
    return true;
  }

  function selectBuilder(cols?: Record<string, unknown>) {
    let main = '';
    const joins: Array<{ table: string; on: unknown }> = [];
    let where: unknown;
    let order: unknown[] = [];
    let limit: number | undefined;
    let offset = 0;
    let lock: string | undefined;
    const run = (): Row[] => {
      state.log.push(`select:${main}`);
      let ctxs: Ctx[] = rowsOf(main).map((r) => ({ [main]: r }));
      for (const j of joins) {
        ctxs = ctxs.flatMap((c) =>
          rowsOf(j.table)
            .map((r) => ({ ...c, [j.table]: r }))
            .filter((cc) => test(j.on, cc)),
        );
      }
      ctxs = ctxs.filter((c) => test(where, c));
      if (lock != null) state.locks.push({ table: main, mode: lock, rows: ctxs.length });
      if (cols != null && Object.values(cols).some((v) => isExpr(v) && v.op === 'count')) {
        const out: Row = {};
        for (const [k, v] of Object.entries(cols)) {
          out[k] = isExpr(v) && v.op === 'count' ? ctxs.length : value(v, ctxs[0] ?? {});
        }
        return [out];
      }
      for (const o of [...order].reverse()) {
        const e = o as { op: string; a: unknown };
        const col = isExpr(o) && (e.op === 'desc' || e.op === 'asc') ? e.a : o;
        const dir = isExpr(o) && e.op === 'desc' ? -1 : 1;
        ctxs = [...ctxs].sort((x, y) => {
          const a = comparable(value(col, x)) as number;
          const b = comparable(value(col, y)) as number;
          return a === b ? 0 : (a > b ? 1 : -1) * dir;
        });
      }
      ctxs = ctxs.slice(offset, limit == null ? undefined : offset + limit);
      return ctxs.map((c) => project(cols, c, main));
    };
    const b: Record<string, unknown> = {
      from: (t: Table) => ((main = t.__table), b),
      innerJoin: (t: Table, on: unknown) => (joins.push({ table: t.__table, on }), b),
      where: (w: unknown) => ((where = w), b),
      orderBy: (...o: unknown[]) => ((order = o), b),
      limit: (n: number) => ((limit = n), b),
      offset: (n: number) => ((offset = n), b),
      for: (mode: string) => ((lock = mode), b),
      then: (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        try {
          return Promise.resolve(run()).then(res, rej);
        } catch (err) {
          return Promise.reject(toError(err)).then(res, rej);
        }
      },
    };
    return b;
  }

  function updateBuilder(t: Table) {
    const table = t.__table;
    let set: Row = {};
    let where: unknown;
    let returning: Record<string, unknown> | undefined;
    let wantsRows = false;
    const run = (): Row[] => {
      state.log.push(`update:${table}`);
      const hit = rowsOf(table).filter((r) => test(where, { [table]: r }));
      for (const r of hit) Object.assign(r, set);
      return wantsRows ? hit.map((r) => project(returning, { [table]: r }, table)) : [];
    };
    const b: Record<string, unknown> = {
      set: (s: Row) => ((set = s), b),
      where: (w: unknown) => ((where = w), b),
      returning: (cols?: Record<string, unknown>) => ((returning = cols), (wantsRows = true), b),
      then: (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        try {
          return Promise.resolve(run()).then(res, rej);
        } catch (err) {
          return Promise.reject(toError(err)).then(res, rej);
        }
      },
    };
    return b;
  }

  function insertBuilder(t: Table) {
    const table = t.__table;
    let values: Row[] = [];
    let ignoreConflict = false;
    let returning: Record<string, unknown> | undefined;
    let wantsRows = false;
    const run = (): Row[] => {
      state.log.push(`insert:${table}`);
      const out: Row[] = [];
      for (const v of values) {
        seq += 1;
        const row: Row = {
          id: `${table.slice(0, 3)}_${String(seq).padStart(12, '0')}`,
          ...(opts.defaults?.[table]?.(now()) ?? {}),
          ...v,
        };
        state.onInsert?.(table, row);
        if (!checkUnique(table, row)) {
          if (ignoreConflict) continue;
          throw Object.assign(new Error('duplicate key value'), { code: '23505' });
        }
        rowsOf(table).push(row);
        out.push(row);
      }
      return wantsRows ? out.map((r) => project(returning, { [table]: r }, table)) : [];
    };
    const b: Record<string, unknown> = {
      values: (v: Row | Row[]) => ((values = Array.isArray(v) ? v : [v]), b),
      onConflictDoNothing: () => ((ignoreConflict = true), b),
      returning: (cols?: Record<string, unknown>) => ((returning = cols), (wantsRows = true), b),
      then: (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        try {
          return Promise.resolve(run()).then(res, rej);
        } catch (err) {
          return Promise.reject(toError(err)).then(res, rej);
        }
      },
    };
    return b;
  }

  const db: Record<string, unknown> = {
    select: (cols?: Record<string, unknown>) => selectBuilder(cols),
    update: (t: Table) => updateBuilder(t),
    insert: (t: Table) => insertBuilder(t),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = structuredClone(state.tables);
      try {
        return await fn(db);
      } catch (err) {
        state.tables = snapshot;
        throw err;
      }
    },
  };
  state.db = db;
  return state;
}

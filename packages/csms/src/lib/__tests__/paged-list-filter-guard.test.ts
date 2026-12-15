// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

/**
 * A paged list filters on the server. The rows `usePaginatedQuery` returns are
 * one page (10 rows), so a filter applied to them in the browser hides rows of
 * that page only and never reaches the other pages or the total (the Logs API
 * tab status filter did this). This guard parses every CSMS source file and
 * fails on a `.filter(` call on the `data` of a `usePaginatedQuery` result:
 * send the filter in its `extraParams` instead.
 *
 * Places listed in `ALLOWED` keep their browser filter, each with a reason.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** `<file> <variable>` entries that stay as they are, with the reason. */
const ALLOWED: Record<string, string> = {};

/** Names bound to the `data` of a `usePaginatedQuery(...)` result in the file. */
function pagedDataNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  function visit(node: ts.Node): void {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer != null &&
      ts.isCallExpression(node.initializer) &&
      node.initializer.expression.getText() === 'usePaginatedQuery' &&
      ts.isObjectBindingPattern(node.name)
    ) {
      for (const el of node.name.elements) {
        const key = (el.propertyName ?? el.name).getText();
        if (key === 'data' && ts.isIdentifier(el.name)) names.add(el.name.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return names;
}

/** Findings of one source file, as `<file> <variable>` strings. */
function pagedListFilterFindings(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = pagedDataNames(sf);
  if (names.size === 0) return [];
  const found = new Set<string>();
  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'filter'
    ) {
      let target: ts.Expression = node.expression.expression;
      while (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target)) {
        target = target.expression;
      }
      if (ts.isIdentifier(target) && names.has(target.text)) {
        found.add(`${file} ${target.text}`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return [...found];
}

// Whole-app scans parse every file, which takes several seconds under the coverage run.
const FULL_SCAN_TIMEOUT_MS = 30_000;

// The whole-app scan runs once and both checks read it.
let scanned: string[] | undefined;
function allFindings(): string[] {
  scanned ??= Object.entries(SOURCES).flatMap(([file, source]) =>
    pagedListFilterFindings(file, source),
  );
  return scanned;
}

describe('paged list filter guard', () => {
  it('detects a browser filter on the rows of a paged list', () => {
    const src = `
      export function A() {
        const { data: logs } = usePaginatedQuery('x', '/v1/x');
        const shown = useMemo(() => logs?.filter((l) => l.statusCode >= 400), [logs]);
        const { data } = usePaginatedQuery('y', '/v1/y');
        return <>{data!.filter(Boolean).map(() => null)}{shown}</>;
      }`;
    expect(pagedListFilterFindings('a.tsx', src).sort()).toEqual(['a.tsx data', 'a.tsx logs']);
  });

  it('allows other lists and other array methods', () => {
    const src = `
      export function A() {
        const { data: logs } = usePaginatedQuery('x', '/v1/x', { status });
        const { data: options } = useQuery({ queryKey: ['o'], queryFn });
        const failed = logs?.some((l) => l.failed);
        return <>{options?.filter(Boolean)}{logs?.map(() => null)}{failed}</>;
      }`;
    expect(pagedListFilterFindings('a.tsx', src)).toEqual([]);
  });

  it('filters every paged list on the server', { timeout: FULL_SCAN_TIMEOUT_MS }, () => {
    const found = allFindings().filter((entry) => !Object.hasOwn(ALLOWED, entry));
    expect(found).toEqual([]);
  });

  it('lists only allowed entries that still occur', { timeout: FULL_SCAN_TIMEOUT_MS }, () => {
    const all = new Set(allFindings());
    expect(Object.keys(ALLOWED).filter((entry) => !all.has(entry))).toEqual([]);
  });
});

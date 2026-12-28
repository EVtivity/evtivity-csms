// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// A failed refresh sets `isError` of a query and keeps its data. A page that shows its error on
// `isError` then drops what it loaded, and with it an open dialog and the text typed there. What is
// shown in place of content asks `isLoadingError` (failed, and nothing to show) or the data itself.
// `isRefetchError` is for a note beside the content. Mutations keep `isError`.

const SOURCES: Record<string, string> = import.meta.glob(
  ['../../**/*.{ts,tsx}', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

const QUERY_HOOKS = new Set(['useQuery', 'useInfiniteQuery', 'useSuspenseQuery']);
/** False or true after a failed refresh as well, with the data still there. */
const REFUSED = new Set(['isError', 'isSuccess', 'status']);

type Scope = Map<string, 'query' | 'error' | 'other'>;

function parse(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function callee(node: ts.Expression | undefined): string | null {
  return node != null && ts.isCallExpression(node) && ts.isIdentifier(node.expression)
    ? node.expression.text
    : null;
}

/** The hooks of these files that return a query as it is. */
function hooksReturningQueries(files: readonly ts.SourceFile[]): Set<string> {
  const hooks = new Set(QUERY_HOOKS);
  for (let size = 0; size !== hooks.size; ) {
    size = hooks.size;
    for (const file of files) {
      const visit = (node: ts.Node, hook: string | null): void => {
        let name = hook;
        if (ts.isFunctionDeclaration(node)) name = node.name?.text ?? null;
        else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
          const f = node.initializer;
          if (f != null && ts.isArrowFunction(f)) {
            if (hooks.has(callee(f.body as ts.Expression) ?? '')) hooks.add(node.name.text);
            name = node.name.text;
          }
        } else if (ts.isArrowFunction(node) && !ts.isVariableDeclaration(node.parent)) name = null;
        if (ts.isReturnStatement(node) && name?.startsWith('use') === true) {
          if (hooks.has(callee(node.expression) ?? '')) hooks.add(name);
        }
        ts.forEachChild(node, (child) => {
          visit(child, name);
        });
      };
      visit(file, null);
    }
  }
  return hooks;
}

/** The uses of a query flag that a failed refresh sets, as `<line> <text>`. */
function offences(file: ts.SourceFile, hooks: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const report = (node: ts.Node): void => {
    const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    out.push(`${String(line)} ${node.getText()}`);
  };
  const scopes: Scope[] = [new Map()];
  const kindOf = (name: string): string | undefined =>
    [...scopes]
      .reverse()
      .find((s) => s.has(name))
      ?.get(name);
  const isQueryError = (node: ts.Expression): boolean =>
    ts.isIdentifier(node)
      ? kindOf(node.text) === 'error'
      : ts.isPropertyAccessExpression(node) &&
        node.name.text === 'error' &&
        ts.isIdentifier(node.expression) &&
        kindOf(node.expression.text) === 'query';

  const declare = (node: ts.VariableDeclaration | ts.ParameterDeclaration): void => {
    const scope = scopes[scopes.length - 1];
    if (scope == null) return;
    const isQuery =
      hooks.has(callee(node.initializer) ?? '') ||
      /\bUse(?:Infinite)?QueryResult\b/.test(node.type?.getText() ?? '') ||
      // A helper that takes any query: `(query: { isError: boolean; refetch: () => unknown })`.
      (node.type != null &&
        ts.isTypeLiteralNode(node.type) &&
        /\brefetch\b/.test(node.type.getText()) &&
        /\bis(?:Loading)?Error\b/.test(node.type.getText()));
    if (ts.isIdentifier(node.name)) scope.set(node.name.text, isQuery ? 'query' : 'other');
    if (!ts.isObjectBindingPattern(node.name)) return;
    for (const el of node.name.elements) {
      if (!ts.isIdentifier(el.name)) continue;
      const property = (el.propertyName ?? el.name).getText();
      if (isQuery && REFUSED.has(property)) report(el);
      // A hook that returns a query beside other values names it `query` or `<what>Query`.
      const handedOn = !isQuery && /(?:^q|Q)uery$/.test(property);
      scope.set(
        el.name.text,
        handedOn ? 'query' : isQuery && property === 'error' ? 'error' : 'other',
      );
    }
  };

  const visit = (node: ts.Node, inEffect: boolean): void => {
    const opens = ts.isFunctionLike(node) || ts.isBlock(node);
    if (opens) scopes.push(new Map());
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) declare(node);
    if (
      ts.isPropertyAccessExpression(node) &&
      REFUSED.has(node.name.text) &&
      ts.isIdentifier(node.expression) &&
      kindOf(node.expression.text) === 'query'
    ) {
      report(node);
    }
    // An effect may log the error; what is shown may not depend on there being one.
    if (
      !inEffect &&
      ts.isBinaryExpression(node) &&
      node.right.kind === ts.SyntaxKind.NullKeyword &&
      isQueryError(node.left)
    ) {
      report(node);
    }
    const effect = inEffect || callee(node as ts.Expression) === 'useEffect';
    ts.forEachChild(node, (child) => {
      visit(child, effect);
    });
    if (opens) scopes.pop();
  };
  visit(file, false);
  return out;
}

function offenders(sources: Record<string, string>): string[] {
  // Only the files that can hold a hook or a use: parsing every file of the app takes seconds.
  const pick = (may: RegExp) =>
    Object.entries(sources)
      .filter(([, text]) => may.test(text))
      .map(([name, text]) => parse(name, text));
  const hooks = hooksReturningQueries(pick(/(?:return|=>)\s+use\w+[(<]/));
  const uses = pick(/\b(?:isError|isSuccess|status|error)\b/).filter((file) =>
    [...hooks, 'query', 'Query'].some((name) => file.text.includes(name)),
  );
  return uses.flatMap((f) => offences(f, hooks).map((o) => `${f.fileName}:${o}`));
}

describe('what a failed refresh does to a loaded page', () => {
  it('no query shows its error in place of data it still holds', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(200);
    expect(offenders(SOURCES)).toEqual([]);
  });

  it('finds destructured and dotted uses, through a hook as well, and leaves mutations alone', () => {
    const found = offenders({
      'hook.ts': `export function useSim(id: string) { return useQuery({ queryKey: [id] }); }`,
      'page.tsx': `
        function A() {
          const { data, isError } = useQuery({});
          const { isError: failed, error } = useSim('1');
          const list = useInfiniteQuery({});
          const save = useMutation({});
          if (list.isError || !list.isSuccess || save.isError) return null;
          return error != null ? <E /> : <B />;
        }
        function B({ list }: { list: Row[] }) {
          const save = useQuery({});
          const { isLoadingError, isRefetchError } = useQuery({});
          useEffect(() => { if (save.error != null) console.warn(save.error); }, [save.error]);
          return <p>{save.isLoadingError}</p>;
        }
        function C({ query }: C) { const save = useMutation({}); return save.isError; }
        function D(query: UseQueryResult<Row>) { return query.isError; }
        function F(query: { isError: boolean; refetch: () => unknown }) { return query.isError; }
        function E() { const { query: legal } = useLegalState(); return legal.isError; }`,
    });
    expect(found).toEqual([
      'page.tsx:3 isError',
      'page.tsx:4 isError: failed',
      'page.tsx:7 list.isError',
      'page.tsx:7 list.isSuccess',
      'page.tsx:8 error != null',
      'page.tsx:17 query.isError',
      'page.tsx:18 query.isError',
      'page.tsx:19 legal.isError',
    ]);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import ts from 'typescript';

/**
 * React calls the hooks of a component by their order. A hook behind `&&`, a
 * condition, a loop or an early return changes that order when the answer
 * changes, and the page breaks ("Rendered more hooks than during the previous
 * render"). This scans every CSMS and portal source file for such a call.
 */

const SOURCES = {
  ...import.meta.glob<string>(['../../**/*.{ts,tsx}', '!**/__tests__/**'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
  ...import.meta.glob<string>(['../../../../portal/src/**/*.{ts,tsx}', '!**/__tests__/**'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
};

const SHORT_CIRCUIT = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

function isHookCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return /^use[A-Z]/.test(callee.text);
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'React' &&
    /^use[A-Z]/.test(callee.name.text)
  );
}

/** Whether the statement can leave the function; functions inside it do not count. */
function canReturn(node: ts.Node): boolean {
  if (ts.isReturnStatement(node)) return true;
  if (ts.isFunctionLike(node)) return false;
  return ts.forEachChild(node, canReturn) ?? false;
}

/** Whether `child` runs only sometimes, or more than once, when `parent` runs. */
function isConditional(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isBinaryExpression(parent)) {
    return SHORT_CIRCUIT.has(parent.operatorToken.kind) && child === parent.right;
  }
  if (ts.isConditionalExpression(parent)) return child !== parent.condition;
  if (ts.isIfStatement(parent) || ts.isSwitchStatement(parent)) return child !== parent.expression;
  if (ts.isIterationStatement(parent, false) || ts.isTryStatement(parent)) return true;
  if (ts.isBlock(parent) && ts.isFunctionLike(parent.parent)) {
    const index = parent.statements.indexOf(child as ts.Statement);
    return parent.statements.slice(0, index).some(canReturn);
  }
  return false;
}

function conditionalHooks(path: string, source: string): string[] {
  const kind = path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (isHookCall(node)) {
      let child: ts.Node = node;
      while (!ts.isFunctionLike(child) && !ts.isSourceFile(child)) {
        if (isConditional(child.parent, child)) {
          const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          found.push(`${path}:${String(line)} ${node.expression.getText()}`);
          break;
        }
        child = child.parent;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('hooks run in the same order on every render', () => {
  it.each([
    ['&&', 'function A() { const a = useA() && useB(); }'],
    ['||', 'function A() { const a = useA() || !useB(); }'],
    ['a condition', 'function A(p) { const a = p.x ? useB() : null; }'],
    ['an if', 'function A(p) { if (p.x) { useB(); } }'],
    ['a loop', 'function A(p) { for (const x of p.list) useB(x); }'],
    ['an early return', 'function A(p) { if (p.x) return null; useB(); return 1; }'],
  ])('finds a hook behind %s', (_name, source) => {
    expect(conditionalHooks('a.ts', source)).toHaveLength(1);
  });

  it('accepts a hook before a condition and inside its own function', () => {
    const source =
      'function A(p) { const a = useA() && p.x; if (useB()) return null; return a; }' +
      ' function useC() { const f = () => { return 1; }; return useD(f); }';
    expect(conditionalHooks('a.ts', source)).toEqual([]);
  });

  it('finds none in the CSMS and the portal', () => {
    expect(Object.keys(SOURCES).some((p) => p.includes('/portal/src/'))).toBe(true);
    const found = Object.entries(SOURCES).flatMap(([p, source]) => conditionalHooks(p, source));
    expect(found).toEqual([]);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

// A failed write leaves its dialog open with what was typed (a refund
// without a connection closed the dialog and forgot the amount and the reason). A dialog with a
// field closes in the `onSuccess` of its write, never in the click that sends it.

const SOURCES = import.meta.glob<string>(
  ['../../**/*.tsx', '../../../../portal/src/**/*.tsx', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

const FIELD = /^(?:Textarea|Select|Checkbox|FormField|\w*(?:Input|Picker|Field|Fields|Select))$/;
const CLOSES = /^(?:set\w+\((?:false|null)\)|on(?:OpenChange|Close)\((?:false)?\)|close\w*\(\));?$/;

type Handler = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;

/** Whether a statement sends a write itself, not in a callback. */
function sends(node: ts.Node): boolean {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return false;
  if (ts.isCallExpression(node) && /(?:^|\.)mutate$/.test(node.expression.getText())) return true;
  return node.getChildren().some(sends);
}

/** The click closes the dialog: a ConfirmDialog without `return false` after the write, or a close beside it. */
function closesEarly(handler: Handler, isConfirm: boolean): boolean {
  if (handler.body == null || !sends(handler.body)) return false;
  const early: string[] = [];
  const visit = (node: ts.Node): void => {
    // A callback of the write (`onSuccess`) runs with the answer.
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return;
    if (ts.isBlock(node)) {
      const at = node.statements.findIndex(sends);
      const after = at === -1 ? [] : node.statements.slice(at + 1).map((s) => s.getText());
      early.push(...after.filter((s) => CLOSES.test(s) || (isConfirm && s === 'return true;')));
    }
    ts.forEachChild(node, visit);
  };
  visit(handler.body);
  const last = ts.isBlock(handler.body) ? handler.body.statements.at(-1)?.getText() : undefined;
  return early.length > 0 || (isConfirm && last !== 'return false;');
}

/** The dialogs of a file with a field whose sending click closes them. */
function earlyDialogs(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const handlers = new Map<string, Handler>();
  const found: string[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name != null) handlers.set(node.name.text, node);
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer != null &&
      ts.isArrowFunction(node.initializer)
    ) {
      handlers.set(node.name.getText(), node.initializer);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const inspect = (dialog: ts.JsxElement): void => {
    const isConfirm = dialog.openingElement.tagName.getText() === 'ConfirmDialog';
    const fields: string[] = [];
    const used: Handler[] = [];
    const walk = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        if (node !== dialog.openingElement && FIELD.test(node.tagName.getText())) {
          fields.push(node.tagName.getText());
        }
      }
      if (ts.isJsxAttribute(node) && /^on(?:Confirm|Submit|Click)$/.test(node.name.getText())) {
        const value =
          node.initializer != null && ts.isJsxExpression(node.initializer)
            ? node.initializer.expression
            : undefined;
        const handler =
          value != null && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
            ? value
            : handlers.get(value?.getText() ?? '');
        if (handler != null) used.push(handler);
      }
      ts.forEachChild(node, walk);
    };
    walk(dialog);
    if (fields.length > 0 && used.some((handler) => closesEarly(handler, isConfirm))) {
      const { line } = sf.getLineAndCharacterOfPosition(dialog.getStart());
      found.push(`${file}:${String(line + 1)}`);
    }
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxElement(node) &&
      /^(?:Confirm)?Dialog$/.test(node.openingElement.tagName.getText())
    ) {
      inspect(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('a dialog with a field', () => {
  it('stays open until its write succeeded, in both apps', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(300);
    const early = Object.entries(SOURCES).flatMap(([file, source]) => earlyDialogs(file, source));
    expect(early).toEqual([]);
  }, 30_000);

  it('is found when it closes in the click', () => {
    const confirm = (handler: string): string =>
      `const a = <ConfirmDialog onConfirm={() => { ${handler} }}><Textarea /></ConfirmDialog>;`;
    expect(earlyDialogs('x', confirm('save.mutate(v);'))).toHaveLength(1);
    expect(earlyDialogs('x', confirm('save.mutate(v); return true;'))).toHaveLength(1);
    expect(earlyDialogs('x', confirm('save.mutate(v); return false;'))).toHaveLength(0);
    const dialog = `const a = <Dialog><form onSubmit={() => { save.mutate(v); setOpen(false); }}><Input /></form></Dialog>;`;
    expect(earlyDialogs('x', dialog)).toHaveLength(1);
  });
});

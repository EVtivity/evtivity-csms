// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import ts from 'typescript';

/**
 * No write control a viewer cannot use: every
 * create, edit, delete, command, assign or upload control is hidden unless the
 * viewer holds the permission its API route checks. The shared write buttons
 * require an `access` prop (`lib/write-access.ts`) and render nothing without
 * it. This guard fails when a shared write button loses that required prop or
 * its check, when a call site passes a literal `access={true}`, and when a
 * plain control (a `Button`, `<button>`, `IconActionButton` or a switch) whose
 * handler sends a write request renders outside a permission condition
 * (`{canX && ...}`, `canX ? ... : ...`, an early return without it, or a handler
 * passed only with it), unless `ALLOWED` names it with the reason. A handler
 * that calls a hook which sends the write (`useSimulateAction(...).run`, a
 * destructured `run`) counts as a write too.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Every module that may export a hook, `.ts` and `.tsx`. */
const HOOK_SOURCES = import.meta.glob<string>(
  ['../../**/*.ts', '../../**/*.tsx', '!**/__tests__/**'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

/** The shared write buttons: each takes the required `access` prop. */
const WRITE_BUTTONS = [
  'abort',
  'add-icon',
  'attach',
  'bill-to',
  'block',
  'confirm',
  'create',
  'credit-note',
  'detach',
  'disable',
  'disable-icon',
  'duplicate',
  'edit',
  'edit-icon',
  'email',
  'enable',
  'enable-icon',
  'generate',
  'import',
  'make-default',
  'mark-paid',
  'plug-in-icon',
  'push',
  'recalculate',
  'record-payment',
  'refund',
  'reject',
  'remove',
  'remove-icon',
  'reset',
  'restore-icon',
  'retire-icon',
  'save',
  'send',
  'start',
  'stop',
  'stop-icon',
  'unplug-icon',
  'upload',
  'use-vehicle',
  'verify',
  'void',
].map((name) => `components/${name}-button.tsx`);

/** Plain controls whose handler can send a write request. */
const CONTROL_TAGS = new Set([
  'Button',
  'button',
  'IconActionButton',
  'RefreshButton',
  'RefreshIconButton',
  'Toggle',
  'ConfirmToggle',
  'SettingToggleRow',
]);
const HANDLER_ATTRS = new Set(['onClick', 'onCheckedChange', 'onChange', 'onConfirm']);

/** A handler that writes: a mutation call or a direct write request. */
const WRITE_CALL = /\.mutate(Async)?\(|\bapi\.(post|put|patch|delete)\(/;

/** A condition that decides on the viewer's permission. */
const PERMISSION_CONDITION =
  /\b(can[A-Z]\w*|allowed|\w*[Ww]rit(e|er|able)\w*|\w*[Pp]ermission\w*|showWrite\w*|isFleetUser|readOnly)\b/;

/**
 * Plain write controls drawn without a permission condition of their own, as
 * `<file>|<handler start>`, with the reason (the component only renders behind
 * a check of its caller, or the action needs no permission).
 */
const ALLOWED: Record<string, string> = {
  'components/profile/ProfileNotifications.tsx|(checked) => { save({ smsEnabled: checked }); }':
    "The viewer's own notification preferences (PUT /v1/users/me/notification-preferences, self service).",
  'components/StationSimulate.tsx|() => { void handleAction(config); }':
    'StationDetail renders the Simulate tab only for a simulator station with stations:write (canWriteStations).',
  'components/layout/LayoutSimulatePanel.tsx|() => { void simulate.run(action, { evseId, ...(TOKEN_ACTION':
    'StationLayoutPopup renders the panel only behind canSimulate (stations:write and a simulator station).',
  'components/user/SsoLinkCard.tsx|confirm':
    "Profile shows it for the viewer's own account; UserDetail renders it only behind canWriteAccount (canAdminister and users:write).",
};

interface Finding {
  key: string;
  line: number;
}

function tagName(node: ts.JsxOpeningLikeElement): string {
  return node.tagName.getText();
}

function handlerBodies(source: ts.SourceFile): Map<string, string> {
  const bodies = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name != null) {
      bodies.set(node.name.text, node.getText(source));
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer != null &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      bodies.set(node.name.text, node.initializer.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return bodies;
}

/** The exported hooks (`useX`) whose own body sends a write request. */
export function writeHookNames(sources: Iterable<readonly [string, string]>): Set<string> {
  const names = new Set<string>();
  for (const [file, text] of sources) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const statement of source.statements) {
      if (
        ts.isFunctionDeclaration(statement) &&
        statement.name != null &&
        /^use[A-Z]/.test(statement.name.text) &&
        statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true &&
        WRITE_CALL.test(statement.getText(source))
      ) {
        names.add(statement.name.text);
      }
    }
  }
  return names;
}

/** The names a file binds to the result of a write hook (`const sim = useX()`, `const { run } = useX()`). */
function writeHookBindings(source: ts.SourceFile, hooks: ReadonlySet<string>): Set<string> {
  const bound = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer != null &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      hooks.has(node.initializer.expression.text)
    ) {
      if (ts.isIdentifier(node.name)) bound.add(node.name.text);
      else if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (ts.isIdentifier(element.name)) bound.add(element.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return bound;
}

function writesDirectly(text: string, hookBound: ReadonlySet<string>): boolean {
  if (WRITE_CALL.test(text)) return true;
  const names = text.match(/\b[A-Za-z_]\w*\b/g) ?? [];
  return names.some((name) => hookBound.has(name));
}

function writes(
  handler: string,
  bodies: Map<string, string>,
  hookBound: ReadonlySet<string> = new Set(),
): boolean {
  if (writesDirectly(handler, hookBound)) return true;
  const called = handler.match(/\b[A-Za-z_]\w*\b/g) ?? [];
  return called.some((name) => {
    const body = bodies.get(name);
    return body != null && writesDirectly(body, hookBound);
  });
}

function gated(node: ts.Node, source: ts.SourceFile): boolean {
  let current: ts.Node = node.parent;
  while (!ts.isSourceFile(current)) {
    if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      PERMISSION_CONDITION.test(current.left.getText(source))
    ) {
      return true;
    }
    if (
      ts.isConditionalExpression(current) &&
      PERMISSION_CONDITION.test(current.condition.getText(source))
    ) {
      return true;
    }
    if (ts.isFunctionDeclaration(current) || ts.isArrowFunction(current)) {
      // A component that returns early without the permission gates its whole render.
      const body = current.body;
      if (body != null && ts.isBlock(body)) {
        const early = body.statements.some(
          (s) =>
            ts.isIfStatement(s) &&
            PERMISSION_CONDITION.test(s.expression.getText(source)) &&
            /return\b/.test(s.thenStatement.getText(source)),
        );
        if (early) return true;
      }
    }
    current = current.parent;
  }
  return false;
}

/** A handler given only with the permission (`onCheckedChange={canWrite ? save : undefined}`, a read-only switch). */
function handlerGated(attr: ts.JsxAttribute, source: ts.SourceFile): boolean {
  const init = attr.initializer;
  if (init == null || !ts.isJsxExpression(init) || init.expression == null) return false;
  const expr = init.expression;
  return (
    ts.isConditionalExpression(expr) && PERMISSION_CONDITION.test(expr.condition.getText(source))
  );
}

/** Plain controls in a file whose handler writes and that render without a permission condition. */
export function ungatedWriteControls(
  file: string,
  text: string,
  hooks: ReadonlySet<string> = new Set(),
): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const bodies = handlerBodies(source);
  const hookBound = writeHookBindings(source, hooks);
  const findings: Finding[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      CONTROL_TAGS.has(tagName(node))
    ) {
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !HANDLER_ATTRS.has(attr.name.getText(source))) continue;
        const handler = attr.initializer?.getText(source) ?? '';
        if (
          !writes(handler, bodies, hookBound) ||
          gated(node, source) ||
          handlerGated(attr, source)
        ) {
          continue;
        }
        const start = handler
          .replace(/^\{|\}$/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
        findings.push({
          key: `${file}|${start}`,
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

describe('write control guard', () => {
  const files = Object.entries(SOURCES).map(([path, text]) => [relative(path), text] as const);
  const hooks = writeHookNames(
    Object.entries(HOOK_SOURCES).map(([path, text]) => [relative(path), text] as const),
  );

  it('gives every shared write button a required access prop and its check', () => {
    const bad = WRITE_BUTTONS.filter((file) => {
      const text = files.find(([f]) => f === file)?.[1];
      return (
        text == null ||
        !/\baccess: WriteAccess\b/.test(text) ||
        /\baccess\?: /.test(text) ||
        // The check must decide the render: nothing at all without the access.
        !/if \(!(allowed|useWriteAllowed\(access\))\) return null;/.test(text) ||
        (!/if \(!useWriteAllowed\(access\)\)/.test(text) &&
          !/const allowed = useWriteAllowed\(access\);/.test(text))
      );
    });
    expect(bad).toEqual([]);
  });

  it('never passes a literal true as access', () => {
    const bad = files.filter(([, text]) => /\baccess=\{true\}/.test(text)).map(([file]) => file);
    expect(bad).toEqual([]);
  });

  it('derives every computed access from a permission check', () => {
    // `access={expr}`: a permission list, or a value a shared permission hook,
    // a component prop named for access, or an editable flag built on one gave.
    const ok = (expr: string): boolean =>
      /^\[\s*'[\w.]+:(read|write|search)'(\s*,\s*('[\w.]+:(read|write|search)'|[A-Z_]+))*\s*\]$/.test(
        expr,
      ) ||
      PERMISSION_CONDITION.test(expr) ||
      /\b\w*[Aa]ccess\b|\beditable\b/.test(expr);
    const bad = files
      .filter(([file]) => !file.includes('__tests__'))
      .flatMap(([file, text]) =>
        [...text.matchAll(/\baccess=\{([^}]*)\}/g)]
          .map((m) => (m[1] ?? '').trim())
          .filter((expr) => !ok(expr))
          .map((expr) => `${file}: ${expr}`),
      );
    expect(bad).toEqual([]);
  });

  it('finds an ungated write control and accepts a gated one', () => {
    const open = `function A() { const m = useMutation({}); return <Button onClick={() => { m.mutate(); }}>x</Button>; }`;
    expect(ungatedWriteControls('a.tsx', open)).toHaveLength(1);
    const guarded = `function A() { const m = useMutation({}); return <>{canWrite && <Button onClick={() => { m.mutate(); }}>x</Button>}</>; }`;
    expect(ungatedWriteControls('a.tsx', guarded)).toEqual([]);
    const named = `function A() { function go() { api.delete('/x'); } return <IconActionButton onClick={go} />; }`;
    expect(ungatedWriteControls('a.tsx', named)).toHaveLength(1);
    const early = `function A() { if (!canEdit) return null; return <Button onClick={() => m.mutate()} />; }`;
    expect(ungatedWriteControls('a.tsx', early)).toEqual([]);
    const readOnly = `function A() { function save() { m.mutate(); } return <Toggle disabled={!canWrite} onCheckedChange={canWrite ? save : undefined} />; }`;
    expect(ungatedWriteControls('a.tsx', readOnly)).toEqual([]);
    const otherCondition = `function A() { return <>{isOpen && <Button onClick={() => m.mutate()} />}</>; }`;
    expect(ungatedWriteControls('a.tsx', otherCondition)).toHaveLength(1);
  });

  it('follows a write through a hook', () => {
    const hookFile = `export function useSend(id: string) { const m = useMutation({ mutationFn: () => api.post('/x', {}) }); function run() { m.mutate(); } return { run }; }`;
    const found = writeHookNames([['hooks/use-send.ts', hookFile]]);
    expect([...found]).toEqual(['useSend']);
    const viaObject = `function A() { const sim = useSend('s'); return <Button onClick={() => void sim.run()} />; }`;
    expect(ungatedWriteControls('a.tsx', viaObject, found)).toHaveLength(1);
    const viaName = `function A() { const { run } = useSend('s'); return <Button onClick={() => void run()} />; }`;
    expect(ungatedWriteControls('a.tsx', viaName, found)).toHaveLength(1);
    const gatedUse = `function A() { const { run } = useSend('s'); return <>{canWrite && <Button onClick={() => void run()} />}</>; }`;
    expect(ungatedWriteControls('a.tsx', gatedUse, found)).toEqual([]);
    expect(ungatedWriteControls('a.tsx', viaName)).toEqual([]);
  });

  it('finds the simulator action hook among the write hooks', () => {
    expect(hooks.has('useSimulateAction')).toBe(true);
  });

  // The whole-app scan runs once and both checks read it.
  let scanned: ReturnType<typeof ungatedWriteControls> | undefined;
  const allUngated = (): ReturnType<typeof ungatedWriteControls> => {
    scanned ??= files.flatMap(([file, text]) => ungatedWriteControls(file, text, hooks));
    return scanned;
  };

  it('draws every plain write control behind a permission condition', () => {
    const found = allUngated();
    const bad = found
      .filter((f) => ALLOWED[f.key] == null)
      .map((f) => `${f.key} (line ${String(f.line)})`);
    expect(bad).toEqual([]);
  }, 60_000);

  it('keeps no ALLOWED entry that no longer occurs', () => {
    const keys = new Set(allUngated().map((f) => f.key));
    expect(Object.keys(ALLOWED).filter((k) => !keys.has(k))).toEqual([]);
  }, 60_000);
});

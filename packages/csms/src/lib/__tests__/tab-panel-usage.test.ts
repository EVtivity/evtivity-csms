// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import ts from 'typescript';

/**
 * Every detail page tab shows its content in the shared `TabPanel` (owner
 * decision 2026-10-27): each direct child of a `TabsContent` is a `TabPanel`,
 * or a component whose file renders one (directly, or through one more
 * component that does). Spacing between the panels comes from `TabsContent`.
 * Tabs shown as child routes of a layout (the Roaming page: `TabsList` plus
 * `Outlet`, no `TabsContent`) follow the same rule: each child of the route
 * page's root is a panel, a `Pagination` or a portal dialog. A tab may hold
 * sub-tabs: a nested `Tabs` with only a `TabsList` and `TabsContent`s, each of
 * which is checked by the same rule.
 */

// Every CSMS source file except tests; keys are paths relative to this file.
const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const PANEL = 'TabPanel';

/** Children that render outside the page flow (portal dialogs), allowed next to the panels. */
const OUT_OF_FLOW = new Set(['ConfirmDialog', 'Dialog']);

/**
 * Files whose tabs are not detail page tabs: settings, logs, reports, the
 * notification pages, the profile and certificates keep their own layout.
 */
const NOT_DETAIL_TABS: Record<string, string> = {
  'pages/Settings.tsx': 'settings page tabs',
  'pages/Profile.tsx': 'profile page tabs',
  'pages/Reports.tsx': 'reports page tabs',
  'pages/NotificationRules.tsx': 'notification settings page tabs',
  'pages/NotificationHistory.tsx': 'notification log page tabs',
  'pages/AccessLogs.tsx': 'logs page tabs',
  'pages/Certificates.tsx': 'certificates page tabs',
  'components/settings/IntegrationsSettings.tsx': 'settings sub-tabs',
  'components/settings/PaymentSettings.tsx': 'settings sub-tabs',
  'components/settings/NotificationSettings.tsx': 'settings sub-tabs',
  'components/settings/OcppDataPlanSettings.tsx': 'settings sub-tabs',
  'components/settings/ApiKeysSettings.tsx': 'settings sub-tabs',
  'components/settings/AiSettings.tsx': 'settings sub-tabs',
  'components/settings/StorageSettings.tsx': 'settings sub-tabs',
  'components/reports/NeviComplianceTab.tsx': 'reports page sub-tabs',
  'components/certificates/StationCertificatesTab.tsx': 'certificates page tab',
  'components/certificates/CsrRequestsTab.tsx': 'certificates page tab',
  'components/certificates/CaCertificatesTab.tsx': 'certificates page tab',
  'components/invoice-template/TemplateEditor.tsx':
    'Edit and Preview panes of the template editor below lg',
  'components/depot-systems/DepotSystemDetail.tsx':
    'settings sub view (a depot system in Settings > Integrations)',
  'components/ui/tabs.tsx': 'the tabs primitive itself',
};

function srcPath(key: string): string {
  return key.replace(/^\.\.\/\.\.\//, '');
}

const FILES = new Map<string, string>(
  Object.entries(SOURCES).map(([key, text]) => [srcPath(key), text]),
);

const parsed = new Map<string, ts.SourceFile>();
function parse(file: string): ts.SourceFile | undefined {
  const cached = parsed.get(file);
  if (cached != null) return cached;
  const text = FILES.get(file);
  if (text == null) return undefined;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  parsed.set(file, source);
  return source;
}

function joinPath(fromFile: string, spec: string): string {
  const parts = fromFile.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

/** The source file a module specifier points at, or undefined outside the CSMS sources. */
function resolveModule(fromFile: string, spec: string): string | undefined {
  let base: string;
  if (spec.startsWith('@/')) base = spec.slice(2);
  else if (spec.startsWith('.')) base = joinPath(fromFile, spec);
  else return undefined;
  base = base.replace(/\.js$/, '');
  for (const candidate of [`${base}.tsx`, `${base}/index.tsx`]) {
    if (FILES.has(candidate)) return candidate;
  }
  return undefined;
}

/** Where a component used in `file` is defined: its file, and the node when it is local. */
function definitionOf(file: string, name: string): { file: string; node?: ts.Node } | undefined {
  const source = parse(file);
  if (source == null) return undefined;
  let found: { file: string; node?: ts.Node } | undefined;
  const walk = (node: ts.Node): void => {
    if (found != null) return;
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings != null && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (el.name.text === name) {
            const target = resolveModule(file, node.moduleSpecifier.text);
            if (target != null) found = { file: target };
          }
        }
      }
    } else if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      found = { file, node };
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      const lazy = /import\(\s*['"]([^'"]+)['"]\s*\)/.exec(node.initializer?.getText(source) ?? '');
      const target = lazy?.[1] != null ? resolveModule(file, lazy[1]) : undefined;
      found = target != null ? { file: target } : { file, node };
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return found;
}

type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement;

function tagOf(node: JsxNode): string {
  return (ts.isJsxElement(node) ? node.openingElement : node).tagName.getText();
}

/** Every JSX tag name used inside `node`. */
function tagsIn(node: ts.Node): Set<string> {
  const tags = new Set<string>();
  const walk = (n: ts.Node): void => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) tags.add(tagOf(n));
    ts.forEachChild(n, walk);
  };
  walk(node);
  return tags;
}

/** Whether a component renders a `TabPanel`, directly or through `depth` more components. */
function rendersPanel(file: string, name: string, depth: number): boolean {
  if (name === PANEL) return true;
  const def = definitionOf(file, name);
  if (def == null) return false;
  const scope = def.node ?? parse(def.file);
  if (scope == null) return false;
  const tags = tagsIn(scope);
  if (tags.has(PANEL)) return true;
  if (depth === 0) return false;
  for (const tag of tags) {
    if (!/^[A-Z]/.test(tag) || tag === name) continue;
    if (rendersPanel(def.file, tag, depth - 1)) return true;
  }
  return false;
}

/** The elements a JSX child can render: through fragments, conditions and `.map` callbacks. */
function renderedElements(child: ts.Node, problems: string[]): JsxNode[] {
  const out: JsxNode[] = [];
  const visitExpr = (e: ts.Expression): void => {
    if (ts.isParenthesizedExpression(e)) visitExpr(e.expression);
    else if (ts.isBinaryExpression(e)) visitExpr(e.right);
    else if (ts.isConditionalExpression(e)) {
      visitExpr(e.whenTrue);
      visitExpr(e.whenFalse);
    } else if (e.kind === ts.SyntaxKind.NullKeyword) return;
    else if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const callback = e.arguments[0];
      if (callback != null && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
        if (ts.isBlock(callback.body)) {
          const walkReturns = (n: ts.Node): void => {
            if (ts.isReturnStatement(n) && n.expression != null) visitExpr(n.expression);
            else if (!ts.isFunctionLike(n)) ts.forEachChild(n, walkReturns);
          };
          walkReturns(callback.body);
        } else visitExpr(callback.body);
      } else problems.push(e.getText());
    } else if (ts.isJsxFragment(e)) visitChildren(e.children);
    else if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e)) out.push(e);
    else problems.push(e.getText());
  };
  const visitChildren = (children: ts.NodeArray<ts.JsxChild>): void => {
    for (const c of children) visitNode(c);
  };
  const visitNode = (c: ts.Node): void => {
    if (ts.isJsxText(c)) {
      if (c.text.trim() !== '') problems.push(c.text.trim());
    } else if (ts.isJsxExpression(c)) {
      if (c.expression != null) visitExpr(c.expression);
    } else if (ts.isJsxFragment(c)) visitChildren(c.children);
    else if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) out.push(c);
  };
  visitNode(child);
  return out;
}

/** The parts a nested sub-tab set (`Tabs` inside a `TabsContent`) may hold. */
const SUB_TAB_PARTS = new Set(['TabsList', 'TabsContent']);

/**
 * Whether `el` is a sub-tab set (the fleet Billing tab, as Settings > Security
 * does): a `Tabs` element whose children render only a `TabsList` and
 * `TabsContent`s, with at least one `TabsContent`. Its `TabsContent`s are
 * checked as panels by the walk of `panelProblems`.
 */
function isSubTabSet(el: JsxNode): boolean {
  if (!ts.isJsxElement(el) || tagOf(el) !== 'Tabs') return false;
  const raw: string[] = [];
  const parts = el.children.flatMap((c) => renderedElements(c, raw).map(tagOf));
  return (
    raw.length === 0 &&
    parts.includes('TabsContent') &&
    parts.every((tag) => SUB_TAB_PARTS.has(tag))
  );
}

/** `file:line <tag>` for every direct child of a TabsContent that is not a panel. */
function panelProblems(file: string): string[] {
  const source = parse(file);
  if (source == null) return [];
  const problems: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && tagOf(node) === 'TabsContent') {
      for (const child of node.children) {
        const raw: string[] = [];
        for (const el of renderedElements(child, raw)) {
          const tag = tagOf(el);
          if (!OUT_OF_FLOW.has(tag) && !isSubTabSet(el) && !rendersPanel(file, tag, 2)) {
            const line = source.getLineAndCharacterOfPosition(el.getStart()).line + 1;
            problems.push(`${file}:${String(line)} <${tag}>`);
          }
        }
        for (const text of raw) {
          const line = source.getLineAndCharacterOfPosition(child.getStart()).line + 1;
          problems.push(`${file}:${String(line)} ${text.slice(0, 40)}`);
        }
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return problems;
}

/**
 * Routed tabs: a layout route whose element renders a `TabsList` and an
 * `Outlet` (the Roaming page) shows each tab as a child route. Returns
 * `[route file, page component]` for every child route of such a layout in
 * `App.tsx`, unwrapping the route guards (`AllSiteRoute`, `AdminRoute`).
 */
function routedTabPages(): [string, string][] {
  const app = 'App.tsx';
  const source = parse(app);
  if (source == null) return [];
  const pages: [string, string][] = [];
  const elementTags = (route: ts.JsxElement): string[] => {
    const attr = route.openingElement.attributes.properties.find(
      (a): a is ts.JsxAttribute =>
        ts.isJsxAttribute(a) && a.name.getText() === 'element' && a.initializer != null,
    );
    if (attr?.initializer == null) return [];
    return [...tagsIn(attr.initializer)].filter((tag) => !tag.endsWith('Route'));
  };
  const walk = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && tagOf(node) === 'Route') {
      const layout = elementTags(node)[0];
      const def = layout != null ? definitionOf(app, layout) : undefined;
      const text = def != null ? (FILES.get(def.file) ?? '') : '';
      if (text.includes('<TabsList') && text.includes('<Outlet')) {
        for (const child of node.children) {
          if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
            if (tagOf(child) !== 'Route') continue;
            const opening = ts.isJsxElement(child) ? child.openingElement : child;
            const attr = opening.attributes.properties.find(
              (a): a is ts.JsxAttribute =>
                ts.isJsxAttribute(a) && a.name.getText() === 'element' && a.initializer != null,
            );
            if (attr?.initializer == null) continue;
            for (const tag of tagsIn(attr.initializer)) {
              if (!tag.endsWith('Route')) pages.push([app, tag]);
            }
          }
        }
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return pages;
}

/** Siblings a routed tab page may show next to its panels. */
const ROUTED_TAB_EXTRAS = new Set([...OUT_OF_FLOW, 'Pagination']);

/** Problems of a routed tab page: its root, or each child of its root element, must be a panel. */
function routedTabProblems(file: string, name: string): string[] {
  const def = definitionOf(file, name);
  if (def == null) return [`${file} <${name}>: definition not found`];
  const scope = def.node ?? parse(def.file);
  if (scope == null) return [`${def.file} <${name}>: not parsed`];
  const source = scope.getSourceFile();
  // The page component: the local function, or the exported function of its file.
  let fn: ts.FunctionLikeDeclaration | undefined;
  const findFn = (n: ts.Node): void => {
    if (fn != null) return;
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) fn = n;
    else ts.forEachChild(n, findFn);
  };
  findFn(scope);
  if (fn?.body == null) return [`${def.file} <${name}>: component function not found`];
  const roots: JsxNode[] = [];
  const raw: string[] = [];
  const walkReturns = (n: ts.Node): void => {
    if (ts.isReturnStatement(n) && n.expression != null) {
      let e: ts.Expression = n.expression;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      roots.push(...renderedElements(e, raw));
    } else if (!ts.isFunctionLike(n)) ts.forEachChild(n, walkReturns);
  };
  walkReturns(fn.body);
  const problems = raw.map((text) => `${def.file} <${name}>: ${text.slice(0, 40)}`);
  for (const root of roots) {
    const tag = tagOf(root);
    if (/^[A-Z]/.test(tag)) {
      if (!rendersPanel(def.file, tag, 2)) problems.push(`${def.file} <${tag}>`);
      continue;
    }
    if (!ts.isJsxElement(root)) continue;
    for (const child of root.children) {
      const childRaw: string[] = [];
      for (const el of renderedElements(child, childRaw)) {
        const childTag = tagOf(el);
        if (!ROUTED_TAB_EXTRAS.has(childTag) && !rendersPanel(def.file, childTag, 2)) {
          const line = source.getLineAndCharacterOfPosition(el.getStart()).line + 1;
          problems.push(`${def.file}:${String(line)} <${childTag}>`);
        }
      }
      for (const text of childRaw) problems.push(`${def.file} <${name}>: ${text.slice(0, 40)}`);
    }
  }
  return problems;
}

describe('detail page tabs', () => {
  it('scan the CSMS sources', () => {
    expect(FILES.size).toBeGreaterThan(100);
    expect(FILES.has('components/ui/tab-panel.tsx')).toBe(true);
  });

  // Parses every CSMS source file, so its time grows with the sources: it took
  // 5.6 s under coverage in CI, past the 5 s default.
  it('show every tab in the shared TabPanel', { timeout: 30_000 }, () => {
    const problems: string[] = [];
    for (const file of FILES.keys()) {
      if (NOT_DETAIL_TABS[file] != null) continue;
      problems.push(...panelProblems(file));
    }
    expect(problems).toEqual([]);
  });

  // Sub-tabs inside a detail page tab: the nested Tabs passes when it holds only
  // a TabsList and TabsContents, and each nested TabsContent is checked itself.
  it('allow sub-tabs whose contents are panels', () => {
    const file = 'pages/__SubTabFixture.tsx';
    const check = (body: string): string[] => {
      FILES.set(
        file,
        `import { TabPanel } from '@/components/ui/tab-panel';\n` +
          `export function P() { return (<Tabs><TabsContent value="a">${body}</TabsContent></Tabs>); }\n`,
      );
      parsed.delete(file);
      try {
        return panelProblems(file);
      } finally {
        FILES.delete(file);
        parsed.delete(file);
      }
    };
    const sub = (inner: string): string =>
      `<Tabs value="x"><TabsList><TabsTrigger value="x">X</TabsTrigger></TabsList>` +
      `{ok && (<TabsContent value="x">${inner}</TabsContent>)}</Tabs>`;
    expect(check(sub('<TabPanel>a</TabPanel>'))).toEqual([]);
    expect(check(sub('<div>a</div>'))).toEqual([`${file}:2 <div>`]);
    expect(check('<Tabs value="x"><TabsList /></Tabs>')).toEqual([`${file}:2 <Tabs>`]);
    expect(
      check(`<Tabs value="x"><div /><TabsContent value="x"><TabPanel /></TabsContent></Tabs>`),
    ).toEqual([`${file}:2 <Tabs>`]);
  });

  it('list only files that exist and still have tabs', () => {
    for (const file of Object.keys(NOT_DETAIL_TABS)) {
      expect(FILES.get(file) ?? '', file).toContain('TabsContent');
    }
  });

  // Tabs shown as child routes of a layout (Roaming) have no TabsContent: each
  // child route page shows its content in panels the same way.
  it('show every routed tab in the shared TabPanel', { timeout: 30_000 }, () => {
    const pages = routedTabPages();
    expect(pages.map(([, name]) => name)).toEqual(
      expect.arrayContaining(['RoamingPartners', 'RoamingLocations', 'RoamingHistory']),
    );
    const problems = pages.flatMap(([file, name]) => routedTabProblems(file, name));
    expect(problems).toEqual([]);
  });

  it('set no spacing on a detail page TabsContent', () => {
    const offenders: string[] = [];
    for (const [file, text] of FILES) {
      if (NOT_DETAIL_TABS[file] != null) continue;
      for (const match of text.matchAll(/<TabsContent\b[^>]*className=/g)) {
        offenders.push(`${file}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

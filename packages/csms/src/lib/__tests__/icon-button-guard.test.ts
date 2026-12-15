// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import ts from 'typescript';

/**
 * An icon-only action is the shared ghost icon button of its app
 * (`components/ui/icon-action-button.tsx` and the named `*-icon-button.tsx`
 * wrappers; owner decision 2026-12-12: one ghost icon button per app, its
 * tooltip on hover and keyboard focus). This guard scans both apps and fails on:
 *
 * - a `Button` or `<button>` whose only content is a Lucide icon a shared icon
 *   button owns (`OWNED`), outside `components/ui` and the wrappers;
 * - a `*-icon-button.tsx` wrapper not built on `IconActionButton`;
 * - a hand-built hover label (`group-hover:block`) outside `components/ui`.
 *
 * Places listed in `ALLOWED` keep their own button, each with a reason.
 */

const CSMS_SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const PORTAL_SOURCES = import.meta.glob<string>(
  ['../../../../portal/src/**/*.tsx', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

/** Lucide icons a shared icon button draws, with the component to use. */
const OWNED: Record<string, string> = {
  Archive: 'RetireIconButton',
  ArchiveRestore: 'RestoreIconButton',
  ArrowDown: 'MoveDownIconButton',
  ArrowUp: 'MoveUpIconButton',
  CircleStop: 'StopIconButton',
  ExternalLink: 'LinkIconButton',
  Eye: 'ViewIconButton',
  History: 'HistoryIconButton',
  Minus: 'MinusIconButton',
  Pencil: 'EditIconButton',
  Plug: 'PlugInIconButton',
  Plus: 'AddIconButton',
  RefreshCw: 'RefreshIconButton',
  SquarePen: 'EditIconButton',
  Trash2: 'RemoveIconButton',
  Unplug: 'UnplugIconButton',
  X: 'CloseIconButton',
};

/**
 * Icon-only buttons that stay as they are, as `<app>/<file> <icon>`, with the
 * reason. Keep this list short: a new entry needs a reason a reviewer accepts.
 */
const ALLOWED: Record<string, string> = {
  'csms/components/ai/AttachmentPicker.tsx X': 'the remove X on an attachment thumbnail chip',
  'csms/components/support/CaseInfoSidebar.tsx Trash2':
    'the delete control inside an attachment chip of the case sidebar',
  'csms/components/search-input.tsx X': 'the clear X inside the shared search field',
  'portal/components/ImageCarousel.tsx X':
    'the close control on the dark full-screen image viewer (its look is an open owner decision)',
};

const BUTTON_TAGS = new Set(['Button', 'button']);

function lucideImports(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of sf.statements) {
    if (
      !ts.isImportDeclaration(st) ||
      !ts.isStringLiteral(st.moduleSpecifier) ||
      st.moduleSpecifier.text !== 'lucide-react'
    ) {
      continue;
    }
    const bindings = st.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      out.set(el.name.text, (el.propertyName ?? el.name).text);
    }
  }
  return out;
}

/** True for a `span` that only holds screen reader text (`sr-only`). */
function isSrOnly(node: ts.JsxChild): boolean {
  return (
    ts.isJsxElement(node) &&
    node.openingElement.tagName.getText() === 'span' &&
    node.openingElement.attributes.getText().includes('sr-only')
  );
}

/**
 * Buttons whose only content is an owned icon, as `<file>:<line> <icon>`.
 */
export function iconOnlyButtons(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const icons = lucideImports(sf);
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && BUTTON_TAGS.has(node.openingElement.tagName.getText())) {
      const kids = node.children.filter(
        (c) => !(ts.isJsxText(c) && c.text.trim() === '') && !isSrOnly(c),
      );
      const only = kids.length === 1 ? kids[0] : undefined;
      if (only !== undefined && ts.isJsxSelfClosingElement(only)) {
        const icon = icons.get(only.tagName.getText());
        if (icon !== undefined && OWNED[icon] !== undefined) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          problems.push(`${file}:${String(line)} ${icon} (use ${OWNED[icon]})`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
}

function relative(path: string): string {
  const portal = path.indexOf('/portal/src/');
  if (portal !== -1) return `portal/${path.slice(portal + '/portal/src/'.length)}`;
  return `csms/${path.replace(/^(\.\.\/)+/, '')}`;
}

function isShared(file: string): boolean {
  return /^(csms|portal)\/components\/ui\//.test(file);
}

function isWrapper(file: string): boolean {
  return /^(csms|portal)\/components\/[a-z-]+-icon-button\.tsx$/.test(file);
}

const ALL = { ...CSMS_SOURCES, ...PORTAL_SOURCES };

// Whole-app scans parse every file, which takes several seconds under the coverage run.
const FULL_SCAN_TIMEOUT_MS = 30_000;

// Each file is parsed once; both checks read the result.
const parsed = new Map<string, string[]>();
function problemsOf(file: string, source: string): string[] {
  let problems = parsed.get(file);
  if (problems == null) {
    problems = iconOnlyButtons(file, source);
    parsed.set(file, problems);
  }
  return problems;
}

function iconOffenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(ALL)) {
    const file = relative(path);
    if (isShared(file) || isWrapper(file)) continue;
    for (const problem of problemsOf(file, source)) {
      const icon = problem.split(' ')[1] ?? '';
      if (ALLOWED[`${file} ${icon}`] == null) found.push(problem);
    }
  }
  return found.sort();
}

describe('icon button guard', () => {
  it('scans both apps', () => {
    const files = Object.keys(ALL).map(relative);
    expect(files).toContain('csms/components/remove-icon-button.tsx');
    expect(files.some((f) => f.startsWith('portal/'))).toBe(true);
  });

  it(
    'draws every icon-only action with the shared icon button',
    { timeout: FULL_SCAN_TIMEOUT_MS },
    () => {
      expect(iconOffenders()).toEqual([]);
    },
  );

  it('builds every named icon button on IconActionButton', () => {
    const wrappers = Object.entries(ALL).filter(([path]) => isWrapper(relative(path)));
    expect(wrappers.length).toBeGreaterThan(10);
    for (const [path, source] of wrappers) {
      expect(source, relative(path)).toContain('<IconActionButton');
    }
  });

  it('has no hand-built hover label outside components/ui', () => {
    const found = Object.entries(ALL)
      .filter(([path, source]) => !isShared(relative(path)) && source.includes('group-hover:block'))
      .map(([path]) => relative(path));
    expect(found).toEqual([]);
  });

  it('detects an icon-only button and skips a labeled one', () => {
    const icon = "import { Trash2, X } from 'lucide-react';\n";
    expect(
      iconOnlyButtons(
        'a.tsx',
        `${icon}const a = <Button size="icon"><Trash2 className="h-4 w-4" /></Button>;`,
      ),
    ).toEqual(['a.tsx:2 Trash2 (use RemoveIconButton)']);
    expect(
      iconOnlyButtons(
        'b.tsx',
        `${icon}const b = <button><X /><span className="sr-only">{t('common.close')}</span></button>;`,
      ),
    ).toEqual(['b.tsx:2 X (use CloseIconButton)']);
    expect(
      iconOnlyButtons('c.tsx', `${icon}const c = <Button><Trash2 />{label}</Button>;`),
    ).toEqual([]);
  });

  it('keeps each allowed entry in use', { timeout: FULL_SCAN_TIMEOUT_MS }, () => {
    for (const key of Object.keys(ALLOWED)) {
      const [file, icon] = key.split(' ');
      const entry = Object.entries(ALL).find(([path]) => relative(path) === file);
      expect(entry, `${file ?? ''} no longer exists`).toBeDefined();
      const problems = problemsOf(file ?? '', entry?.[1] ?? '');
      expect(
        problems.some((p) => p.includes(` ${icon ?? ''} `)),
        `${key} is no longer used`,
      ).toBe(true);
    }
  });
});

// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

/**
 * Every search field of the CSMS is the shared `SearchInput`
 * (`components/search-input.tsx`: search as you type, debounced, a labeled
 * clear button, the result count for screen readers). This guard parses every
 * CSMS source file and fails on:
 *
 * - a hand-built search field: an `Input` or `ClearableInput` whose
 *   placeholder or aria-label is a search text, or a Lucide `Search` icon,
 *   outside `components/ui` and `search-input.tsx`;
 * - a paged list (`usePaginatedQuery`) whose `SearchInput` does not keep its
 *   term in the URL (`useUrlSearch`) or does not pass `resultCount`.
 *
 * Places listed in `ALLOWED` keep their own field, each with a reason.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** `<file> <rule>` entries that stay as they are, with the reason. */
const ALLOWED: Record<string, string> = {};

const SEARCH_TEXT = /search|filterIdToken/i;

function isSharedFile(file: string): boolean {
  return file.includes('/components/ui/') || file.endsWith('/components/search-input.tsx');
}

function tagName(node: ts.JsxOpeningLikeElement): string {
  return node.tagName.getText();
}

function attribute(node: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  for (const prop of node.attributes.properties) {
    if (ts.isJsxAttribute(prop) && prop.name.getText() === name) return prop;
  }
  return undefined;
}

/** Findings of one source file, as `<file> <rule>` strings. */
function listSearchFindings(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Set<string>();
  const searchInputs: ts.JsxOpeningLikeElement[] = [];

  function visit(node: ts.Node): void {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = tagName(node);
      if (name === 'SearchInput') searchInputs.push(node);
      if (!isSharedFile(file)) {
        if (name === 'Search') found.add(`${file} hand-built search icon`);
        if (name === 'Input' || name === 'ClearableInput') {
          const texts = ['placeholder', 'aria-label']
            .map((a) => attribute(node, a)?.initializer?.getText() ?? '')
            .join(' ');
          if (SEARCH_TEXT.test(texts)) found.add(`${file} hand-built search field`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  if (!isSharedFile(file) && searchInputs.length > 0 && /\busePaginatedQuery\b/.test(source)) {
    if (!/\buseUrlSearch\(/.test(source)) found.add(`${file} list search not in the URL`);
    if (searchInputs.some((node) => attribute(node, 'resultCount') == null)) {
      found.add(`${file} list search without resultCount`);
    }
  }
  return [...found];
}

// Whole-app scans parse every file, which takes several seconds under the coverage run.
const FULL_SCAN_TIMEOUT_MS = 30_000;

// The whole-app scan runs once and both checks read it.
let scanned: string[] | undefined;
function allFindings(): string[] {
  scanned ??= Object.entries(SOURCES).flatMap(([file, source]) => listSearchFindings(file, source));
  return scanned;
}

describe('list search guard', () => {
  it('finds the source files to scan', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(100);
  });

  it('detects a hand-built search field and icon', () => {
    const src = `
      export function A() {
        return (<div>
          <Search className="h-4 w-4" />
          <Input value={q} placeholder={t('stations.searchTokens')} onChange={() => {}} />
          <ClearableInput aria-label={t('x.search')} value={q} onChange={setQ} />
          <Input placeholder={t('x.name')} value={n} onChange={() => {}} />
        </div>);
      }`;
    expect(listSearchFindings('a.tsx', src).sort()).toEqual([
      'a.tsx hand-built search field',
      'a.tsx hand-built search icon',
    ]);
  });

  it('detects a paged list search kept outside the URL or without a result count', () => {
    const src = `
      export function A() {
        const { search, setSearch } = usePaginatedQuery('x', '/v1/x');
        return <SearchInput value={search} onDebouncedChange={setSearch} />;
      }`;
    expect(listSearchFindings('a.tsx', src).sort()).toEqual([
      'a.tsx list search not in the URL',
      'a.tsx list search without resultCount',
    ]);
    const ok = `
      export function A() {
        const listSearch = useUrlSearch();
        const { total, search, setSearch } = usePaginatedQuery('x', '/v1/x', undefined, { search: listSearch });
        return <SearchInput value={search} onDebouncedChange={setSearch} resultCount={total} />;
      }`;
    expect(listSearchFindings('a.tsx', ok)).toEqual([]);
  });

  it(
    'uses the shared search field on every list and search',
    { timeout: FULL_SCAN_TIMEOUT_MS },
    () => {
      const found = allFindings().filter((entry) => !Object.hasOwn(ALLOWED, entry));
      expect(found).toEqual([]);
    },
  );

  it('lists only allowed entries that still occur', { timeout: FULL_SCAN_TIMEOUT_MS }, () => {
    const all = new Set(allFindings());
    expect(Object.keys(ALLOWED).filter((entry) => !all.has(entry))).toEqual([]);
  });
});

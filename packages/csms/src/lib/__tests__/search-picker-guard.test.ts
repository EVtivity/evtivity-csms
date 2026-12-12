// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Every search picker of one record reads through `EntityCombobox`
 * (`components/entity-combobox.tsx`), which keys each search in TanStack Query,
 * so a slow earlier reply never overwrites the results of a newer search, shows
 * the first results on focus and handles a failed search (owner decision
 * 2026-12-12). This guard fails on a file outside it that imports the base
 * `SearchCombobox`, and on a `*-combobox.tsx` or `*Combobox.tsx` that fetches by
 * hand (`api.get`, or a `setTimeout` debounce), unless the file is in `ALLOWED`
 * with a reason. A pick list (owner decision 16) is the combobox with an Add
 * button (`EntityPickForm`): the guard also fails on a `.map()` of raw button
 * rows in a file that renders a `SearchInput`, unless it is in `PICK_ROWS_ALLOWED`.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const SHARED = new Set(['components/entity-combobox.tsx', 'components/ui/search-combobox.tsx']);

/** Files that use `SearchCombobox` directly, with the reason. Keep this list short. */
const ALLOWED: Record<string, string> = {
  'pages/SupportCaseCreate.tsx':
    'links several sessions to a case (a multi pick of session labels), searched through useQuery',
  'pages/SupportCaseDetail.tsx':
    'links several sessions to a case (a multi pick of session labels), searched through useQuery',
  'components/load-management/AssignStationDialog.tsx':
    'picks a station from the site stations the dialog already holds (no server search)',
};

/** Files that map button rows under a `SearchInput`, with the reason. */
const PICK_ROWS_ALLOWED: Record<string, string> = {
  'components/load-management/PanelTree.tsx':
    'the Stations Not on a Circuit view selects the station shown in the detail pane',
};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** True when the source imports the base search picker. */
export function importsSearchCombobox(source: string): boolean {
  return /from '@\/components\/ui\/search-combobox'/.test(code(source));
}

/** True when the source fetches by hand instead of through a query. */
export function fetchesByHand(source: string): boolean {
  const body = code(source);
  return /\bapi\.get\b/.test(body) || /\bsetTimeout\(/.test(body);
}

/** True when the source maps raw button rows under a search field (a hand pick list). */
export function mapsPickRows(source: string): boolean {
  const body = code(source);
  return (
    /<SearchInput\b/.test(body) &&
    /\.map\(\s*\(?[\w\s,{}]*\)?\s*=>\s*(\{[^}]*?return\s*)?\(?\s*<(button|Button)\b/.test(body)
  );
}

function isPickerFile(file: string): boolean {
  return /(-combobox|Combobox)\.tsx$/.test(file) && !file.startsWith('components/ui/');
}

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    const file = relative(path);
    if (SHARED.has(file) || ALLOWED[file] != null) continue;
    if (importsSearchCombobox(source) || (isPickerFile(file) && fetchesByHand(source))) {
      found.push(file);
    }
    if (PICK_ROWS_ALLOWED[file] == null && mapsPickRows(source)) found.push(`${file}:pick-rows`);
  }
  return found.sort();
}

describe('search picker guard', () => {
  it('scans the CSMS sources', () => {
    const files = Object.keys(SOURCES).map(relative);
    expect(files).toContain('components/entity-combobox.tsx');
    expect(files).toContain('components/driver-combobox.tsx');
  });

  it('reads every search picker through EntityCombobox', () => {
    expect(offenders()).toEqual([]);
  });

  it('detects a hand fetch and a direct SearchCombobox import', () => {
    expect(fetchesByHand('void api.get(`/v1/drivers`).then(setResults);')).toBe(true);
    expect(fetchesByHand('const timer = setTimeout(run, 300);')).toBe(true);
    expect(fetchesByHand('// api.get in a comment\nreturn <EntityCombobox />;')).toBe(false);
    expect(
      importsSearchCombobox("import { SearchCombobox } from '@/components/ui/search-combobox';"),
    ).toBe(true);
  });

  it('detects a hand pick list under a search field', () => {
    expect(
      mapsPickRows(
        '<SearchInput value={q} />\n{rows.map((row) => (\n  <button key={row.id} type="button" />\n))}',
      ),
    ).toBe(true);
    expect(mapsPickRows('{rows.map((row) => (\n  <button key={row.id} />\n))}')).toBe(false);
  });

  it('keeps each pick rows exception in use', () => {
    for (const file of Object.keys(PICK_ROWS_ALLOWED)) {
      const entry = Object.entries(SOURCES).find(([path]) => relative(path) === file);
      expect(mapsPickRows(entry?.[1] ?? ''), `${file} no longer maps pick rows`).toBe(true);
    }
  });

  it('keeps each allowed file in use', () => {
    for (const file of Object.keys(ALLOWED)) {
      const entry = Object.entries(SOURCES).find(([path]) => relative(path) === file);
      expect(entry, `${file} no longer exists`).toBeDefined();
      expect(importsSearchCombobox(entry?.[1] ?? ''), `${file} no longer uses SearchCombobox`).toBe(
        true,
      );
    }
  });
});

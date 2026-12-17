// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Every list filter toolbar is the shared `ListFilterBar`
 * (`components/FilterBar.tsx`): one phone row below `md` (768 px) with the
 * filter dialog, the filters in a row from `md`. This guard scans the CSMS and
 * fails, outside `FilterBar.tsx`, on a `FilterPopover` used directly, on a
 * hand-built phone row (`md:hidden"` or `lg:hidden"` up to 400 characters
 * before a filter button) and on a hand-built desktop filter row
 * (`hidden items-end gap-4 md:flex` or `lg:flex`). An inline bar (`layout="inline"`) goes
 * in the `filterBar` slot of `TabPanel` or `CardHeader`, which keeps the filter button at
 * the right end of the title row on phones; a bar in a card's actions or a hand-built title
 * row put it on the left under the title.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** `<file> <check>` with the reason. Keep this list short. */
const ALLOWED: Record<string, string> = {
  'components/reports/GeneratedReportsTab.tsx inline-outside-slot':
    'A card body toolbar with no title: its own right-aligned row (justify-end).',
  'components/reports/SustainabilityTab.tsx inline-outside-slot':
    'A card body toolbar beside the date range and Export CSV, at the end of the row.',
};

const CHECKS: Record<string, RegExp> = {
  'filter-popover': /<FilterPopover\b|import \{[^}]*\bFilterPopover\b[^}]*\} from/g,
  'phone-row': /(?:md|lg):hidden"[\s\S]{0,400}?<FilterPopover\b/g,
  'desktop-row': /hidden items-end gap-4 (?:md|lg):flex/g,
  'inline-outside-slot': /(?<!filterBar=\{\s*)<ListFilterBar\s+layout="inline"/g,
};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

/** The checks a source fails, as `<check>:<line>`. */
export function filterBarProblems(source: string): string[] {
  const out: string[] = [];
  for (const [name, re] of Object.entries(CHECKS)) {
    for (const m of source.matchAll(re)) {
      out.push(`${name}:${String(source.slice(0, m.index).split('\n').length)}`);
    }
  }
  return out;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    const file = relative(path);
    if (file === 'components/FilterBar.tsx') continue;
    for (const problem of filterBarProblems(source)) {
      const check = problem.split(':')[0] ?? '';
      if (ALLOWED[`${file} ${check}`] == null) found.push(`${file}:${problem}`);
    }
  }
  return found.sort();
}

function stale(): string[] {
  return Object.keys(ALLOWED).filter((key) => {
    const [file, check = ''] = key.split(' ');
    const source = Object.entries(SOURCES).find(([p]) => relative(p) === file)?.[1];
    return source == null || !filterBarProblems(source).some((p) => p.startsWith(`${check}:`));
  });
}

describe('list filter bar guard', () => {
  it('scans the CSMS sources', () => {
    expect(Object.keys(SOURCES).map(relative)).toContain('components/FilterBar.tsx');
  });

  it('draws every list filter toolbar with ListFilterBar', () => {
    expect(offenders()).toEqual([]);
  });

  it('has no stale allowlist entry', () => {
    expect(stale()).toEqual([]);
  });

  it('detects a hand-built filter toolbar', () => {
    expect(
      filterBarProblems(
        [
          "import { FilterPopover } from '@/components/FilterBar';",
          '<div className="flex items-center gap-2 md:hidden">',
          '  <FilterPopover activeCount={1}>{filters}</FilterPopover>',
          '</div>',
          '<div className="hidden items-end gap-4 lg:flex">{filters}</div>',
        ].join('\n'),
      ),
    ).toEqual(['filter-popover:1', 'filter-popover:3', 'phone-row:2', 'desktop-row:5']);
    expect(filterBarProblems('<ListFilterBar filters={f} activeCount={0} />')).toEqual([]);
  });

  it('detects an inline filter bar outside the filterBar slot', () => {
    expect(
      filterBarProblems(
        ['actions={', '  <>', '    <ListFilterBar', '      layout="inline"', '    />'].join('\n'),
      ),
    ).toEqual(['inline-outside-slot:3']);
    expect(
      filterBarProblems(
        ['filterBar={', '  <ListFilterBar', '    layout="inline"', '  />', '}'].join('\n'),
      ),
    ).toEqual([]);
  });
});

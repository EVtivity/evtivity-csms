// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * A `text-sm` sub-heading renders through `SectionHeading` (owner decision 11 of
 * the UI consolidation: semibold), never a hand-built heading outside `components/ui`.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

export function sectionHeadingProblems(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/<h[2-4] className="text-sm font-(?:medium|semibold)\b/g)) {
    out.push(`section-heading:${String(source.slice(0, m.index).split('\n').length)}`);
  }
  return out;
}

describe('portal section heading guard', () => {
  it('scans the portal sources', () => {
    expect(Object.keys(SOURCES).map(relative)).toContain('components/ui/section-heading.tsx');
  });

  it('renders sub-headings through SectionHeading', () => {
    const found: string[] = [];
    for (const [path, source] of Object.entries(SOURCES)) {
      const file = relative(path);
      if (file.startsWith('components/ui/')) continue;
      for (const problem of sectionHeadingProblems(source)) found.push(`${file}:${problem}`);
    }
    expect(found.sort()).toEqual([]);
  });

  it('detects a hand-built sub-heading', () => {
    expect(sectionHeadingProblems('\n<h3 className="text-sm font-semibold">{t}</h3>')).toEqual([
      'section-heading:2',
    ]);
  });
});

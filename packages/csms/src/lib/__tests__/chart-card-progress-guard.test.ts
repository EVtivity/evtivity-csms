// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Chart cards and progress bars come from the shared components (UI consolidation,
 * batch 12): a chart card header from `ChartCard`, a progress bar from `Progress`.
 * Outside them no file draws a chart card title or a bar width by hand.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const CHART_CARD = 'components/charts/ChartCard.tsx';

/** Files allowed to draw a bar width by hand, with the reason. */
const WIDTH_ALLOWED: Record<string, string> = {
  'components/load-management/PowerBar.tsx': 'stacked bar of draw, limit and maximum',
  'components/dashboard/LoadManagementWidget.tsx': 'stacked bar of the three station colors',
};

/** Files allowed to draw a chart card title by hand, with the reason. */
const TITLE_ALLOWED: Record<string, string> = {};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

/** The checks a source fails, as `<check>:<line>`. */
export function chartCardProgressProblems(
  source: string,
  allow: { width: boolean; title: boolean },
): string[] {
  const out: string[] = [];
  const line = (index: number): string => String(source.slice(0, index).split('\n').length);
  if (!allow.width) {
    for (const m of source.matchAll(/style=\{\{\s*width:\s*`\$\{/g)) {
      out.push(`bar-width:${line(m.index)}`);
    }
  }
  if (!allow.title) {
    for (const m of source.matchAll(
      /<CardTitle className="text-base flex items-center gap-1\.5"/g,
    )) {
      out.push(`chart-card-title:${line(m.index)}`);
    }
  }
  return out;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    const file = relative(path);
    if (file.startsWith('components/ui/') || file === CHART_CARD) continue;
    const allow = { width: WIDTH_ALLOWED[file] != null, title: TITLE_ALLOWED[file] != null };
    for (const problem of chartCardProgressProblems(source, allow)) {
      found.push(`${file}:${problem}`);
    }
  }
  return found.sort();
}

describe('chart card and progress bar guard', () => {
  it('scans the CSMS sources', () => {
    const files = Object.keys(SOURCES).map(relative);
    expect(files).toContain(CHART_CARD);
    expect(files).toContain('components/ui/progress.tsx');
  });

  it('draws chart cards through ChartCard and bars through Progress', () => {
    expect(offenders()).toEqual([]);
  });

  it('detects a hand-drawn bar width and chart card title', () => {
    const none = { width: false, title: false };
    expect(
      chartCardProgressProblems('\n<div style={{ width: `${String(pct)}%` }} />', none),
    ).toEqual(['bar-width:2']);
    expect(
      chartCardProgressProblems(
        '<CardTitle className="text-base flex items-center gap-1.5">',
        none,
      ),
    ).toEqual(['chart-card-title:1']);
    expect(
      chartCardProgressProblems('<div style={{ width: `${String(pct)}%` }} />', {
        width: true,
        title: false,
      }),
    ).toEqual([]);
  });

  it('keeps each allowed file in use', () => {
    const allowed = [
      ...Object.keys(WIDTH_ALLOWED).map((file) => [file, { width: false, title: true }] as const),
      ...Object.keys(TITLE_ALLOWED).map((file) => [file, { width: true, title: false }] as const),
    ];
    for (const [file, allow] of allowed) {
      const entry = Object.entries(SOURCES).find(([path]) => relative(path) === file);
      expect(entry, `${file} no longer exists`).toBeDefined();
      expect(
        chartCardProgressProblems(entry?.[1] ?? '', allow),
        `${file} no longer needs its entry`,
      ).not.toEqual([]);
    }
  });
});

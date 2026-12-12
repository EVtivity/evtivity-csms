// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Stat tiles and sub-section headings (owner decision 11 of the UI consolidation):
 * a big bold stat value renders through `StatTile` (always in the shared card) and
 * a `text-sm` sub-heading through `SectionHeading` (semibold). Outside
 * `components/ui` no file builds either by hand.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Files allowed to build a stat value by hand, with the reason. */
const ALLOWED: Record<string, string> = {};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

/** The checks a source fails, as `<check>:<line>`. */
export function statSectionProblems(source: string): string[] {
  const out: string[] = [];
  const line = (index: number): string => String(source.slice(0, index).split('\n').length);
  for (const m of source.matchAll(/<(?:p|div|span)\b[^>]*\btext-2xl\b[^"`>]*\bfont-bold\b/g)) {
    out.push(`stat-value:${line(m.index)}`);
  }
  for (const m of source.matchAll(/\bconst STAT_VALUE_CLASS\s*=/g)) {
    out.push(`stat-value-class:${line(m.index)}`);
  }
  for (const m of source.matchAll(/<h[2-4] className="text-sm font-(?:medium|semibold)\b/g)) {
    out.push(`section-heading:${line(m.index)}`);
  }
  return out;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    const file = relative(path);
    if (file.startsWith('components/ui/') || ALLOWED[file] != null) continue;
    for (const problem of statSectionProblems(source)) found.push(`${file}:${problem}`);
  }
  return found.sort();
}

describe('stat tile and section heading guard', () => {
  it('scans the CSMS sources', () => {
    expect(Object.keys(SOURCES).map(relative)).toContain('components/ui/stat-tile.tsx');
  });

  it('renders stat values through StatTile and sub-headings through SectionHeading', () => {
    expect(offenders()).toEqual([]);
  });

  it('detects a hand-built stat value and sub-heading', () => {
    expect(statSectionProblems('<p className="text-2xl font-bold">{n}</p>')).toEqual([
      'stat-value:1',
    ]);
    expect(
      statSectionProblems('\n<div className="text-lg sm:text-2xl font-bold text-success">'),
    ).toEqual(['stat-value:2']);
    expect(statSectionProblems('<p className={`text-2xl font-bold ${tone}`}>')).toEqual([
      'stat-value:1',
    ]);
    expect(statSectionProblems("const STAT_VALUE_CLASS = 'text-base';")).toEqual([
      'stat-value-class:1',
    ]);
    expect(statSectionProblems('<h3 className="text-sm font-medium">{t}</h3>')).toEqual([
      'section-heading:1',
    ]);
    expect(statSectionProblems('<h4 className="text-sm font-semibold mb-2">')).toEqual([
      'section-heading:1',
    ]);
    expect(statSectionProblems('<h1 className="text-2xl font-bold">{title}</h1>')).toEqual([]);
  });

  it('keeps each allowed file in use', () => {
    for (const file of Object.keys(ALLOWED)) {
      const entry = Object.entries(SOURCES).find(([path]) => relative(path) === file);
      expect(entry, `${file} no longer exists`).toBeDefined();
      expect(
        statSectionProblems(entry?.[1] ?? ''),
        `${file} no longer needs its entry`,
      ).not.toEqual([]);
    }
  });
});

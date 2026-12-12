// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Status marks come from the shared components of each app (owner decisions
 * 2026-12-12: offline is grey everywhere, one count badge style per meaning):
 * `StatusDot` (`components/ui/status-dot.tsx`), `CountBadge`
 * (`components/ui/count-badge.tsx`) and, in the CSMS, `StationOnlineBadge` and
 * `StationStatusBadge`. This guard scans both apps and fails on:
 *
 * - a hand-built round dot (`h-2 w-2 rounded-full bg-success` and the like);
 * - a hand-built corner count (`absolute -right-1 -top-1` with `rounded-full`);
 * - an Online or Offline `Badge` outside `StationOnlineBadge`;
 * - `stationStatusVariant(` outside `StationStatusBadge` and its lib.
 *
 * Places in `ALLOWED` keep their markup, each with a reason.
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

const SHARED = /^(csms|portal)\/components\/ui\//;

/** `<app>/<file> <check>` with the reason. Keep this list short. */
const ALLOWED: Record<string, string> = {
  'csms/components/ai/MessageList.tsx dot': 'the three typing dots of the AI assistant',
};

const CHECKS: Record<string, RegExp> = {
  dot: /\bh-(?:1\.5|2|2\.5) w-(?:1\.5|2|2\.5)\b[^"`]*\brounded-full\b[^"`]*\bbg-(?:success|destructive|warning|primary|muted-foreground|current)\b|\brounded-full\b[^"`]*\bh-(?:1\.5|2|2\.5) w-(?:1\.5|2|2\.5)\b[^"`]*\bbg-(?:success|destructive|warning|primary|muted-foreground)\b/g,
  'corner-count':
    /\babsolute -right-1 -top-1\b[^"`]*\brounded-full\b|\brounded-full\b[^"`]*\babsolute -right-1 -top-1\b/g,
  'online-badge': /<Badge\b[^>]*>\s*\{[^}]*t\('status\.(?:online|offline)'\)/g,
  'status-variant': /\bstationStatusVariant\(/g,
};

function relative(path: string): string {
  const portal = path.indexOf('/portal/src/');
  if (portal !== -1) return `portal/${path.slice(portal + '/portal/src/'.length)}`;
  return `csms/${path.replace(/^(\.\.\/)+/, '')}`;
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** The checks a source fails, as `<check>:<line>`. */
export function statusMarkProblems(source: string): string[] {
  const body = code(source);
  const out: string[] = [];
  for (const [name, re] of Object.entries(CHECKS)) {
    for (const m of body.matchAll(re)) {
      out.push(`${name}:${String(body.slice(0, m.index).split('\n').length)}`);
    }
  }
  return out;
}

function isOwner(file: string, check: string): boolean {
  if (SHARED.test(file)) return true;
  if (check === 'online-badge') return file === 'csms/components/StationOnlineBadge.tsx';
  if (check === 'status-variant') return file === 'csms/components/StationStatusBadge.tsx';
  return false;
}

const ALL = { ...CSMS_SOURCES, ...PORTAL_SOURCES };

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(ALL)) {
    const file = relative(path);
    for (const problem of statusMarkProblems(source)) {
      const check = problem.split(':')[0] ?? '';
      if (isOwner(file, check) || ALLOWED[`${file} ${check}`] != null) continue;
      found.push(`${file}:${problem}`);
    }
  }
  return found.sort();
}

describe('status mark guard', () => {
  it('scans both apps', () => {
    const files = Object.keys(ALL).map(relative);
    expect(files).toContain('csms/components/ui/status-dot.tsx');
    expect(files).toContain('portal/components/ui/count-badge.tsx');
  });

  it('draws every status dot, count badge and station badge with the shared components', () => {
    expect(offenders()).toEqual([]);
  });

  it('detects each hand-built mark', () => {
    expect(statusMarkProblems('<span className="h-2 w-2 rounded-full bg-success" />')).toEqual([
      'dot:1',
    ]);
    expect(
      statusMarkProblems('<span className="absolute -right-1 -top-1 flex h-4 rounded-full" />'),
    ).toEqual(['corner-count:1']);
    expect(
      statusMarkProblems('<Badge variant="outline">{isOnline ? t(\'status.online\') : x}</Badge>'),
    ).toEqual(['online-badge:1']);
    expect(statusMarkProblems('<Badge variant={stationStatusVariant(s)} />')).toEqual([
      'status-variant:1',
    ]);
    expect(statusMarkProblems('<span className="h-8 w-8 rounded-full bg-muted" />')).toEqual([]);
  });

  it('keeps each allowed entry in use', () => {
    for (const key of Object.keys(ALLOWED)) {
      const [file, check] = key.split(' ');
      const entry = Object.entries(ALL).find(([path]) => relative(path) === file);
      expect(entry, `${file ?? ''} no longer exists`).toBeDefined();
      expect(
        statusMarkProblems(entry?.[1] ?? '').some((p) => p.startsWith(`${check ?? ''}:`)),
        `${key} is no longer used`,
      ).toBe(true);
    }
  });
});

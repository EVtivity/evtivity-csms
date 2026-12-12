// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Every From and To pair of days renders through the shared `DateRangeControl`
 * (`components/DateRangeControl.tsx`), never two `DateInput` fields side by
 * side (owner instruction 2026-12-11: every date range in the CSMS and the
 * portal uses the shared component). This guard scans both apps and fails on a
 * file outside the shared component that renders `DateInput` twice or more,
 * unless the file is listed in `ALLOWED` with a reason.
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

const SHARED = new Set(['csms/components/DateRangeControl.tsx']);

/**
 * Files with two `DateInput` fields that are not a From and To range, as
 * `<app>/<path>`, with the reason. Keep this list short.
 */
const ALLOWED: Record<string, string> = {
  'csms/components/fleet/DepartureDialog.tsx':
    'departure and arrival moments, each a day with its own time of day in the depot time zone',
};

function relative(path: string): string {
  const portal = path.indexOf('/portal/src/');
  if (portal !== -1) return `portal/${path.slice(portal + '/portal/src/'.length)}`;
  return `csms/${path.replace(/^(\.\.\/)+/, '')}`;
}

/** Counts `<DateInput` elements, skipping comments. */
export function dateInputCount(source: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return (code.match(/<DateInput\b/g) ?? []).length;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries({ ...CSMS_SOURCES, ...PORTAL_SOURCES })) {
    const file = relative(path);
    if (SHARED.has(file) || ALLOWED[file] != null) continue;
    if (dateInputCount(source) >= 2) found.push(file);
  }
  return found.sort();
}

describe('date range guard', () => {
  it('scans both apps', () => {
    const files = Object.keys({ ...CSMS_SOURCES, ...PORTAL_SOURCES }).map(relative);
    expect(files).toContain('csms/components/DateRangeControl.tsx');
    expect(files.some((f) => f.startsWith('portal/'))).toBe(true);
  });

  it('renders every From and To pair of days through DateRangeControl', () => {
    expect(offenders()).toEqual([]);
  });

  it('counts DateInput elements, not mentions in comments', () => {
    expect(dateInputCount('<DateInput a />\n<DateInput b />')).toBe(2);
    expect(dateInputCount('// <DateInput />\n/* <DateInput /> */\n<DateInput />')).toBe(1);
  });

  it('keeps each allowed file in use', () => {
    const all = { ...CSMS_SOURCES, ...PORTAL_SOURCES };
    for (const file of Object.keys(ALLOWED)) {
      const entry = Object.entries(all).find(([path]) => relative(path) === file);
      expect(entry, `${file} no longer exists`).toBeDefined();
      expect(dateInputCount(entry?.[1] ?? ''), `${file} no longer has two DateInput fields`).toBe(
        2,
      );
    }
  });
});

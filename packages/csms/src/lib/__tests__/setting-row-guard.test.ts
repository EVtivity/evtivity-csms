// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Yes or no rows come from the shared components (`frontend/ui.md`, "Yes/no
 * controls"): a settings switch row is `SettingToggleRow`
 * (`components/ui/setting-toggle-row.tsx`) and a checkbox field of a form is
 * `CheckboxField` (`components/ui/checkbox-field.tsx`). This guard scans the
 * CSMS and fails on a bordered row (`rounded-lg border p-4`) holding a
 * `ConfirmToggle` or `Toggle`, and on a `flex items-center gap-*` row that
 * starts with a `Checkbox`, outside `components/ui`.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** `<file> <check>` with the reason. Keep this list short. */
const ALLOWED: Record<string, string> = {};

const CHECKS: Record<string, RegExp> = {
  'toggle-row':
    /rounded-lg border p-4[^"]*"[^>]*>(?:(?!<\/div>\s*<\/div>)[\s\S]){0,600}?<(?:ConfirmToggle|Toggle)\b/g,
  'checkbox-row': /<div className="flex items-center gap-[0-9.]+">\s*<Checkbox\b/g,
};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

/** The checks a source fails, as `<check>:<line>`. */
export function settingRowProblems(source: string): string[] {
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
    if (file.startsWith('components/ui/')) continue;
    for (const problem of settingRowProblems(source)) {
      const check = problem.split(':')[0] ?? '';
      if (ALLOWED[`${file} ${check}`] == null) found.push(`${file}:${problem}`);
    }
  }
  return found.sort();
}

describe('setting row guard', () => {
  it('scans the CSMS sources', () => {
    expect(Object.keys(SOURCES).map(relative)).toContain('components/ui/setting-toggle-row.tsx');
  });

  it('draws switch rows and checkbox fields with the shared components', () => {
    expect(offenders()).toEqual([]);
  });

  it('detects a hand-built switch row and checkbox row', () => {
    expect(
      settingRowProblems(
        '<div className="flex items-center justify-between rounded-lg border p-4">\n<Label>A</Label>\n<ConfirmToggle label="A" />\n</div>',
      ),
    ).toEqual(['toggle-row:1']);
    expect(
      settingRowProblems('<div className="flex items-center gap-2">\n  <Checkbox id="a" />'),
    ).toEqual(['checkbox-row:1']);
    expect(settingRowProblems('<div className="rounded-lg border p-4"><p>Note</p></div>')).toEqual(
      [],
    );
  });

  it('keeps each allowed entry in use', () => {
    for (const key of Object.keys(ALLOWED)) {
      const [file, check] = key.split(' ');
      const entry = Object.entries(SOURCES).find(([path]) => relative(path) === file);
      expect(entry, `${file ?? ''} no longer exists`).toBeDefined();
      expect(
        settingRowProblems(entry?.[1] ?? '').some((p) => p.startsWith(`${check ?? ''}:`)),
        `${key} is no longer used`,
      ).toBe(true);
    }
  });
});

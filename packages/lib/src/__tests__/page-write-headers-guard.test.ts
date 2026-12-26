// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// A write with the session cookie names the account its page was loaded for (X-Page-Account).
// `writeHeaders()` of each app's lib/api.ts sets it with the CSRF
// token, so a raw `fetch` that writes has to use it.

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');

/** Writes without the page's session, with the reason. */
const ALLOWED: Record<string, string> = {
  'portal/src/lib/mfa-enrollment.ts': 'signs with the enrollment token of the sign-in step',
  'csms/src/lib/mfa-enrollment.ts': 'signs with the enrollment token of the sign-in step',
  'portal/src/lib/charger-utils.ts': 'the public status check of a guest',
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** Whether a source sends a write with raw `fetch`, or sets the CSRF token, by itself. */
export function writesByItself(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  if (/X-CSRF-Token/i.test(code)) return true;
  return (
    /(?<![\w.])fetch\(/.test(code) &&
    /method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/.test(code) &&
    !/\bwriteHeaders\(\)/.test(code)
  );
}

describe('page write headers guard', () => {
  it('sends every write of the page with writeHeaders', () => {
    const found = ['csms/src', 'portal/src']
      .flatMap((dir) => sources(path.join(PACKAGES_DIR, dir)))
      .filter((file) => !file.endsWith(path.join('lib', 'api.ts')))
      .filter((file) => writesByItself(readFileSync(file, 'utf8')))
      .map((file) => path.relative(PACKAGES_DIR, file).split(path.sep).join('/'))
      .sort();
    expect(found.filter((file) => ALLOWED[file] == null)).toEqual([]);
    for (const file of Object.keys(ALLOWED))
      expect(found, `${file} needs no exception`).toContain(file);
  });

  it('knows a write of its own from a read and from one with the shared headers', () => {
    expect(writesByItself("await fetch(url, { method: 'POST', body })")).toBe(true);
    expect(writesByItself("headers['X-CSRF-Token'] = csrf")).toBe(true);
    expect(writesByItself("await fetch(url, { credentials: 'include' })")).toBe(false);
    expect(writesByItself("await fetch(url, { method: 'POST', headers: writeHeaders() })")).toBe(
      false,
    );
  });
});

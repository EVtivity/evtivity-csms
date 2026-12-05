// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard: the CSMS and the portal render raw HTML only through their
// safeLegalHtml helper (the legal HTML policy of `@evtivity/lib/legal-html`,
// security review AF-M1), and only that helper imports DOMPurify.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const APPS = ['csms', 'portal'];
const HELPER = path.join('lib', 'legal-html.ts');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('raw HTML sinks', () => {
  it('render only through safeLegalHtml, and only it imports DOMPurify', () => {
    const problems: string[] = [];
    for (const app of APPS) {
      const src = path.join(PACKAGES_DIR, app, 'src');
      for (const file of sourceFiles(src)) {
        const name = path.relative(src, file);
        if (name === HELPER) continue;
        const text = readFileSync(file, 'utf8');
        if (/from 'dompurify'/.test(text)) problems.push(`${app}/${name} imports DOMPurify`);
        if (text.includes('dangerouslySetInnerHTML') && !text.includes('safeLegalHtml(')) {
          problems.push(`${app}/${name} renders raw HTML without safeLegalHtml`);
        }
      }
      const helper = readFileSync(path.join(src, HELPER), 'utf8');
      expect(helper, app).toContain('LEGAL_HTML_PURIFY_CONFIG');
      expect(helper, app).toContain('sanitizeLegalHtml(');
    }
    expect(problems).toEqual([]);
  });
});

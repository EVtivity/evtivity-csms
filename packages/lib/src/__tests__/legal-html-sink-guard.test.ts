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

const SINK = /dangerouslySetInnerHTML/g;
const SINK_VALUE = /dangerouslySetInnerHTML=\{\{\s*__html:\s*([^}]*?)\s*\}\}/g;
const SAFE_CALL = /^safeLegalHtml\([^;]*\)$/;
// `safeLegalHtml(x)`, or `cond ? safeLegalHtml(x) : ''` (nothing until the text loads).
const SAFE_VALUE = /^(?:[^;?]*\?\s*)?safeLegalHtml\([^;]*\)(?:\s*:\s*'')?$/;

/** The sinks of one file whose value does not come from safeLegalHtml. */
function unsafeSinks(text: string): string[] {
  const problems: string[] = [];
  const values = [...text.matchAll(SINK_VALUE)].map((m) => (m[1] ?? '').trim());
  const sinks = text.match(SINK)?.length ?? 0;
  if (values.length !== sinks)
    problems.push(`${String(sinks - values.length)} sink(s) not in the form __html: <value>`);
  for (const value of values) {
    if (SAFE_CALL.test(value)) continue;
    if (/^[A-Za-z_$][\w$]*$/.test(value)) {
      const decls = [
        ...text.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${value}\\s*=\\s*([^;]*);`, 'g')),
      ];
      const assigned = text.match(new RegExp(`(?<![\\w$.])${value}\\s*=(?!=)`, 'g'))?.length ?? 0;
      const rhs = decls[0]?.[1]?.trim() ?? '';
      if (decls.length === 1 && assigned === 1 && SAFE_VALUE.test(rhs)) continue;
    }
    problems.push(`__html: ${value}`);
  }
  return problems;
}

describe('raw HTML sinks', () => {
  it('every dangerouslySetInnerHTML value comes from safeLegalHtml', () => {
    expect(
      unsafeSinks(`<div dangerouslySetInnerHTML={{ __html: safeLegalHtml(data.html) }} />`),
    ).toEqual([]);
    expect(
      unsafeSinks(`const safeHtml = data != null ? safeLegalHtml(data.html) : '';
<div dangerouslySetInnerHTML={{ __html: safeHtml }} />`),
    ).toEqual([]);
    // A second, raw sink in a file that also calls safeLegalHtml (review AF-L1).
    expect(
      unsafeSinks(`const html = safeLegalHtml(text);
<div dangerouslySetInnerHTML={{ __html: html }} />
<div dangerouslySetInnerHTML={{ __html: data.changeNote }} />`),
    ).toEqual(['__html: data.changeNote']);
    expect(
      unsafeSinks(`const html = data.raw;\n<div dangerouslySetInnerHTML={{ __html: html }} />`),
    ).toEqual(['__html: html']);
    expect(
      unsafeSinks(
        `let html = safeLegalHtml(a);\nhtml = raw;\n<div dangerouslySetInnerHTML={{ __html: html }} />`,
      ),
    ).toEqual(['__html: html']);
    expect(unsafeSinks(`<div dangerouslySetInnerHTML={props} />`)).toEqual([
      '1 sink(s) not in the form __html: <value>',
    ]);
  });

  it('render only through safeLegalHtml, and only it imports DOMPurify', () => {
    const problems: string[] = [];
    for (const app of APPS) {
      const src = path.join(PACKAGES_DIR, app, 'src');
      for (const file of sourceFiles(src)) {
        const name = path.relative(src, file);
        if (name === HELPER) continue;
        const text = readFileSync(file, 'utf8');
        if (/from 'dompurify'/.test(text)) problems.push(`${app}/${name} imports DOMPurify`);
        for (const sink of unsafeSinks(text)) {
          problems.push(`${app}/${name} renders raw HTML without safeLegalHtml: ${sink}`);
        }
      }
      const helper = readFileSync(path.join(src, HELPER), 'utf8');
      expect(helper, app).toContain('LEGAL_HTML_PURIFY_CONFIG');
      expect(helper, app).toContain('sanitizeLegalHtml(');
    }
    expect(problems).toEqual([]);
  });
});

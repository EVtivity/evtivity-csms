// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A card header with a title and actions is `CardHeader variant="actions"` (CSMS),
// and the title of a sign-in page card is `AuthCardHeader` (both apps): this fails
// on a `CardHeader` laid out by hand with `justify-between`, and on an auth page
// title (`<h2 className="text-2xl font-semibold">`), outside `components/ui`.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...listSources(full));
    } else if (entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

/** The text of each opening JSX tag matched by `re`, with its line. */
function openingTags(source: string, re: RegExp): { tag: string; line: number }[] {
  const out: { tag: string; line: number }[] = [];
  for (const m of source.matchAll(re)) {
    let depth = 0;
    let end = m.index;
    for (let i = m.index; i < source.length; i++) {
      const c = source[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) {
        end = i;
        break;
      }
    }
    out.push({
      tag: source.slice(m.index, end),
      line: source.slice(0, m.index).split('\n').length,
    });
  }
  return out;
}

/** Lines of hand-built card headers and auth page titles. */
export function handBuiltHeaders(source: string): number[] {
  const lines: number[] = [];
  for (const { tag, line } of openingTags(source, /<CardHeader\b/g)) {
    if (/className=[^>]*\bjustify-between\b/.test(tag)) lines.push(line);
  }
  for (const { tag, line } of openingTags(source, /<h2\b/g)) {
    if (/className="text-2xl font-semibold"/.test(tag)) lines.push(line);
  }
  return lines.sort((a, b) => a - b);
}

const FILES = FRONTEND_SRC.flatMap((src) =>
  listSources(path.join(PACKAGES_DIR, src)).map((full) => path.relative(PACKAGES_DIR, full)),
);

describe('card header guard', () => {
  it('draws title-and-actions headers and auth titles with the shared headers', () => {
    const found: string[] = [];
    for (const file of FILES) {
      if (file.includes('/components/ui/')) continue;
      const source = readFileSync(path.join(PACKAGES_DIR, file), 'utf8');
      for (const line of handBuiltHeaders(source)) found.push(`${file}:${String(line)}`);
    }
    expect(found).toEqual([]);
  });

  it('detects a hand-built header and an auth title, and leaves the shared forms alone', () => {
    expect(
      handBuiltHeaders(
        '<CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">',
      ),
    ).toEqual([1]);
    expect(
      handBuiltHeaders(
        '<CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">',
      ),
    ).toEqual([1]);
    expect(
      handBuiltHeaders(
        '<CardHeader className="text-center">\n<h2 className="text-2xl font-semibold">',
      ),
    ).toEqual([2]);
    expect(handBuiltHeaders('<CardHeader variant="actions" title="x" actions={a} />')).toEqual([]);
    expect(handBuiltHeaders('<CardHeader className="pb-2">')).toEqual([]);
    expect(handBuiltHeaders('<h2 className="text-lg font-semibold">')).toEqual([]);
  });
});

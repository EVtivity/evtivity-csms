// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A text link that acts (Reset, Show Stations, Clear) is `Button variant="link"`
// (`size="inline"` or `"text"`), and a filled button is `Button`: this fails on
// a raw `<button>` styled as a link (`text-link`, `underline`) or as a primary
// button (`bg-primary`) outside `components/ui` in the CSMS and the portal.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

/** Files that may style a raw button this way, with the reason. */
const ALLOWED: Record<string, string> = {
  'csms/src/components/support/MessageThread.tsx':
    'attachment download links in a message (labeled action button guard exception)',
  'csms/src/components/layout/designer/CanvasOverlay.tsx':
    'the measurement labels on the layout designer canvas, a click edits the length',
};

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

/** Lines of raw buttons styled as a link or a primary button. */
export function styledRawButtons(source: string): number[] {
  const lines: number[] = [];
  for (const m of source.matchAll(/<button\b/g)) {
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
    const tag = source.slice(m.index, end);
    if (/className="[^"]*\b(text-link|underline|bg-primary)\b/.test(tag)) {
      lines.push(source.slice(0, m.index).split('\n').length);
    }
  }
  return lines;
}

const FILES = FRONTEND_SRC.flatMap((src) =>
  listSources(path.join(PACKAGES_DIR, src)).map((full) => path.relative(PACKAGES_DIR, full)),
);

function source(file: string): string {
  return readFileSync(path.join(PACKAGES_DIR, file), 'utf8');
}

describe('text link button guard', () => {
  it('draws text links and filled buttons with the shared Button', () => {
    const found: string[] = [];
    for (const file of FILES) {
      if (file.includes('/components/ui/') || ALLOWED[file] != null) continue;
      for (const line of styledRawButtons(source(file))) found.push(`${file}:${String(line)}`);
    }
    expect(found).toEqual([]);
  });

  it('detects a link-styled raw button and leaves a plain one alone', () => {
    expect(
      styledRawButtons(
        '<button type="button" onClick={() => { go(); }} className="text-xs text-link hover:underline">',
      ),
    ).toEqual([1]);
    expect(styledRawButtons('<button type="button" className="flex w-full">')).toEqual([]);
  });

  it('keeps each allowed file in use', () => {
    for (const file of Object.keys(ALLOWED)) {
      expect(FILES, `${file} no longer exists`).toContain(file);
      expect(styledRawButtons(source(file)).length, file).toBeGreaterThan(0);
    }
  });
});

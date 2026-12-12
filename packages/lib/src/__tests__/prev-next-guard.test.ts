// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One previous and next pair in the CSMS and the portal (UI consolidation,
// inventory B10): an icon-only button that holds only a `ChevronLeft` or
// `ChevronRight` is drawn by `PrevNextButtons` (or `Pagination`), never by
// hand outside `components/ui`.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

/** Files that may draw a chevron-only button, with the reason. */
const ALLOWED: Record<string, string> = {
  'csms/src/components/layout/LayoutSimulatePanel.tsx': 'the back button of the simulate panel',
  'portal/src/components/PageHeader.tsx': 'the back button of the portal page header',
  'portal/src/components/ImageCarousel.tsx':
    'the image lightbox, an open point (inventory B11) left unchanged',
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

/** End index of the JSX opening tag that starts at `start`, skipping `{...}` expressions. */
function openingEnd(source: string, start: number): number {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return i + 1;
  }
  return source.length;
}

/** Lines of buttons whose only content is a left or right chevron icon. */
export function chevronOnlyButtons(source: string): number[] {
  const lines: number[] = [];
  for (const m of source.matchAll(/<(ChevronLeft|ChevronRight)\b[^>]*\/>/g)) {
    const before = source.slice(0, m.index);
    const open = Math.max(before.lastIndexOf('<Button'), before.lastIndexOf('<button'));
    if (open < 0) continue;
    const tag = source.startsWith('<Button', open) ? 'Button' : 'button';
    const end = openingEnd(source, open);
    if (end > m.index) continue;
    const lead = source.slice(end, m.index);
    const tail = source.slice(m.index + m[0].length);
    if (/^\s*$/.test(lead) && new RegExp(`^\\s*</${tag}>`).test(tail)) {
      lines.push(before.split('\n').length);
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

describe('previous and next guard', () => {
  it('scans both apps', () => {
    expect(FILES).toContain('csms/src/components/entity-nav-buttons.tsx');
    expect(FILES).toContain('portal/src/pages/Activity.tsx');
  });

  it('draws every chevron-only button through PrevNextButtons or Pagination', () => {
    const found: string[] = [];
    for (const file of FILES) {
      if (file.includes('/components/ui/') || ALLOWED[file] != null) continue;
      for (const line of chevronOnlyButtons(source(file))) found.push(`${file}:${String(line)}`);
    }
    expect(found).toEqual([]);
  });

  it('detects a chevron-only button and leaves a labeled one alone', () => {
    const hand =
      '<Button variant="outline" onClick={() => { go(-1); }} aria-label="Prev">\n  <ChevronLeft className="h-4 w-4" />\n</Button>';
    expect(chevronOnlyButtons(hand)).toEqual([2]);
    expect(
      chevronOnlyButtons('<Button>\n  <ChevronRight className="h-4 w-4" />\n  Next\n</Button>'),
    ).toEqual([]);
  });

  it('keeps each allowed file in use', () => {
    for (const file of Object.keys(ALLOWED)) {
      expect(FILES, `${file} no longer exists`).toContain(file);
      expect(chevronOnlyButtons(source(file)).length, file).toBeGreaterThan(0);
    }
  });
});

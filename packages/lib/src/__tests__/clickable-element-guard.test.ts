// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A card, row or image that acts on a click must be reachable by keyboard: a card
// that opens a page is the portal `LinkCard`, a choice is a `RadioCard` or a radio,
// an image that opens a viewer sits in a `<button>`. This fails on `onClick` on a
// `Card`, `div`, `span`, `li` or `img` outside `components/ui` in the CSMS and the
// portal, unless the element has `role`, `tabIndex` and `onKeyDown` (Enter and
// Space, the selectable `PortCard`) or is a backdrop with `role="presentation"`.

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

/** Lines of clicked elements a keyboard cannot reach. */
export function unreachableClickTargets(source: string): number[] {
  const lines: number[] = [];
  for (const m of source.matchAll(/<(Card|div|span|li|img)\b/g)) {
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
    if (!/\bonClick\b/.test(tag)) continue;
    if (/\brole="presentation"/.test(tag)) continue;
    if (/\brole\b/.test(tag) && /\btabIndex\b/.test(tag) && /\bonKeyDown\b/.test(tag)) continue;
    lines.push(source.slice(0, m.index).split('\n').length);
  }
  return lines;
}

const FILES = FRONTEND_SRC.flatMap((src) =>
  listSources(path.join(PACKAGES_DIR, src)).map((full) => path.relative(PACKAGES_DIR, full)),
);

describe('clickable element guard', () => {
  it('reaches every clicked card, row and image by keyboard', () => {
    const found: string[] = [];
    for (const file of FILES) {
      if (file.includes('/components/ui/')) continue;
      const source = readFileSync(path.join(PACKAGES_DIR, file), 'utf8');
      for (const line of unreachableClickTargets(source)) found.push(`${file}:${String(line)}`);
    }
    expect(found).toEqual([]);
  });

  it('detects a clicked card, div and image, and leaves keyboard-ready ones alone', () => {
    expect(
      unreachableClickTargets('<Card className="cursor-pointer" onClick={() => { go(); }}>'),
    ).toEqual([1]);
    expect(unreachableClickTargets('<div\n  onClick={pick}\n>')).toEqual([1]);
    expect(unreachableClickTargets('<img src={u} onClick={() => { open(); }} />')).toEqual([1]);
    expect(unreachableClickTargets('<div role="button" tabIndex={0} onClick={pick}>')).toEqual([1]);
    expect(
      unreachableClickTargets('<div role="button" tabIndex={0} onKeyDown={key} onClick={pick}>'),
    ).toEqual([]);
    expect(
      unreachableClickTargets(
        '<div role="presentation" className="fixed inset-0" onClick={close} />',
      ),
    ).toEqual([]);
    expect(unreachableClickTargets('<div className="flex">')).toEqual([]);
  });
});

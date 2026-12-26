// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// An explanation on hover is the shared `Tooltip` (or `HelpTip` for a hint), which
// shows at once and opens on keyboard focus, never the native `title` attribute,
// which shows late and never on focus or touch. This fails on `title=` on a
// lowercase JSX element or a `Badge` (it spreads its props onto a `div`) outside
// `components/ui` in the CSMS and the portal, except
// the full value of truncated text (`truncate` in the element's class), `option`
// and `input` (they cannot host a Tooltip), `iframe` (its accessible name) and the
// places in `ALLOWED`. `Button` titles stay out of scope: they name why a
// disabled button is off, and a disabled button cannot open a Tooltip.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

/** Files that may keep a native title, with the reason. */
const ALLOWED: Record<string, string> = {
  'csms/src/components/layout/StationStateIcon.tsx':
    'the 3D/2D layout state icons, drawn per frame (open point of the UI consolidation plan)',
  'csms/src/components/layout/designer/CanvasOverlay.tsx':
    'the layout designer shape handles, placed over the canvas on every camera move',
  'csms/src/components/layout/designer/PlanOverlay.tsx':
    'the layout designer floor plan handles, placed over the canvas on every camera move',
  'csms/src/components/layout/designer/SelectionOverlay.tsx':
    'the layout designer selection handles, placed over the canvas on every camera move',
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

/** Lines of lowercase JSX elements and Badges with a native `title` tooltip. */
export function nativeTitles(source: string): number[] {
  const lines: number[] = [];
  for (const m of source.matchAll(/<([a-z][a-z0-9]*|Badge)(?=[\s/>])/g)) {
    const name = m[1] ?? '';
    if (name === 'option' || name === 'input' || name === 'iframe') continue;
    let depth = 0;
    let end = m.index;
    const attrs: string[] = [];
    let attrStart = m.index;
    for (let i = m.index; i < source.length; i++) {
      const c = source[i];
      if (c === '{') {
        if (depth === 0) attrs.push(source.slice(attrStart, i));
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) attrStart = i + 1;
      } else if (c === '>' && depth === 0) {
        end = i;
        break;
      }
    }
    attrs.push(source.slice(attrStart, end));
    const topLevel = attrs.join(' ');
    if (!/\stitle=/.test(topLevel)) continue;
    if (/\bclassName="[^"]*\btruncate\b/.test(source.slice(m.index, end))) continue;
    lines.push(source.slice(0, m.index).split('\n').length);
  }
  return lines;
}

const FILES = FRONTEND_SRC.flatMap((src) =>
  listSources(path.join(PACKAGES_DIR, src)).map((full) => path.relative(PACKAGES_DIR, full)),
);

function source(file: string): string {
  return readFileSync(path.join(PACKAGES_DIR, file), 'utf8');
}

describe('native title guard', () => {
  it('shows hover explanations with the shared Tooltip', () => {
    const found: string[] = [];
    for (const file of FILES) {
      if (file.includes('/components/ui/') || ALLOWED[file] != null) continue;
      for (const line of nativeTitles(source(file))) found.push(`${file}:${String(line)}`);
    }
    expect(found).toEqual([]);
  });

  it('detects a native title and leaves the exceptions alone', () => {
    expect(nativeTitles('<span title={t("x.hint")}>')).toEqual([1]);
    expect(nativeTitles('<button\n  type="button"\n  title={label}\n>')).toEqual([1]);
    expect(nativeTitles('<span className="truncate" title={name}>')).toEqual([]);
    expect(nativeTitles('<option value="a" title={hint}>')).toEqual([]);
    expect(nativeTitles('<iframe title={t("x.preview")} />')).toEqual([]);
    expect(nativeTitles('<Badge variant="info" title={reason}>')).toEqual([1]);
    expect(nativeTitles('<Badge className="truncate" title={name}>')).toEqual([]);
    expect(nativeTitles('<BadgeList title={reason}>')).toEqual([]);
    expect(nativeTitles('<Button disabled title={reason}>')).toEqual([]);
    expect(nativeTitles('<div onClick={() => toast({ title: "x" })}>')).toEqual([]);
    expect(nativeTitles("reader.onload = () => { if (text.startsWith('<svg')) {} }")).toEqual([]);
  });

  it('keeps each allowed file in use', () => {
    for (const file of Object.keys(ALLOWED)) {
      expect(FILES, `${file} no longer exists`).toContain(file);
      expect(nativeTitles(source(file)).length, file).toBeGreaterThan(0);
    }
  });
});

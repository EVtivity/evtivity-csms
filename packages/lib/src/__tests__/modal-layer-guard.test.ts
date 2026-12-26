// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A modal is the shared `Dialog` of its app (CSMS and portal `components/ui/dialog.tsx`,
// a `sheet` form in the portal): Escape closes the topmost one and focus returns to the
// opener. This fails on `role="dialog"` or a `fixed inset-0` layer outside `components/ui`
// in either app, except the `ALLOWED` places, each with the reason.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

const ALLOWED: Record<string, string> = {
  'csms/src/components/Layout.tsx':
    'the backdrop behind the phone navigation drawer, which is part of the app shell',
  'csms/src/components/layout/SiteLayout3D.tsx':
    'the full-screen view of the 3D site layout, a page mode and not a modal',
  'csms/src/components/layout/StationLayoutPopup.tsx':
    'a non-modal popup anchored to a station in the site layout scene',
  'csms/src/components/layout/SessionLayoutPopup.tsx':
    'a non-modal popup anchored to a session in the site layout scene',
  'csms/src/components/layout/designer/DesignerEditor.tsx':
    'the full-screen view of the layout designer, a page mode and not a modal (and its keyboard handler naming dialogs to skip)',
  'csms/src/components/layout/designer/PdfPagePicker.tsx':
    'a non-modal page picker over the layout designer canvas, inside its full-screen view',
  'csms/src/components/ai/AiPanel.tsx':
    'the AI assistant side panel, a layer of the shared escape stack that stays open beside the page',
  'portal/src/components/ImageCarousel.tsx':
    'the image lightbox, an open point of the UI consolidation (inventory B11)',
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

/** Lines that draw a modal layer by hand. */
export function modalLayerLines(source: string): number[] {
  const lines: number[] = [];
  for (const m of source.matchAll(/role="dialog"|\bfixed inset-0\b/g)) {
    lines.push(source.slice(0, m.index).split('\n').length);
  }
  return lines;
}

const FILES = FRONTEND_SRC.flatMap((src) =>
  listSources(path.join(PACKAGES_DIR, src)).map((full) => path.relative(PACKAGES_DIR, full)),
);

describe('modal layer guard', () => {
  it('scans both apps', () => {
    expect(FILES).toContain('portal/src/components/ui/dialog.tsx');
    expect(FILES).toContain('csms/src/components/ui/dialog.tsx');
  });

  it('draws every modal through the shared Dialog', () => {
    const found: string[] = [];
    for (const file of FILES) {
      if (file.includes('/components/ui/') || file in ALLOWED) continue;
      const source = readFileSync(path.join(PACKAGES_DIR, file), 'utf8');
      for (const line of modalLayerLines(source)) found.push(`${file}:${String(line)}`);
    }
    expect(found).toEqual([]);
  });

  it('keeps every allowed place in use', () => {
    const unused = Object.keys(ALLOWED).filter(
      (file) =>
        !FILES.includes(file) ||
        modalLayerLines(readFileSync(path.join(PACKAGES_DIR, file), 'utf8')).length === 0,
    );
    expect(unused).toEqual([]);
  });

  it('detects a hand-built overlay and a dialog role', () => {
    expect(modalLayerLines('<div className="fixed inset-0 z-40 bg-black/50" />')).toEqual([1]);
    expect(modalLayerLines('<div\n  role="dialog"\n  aria-modal="true">')).toEqual([2]);
    expect(modalLayerLines('<Dialog open={open} onOpenChange={setOpen}>')).toEqual([]);
  });
});

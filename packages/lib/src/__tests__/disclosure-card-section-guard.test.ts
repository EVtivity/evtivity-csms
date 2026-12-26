// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One disclosure and one inset section in the CSMS and the portal (owner
// decision 16 of the UI consolidation). This scans the frontend source outside
// `components/ui` and fails on:
// - `aria-expanded` written by hand: a disclosure is `Collapsible`,
//   `CollapsibleCard` or `DisclosureButton`;
// - a stacked bordered block (`rounded-lg border p-3|p-4` with `space-y-*`):
//   an inset section inside a card is `CardSection`;
// - a div styled as a card (`rounded-lg border bg-card`): a card is `Card`.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

/** Files that may set `aria-expanded`, with the reason. */
const EXPANDED_ALLOWED: Record<string, string> = {
  'csms/src/components/ExpandableJson.tsx': 'the log table JSON preview toggle of its row',
  'csms/src/components/SpeedDial.tsx': 'a menu button, not a disclosure',
  'csms/src/components/load-management/PanelTree.tsx': 'tree row expanders',
  'csms/src/components/load-management/CircuitStationTable.tsx': 'tree row expanders',
  'csms/src/components/layout/SiteLayout3D.tsx': 'the keyboard keys panel toggle on the 3D canvas',
  'csms/src/components/layout/designer/DesignerBrowser.tsx':
    'tree row expanders of the layout designer Browser',
  'csms/src/components/layout/designer/FoldingBar.tsx':
    'the button a folded designer bar opens with, not a disclosure',
  'csms/src/components/layout/designer/RibbonGroup.tsx':
    'a menu button of the layout designer ribbon, not a disclosure',
  'csms/src/components/layout/designer/SurfaceLookMenu.tsx':
    'a popover button on the layout designer toolbar, not a disclosure',
};

/** Files that may draw a bordered block or card by hand, with the reason. */
const BOX_ALLOWED: Record<string, string> = {
  'csms/src/components/layout/StationLayoutPopup.tsx': 'a floating popup on the layout canvas',
  'csms/src/components/layout/SessionLayoutPopup.tsx': 'a floating popup on the layout canvas',
  'csms/src/components/layout/LayoutLoadWindow.tsx': 'a floating window on the layout canvas',
  'csms/src/components/layout/ScreenMessageZoom.tsx': 'a floating zoom on the layout canvas',
  'csms/src/components/layout/designer/PdfPagePicker.tsx':
    'a floating page picker on the layout designer canvas',
  'csms/src/components/layout/designer/RibbonGroup.tsx':
    'a floating menu under the layout designer ribbon',
  'csms/src/components/layout/designer/SurfaceLookMenu.tsx':
    'a floating popover on the layout designer toolbar',
  'csms/src/components/dashboard/LoadManagementWidget.tsx': 'a load tile with a tone top border',
  'portal/src/components/account/AccountHomeCards.tsx': 'draggable rows of the home card order',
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

/** The checks a source fails, as `<check>:<line>`. */
export function disclosureBoxProblems(
  source: string,
  options: { allowExpanded: boolean; allowBox: boolean },
): string[] {
  const out: string[] = [];
  const line = (index: number): string => String(source.slice(0, index).split('\n').length);
  if (!options.allowExpanded) {
    for (const m of source.matchAll(/\baria-expanded=/g))
      out.push(`aria-expanded:${line(m.index)}`);
  }
  if (!options.allowBox) {
    for (const m of source.matchAll(/className=(?:"([^"]*)"|\{(?:cn\()?\s*['`]([^'`]*)['`])/g)) {
      const tokens = new Set((m[1] ?? m[2] ?? '').split(/\s+/));
      if (!tokens.has('rounded-lg') || !tokens.has('border')) continue;
      if (tokens.has('bg-card')) {
        out.push(`card-div:${line(m.index)}`);
      } else if (
        (tokens.has('p-3') || tokens.has('p-4')) &&
        [...tokens].some((token) => token.startsWith('space-y-'))
      ) {
        out.push(`inset-section:${line(m.index)}`);
      }
    }
  }
  return out;
}

const FILES = FRONTEND_SRC.flatMap((src) =>
  listSources(path.join(PACKAGES_DIR, src)).map((full) => path.relative(PACKAGES_DIR, full)),
);

function offenders(): string[] {
  const found: string[] = [];
  for (const file of FILES) {
    if (file.includes('/components/ui/')) continue;
    const source = readFileSync(path.join(PACKAGES_DIR, file), 'utf8');
    const problems = disclosureBoxProblems(source, {
      allowExpanded: EXPANDED_ALLOWED[file] != null,
      allowBox: BOX_ALLOWED[file] != null,
    });
    for (const problem of problems) found.push(`${file}:${problem}`);
  }
  return found.sort();
}

describe('disclosure and card section guard', () => {
  it('scans both apps', () => {
    expect(FILES).toContain('csms/src/components/ai/ToolSteps.tsx');
    expect(FILES).toContain('portal/src/components/PricingDisplay.tsx');
  });

  it('builds disclosures, inset sections and cards from the shared components', () => {
    expect(offenders()).toEqual([]);
  });

  it('detects a hand disclosure, an inset section and a card div', () => {
    const none = { allowExpanded: false, allowBox: false };
    expect(disclosureBoxProblems('<button aria-expanded={open} />', none)).toEqual([
      'aria-expanded:1',
    ]);
    expect(
      disclosureBoxProblems('<div className="space-y-4 rounded-lg border p-4" />', none),
    ).toEqual(['inset-section:1']);
    expect(
      disclosureBoxProblems("\n<div className={cn('rounded-lg border bg-card p-3', x)} />", none),
    ).toEqual(['card-div:2']);
    expect(disclosureBoxProblems('<div className="rounded-lg border p-4" />', none)).toEqual([]);
  });

  it('keeps each allowed file in use', () => {
    for (const [file, pattern] of [
      ...Object.keys(EXPANDED_ALLOWED).map((f) => [f, /aria-expanded=/] as const),
      ...Object.keys(BOX_ALLOWED).map((f) => [f, /rounded-lg/] as const),
    ]) {
      expect(FILES, `${file} no longer exists`).toContain(file);
      expect(readFileSync(path.join(PACKAGES_DIR, file), 'utf8')).toMatch(pattern);
    }
  });
});

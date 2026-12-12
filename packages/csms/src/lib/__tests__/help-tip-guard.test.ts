// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Field, column and value help is the shared `HelpTip` (`components/ui/help-tip.tsx`:
 * the info circle icon, focusable, its tooltip on hover and keyboard focus;
 * owner decision 2026-12-12: one help icon everywhere). `InfoTooltip`, hidden
 * below `lg` and hover only, stays for chart and dashboard widget titles. This
 * guard scans both apps and fails on:
 *
 * - an `InfoTooltip` import outside the chart and dashboard title places;
 * - an `InfoTooltip` imported under another name;
 * - a `Tooltip` whose first child is a hand-placed `Info` or `HelpCircle` icon.
 */

const CSMS_SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const PORTAL_SOURCES = import.meta.glob<string>(
  ['../../../../portal/src/**/*.tsx', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

/** Files that may show `InfoTooltip`: chart and dashboard widget titles. */
const INFO_TOOLTIP_PLACES = [
  /^csms\/components\/charts\//,
  /^csms\/components\/dashboard\//,
  /^csms\/pages\/Dashboard\.tsx$/,
  /^csms\/components\/ai\/insights\/ActiveInsightsWidget\.tsx$/,
  /^csms\/components\/ui\//,
];

function relative(path: string): string {
  const portal = path.indexOf('/portal/src/');
  if (portal !== -1) return `portal/${path.slice(portal + '/portal/src/'.length)}`;
  return `csms/${path.replace(/^(\.\.\/)+/, '')}`;
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** True when a `Tooltip` element starts its children with an `Info` or `HelpCircle` icon. */
export function handPlacedHelpIcon(source: string): boolean {
  const body = code(source);
  for (const m of body.matchAll(/<Tooltip\b/g)) {
    let depth = 0;
    let i = m.index + m[0].length;
    for (; i < body.length; i += 1) {
      const c = body[i];
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '>' && depth === 0) break;
    }
    if (body[i - 1] === '/') continue;
    if (/^\s*(?:<span\b[^>]*>\s*)?<(Info|HelpCircle)\b/.test(body.slice(i + 1))) return true;
  }
  return false;
}

const ALL = { ...CSMS_SOURCES, ...PORTAL_SOURCES };

describe('help tip guard', () => {
  it('scans both apps', () => {
    const files = Object.keys(ALL).map(relative);
    expect(files).toContain('csms/components/ui/help-tip.tsx');
    expect(files.some((f) => f.startsWith('portal/'))).toBe(true);
  });

  it('imports InfoTooltip only for chart and dashboard widget titles', () => {
    const found = Object.entries(ALL)
      .filter(([, source]) => /from '@\/components\/ui\/info-tooltip'/.test(code(source)))
      .map(([path]) => relative(path))
      .filter((file) => !INFO_TOOLTIP_PLACES.some((re) => re.test(file)));
    expect(found).toEqual([]);
  });

  it('never renames InfoTooltip on import', () => {
    const found = Object.entries(ALL)
      .filter(([, source]) => /\bInfoTooltip as\b/.test(code(source)))
      .map(([path]) => relative(path));
    expect(found).toEqual([]);
  });

  it('draws help icons through HelpTip, not a Tooltip around a hand-placed icon', () => {
    const found = Object.entries(ALL)
      .filter(([path]) => !relative(path).includes('/components/ui/'))
      .filter(([, source]) => handPlacedHelpIcon(source))
      .map(([path]) => relative(path));
    expect(found).toEqual([]);
  });

  it('detects a hand-placed help icon', () => {
    expect(
      handPlacedHelpIcon('<Tooltip content={x}>\n  <Info className="h-3 w-3" />\n</Tooltip>'),
    ).toBe(true);
    expect(handPlacedHelpIcon('<Tooltip content={() => <b>x</b>}><HelpCircle /></Tooltip>')).toBe(
      true,
    );
    expect(
      handPlacedHelpIcon('<Tooltip content={x}><span tabIndex={0}><Info /></span></Tooltip>'),
    ).toBe(true);
    expect(handPlacedHelpIcon('<Tooltip content={x}><Button>Go</Button></Tooltip>')).toBe(false);
  });
});

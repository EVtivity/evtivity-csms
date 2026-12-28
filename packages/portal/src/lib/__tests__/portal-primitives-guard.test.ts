// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Portal primitives (UI consolidation batch 14) outside `components/ui` and
 * `components/cancel-button.tsx`: no raw `<table>` (`Table`), no raw `<button>`
 * (`Button`, a named button, `RoundIconButton`, `ColorSwatch` or `PressArea`), no raw
 * `<input>`, `<select>` or `<textarea>` (`Input`, `FileInput`, `Select`, `Textarea`),
 * no hand-built Cancel (`CancelButton`) or Remove button (`RemoveButton`), no bordered switch row (`SettingToggleRow`), and no hand
 * listed time zones or distance units (`TimezoneSelect`, `DistanceUnitSelect`).
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Labels of an on and off button pair (Add to and Remove from Favorites), not a removal. */
const TOGGLE_LABELS = new Set(['favorites.removeFromFavorites']);

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

export function portalPrimitiveProblems(source: string): string[] {
  const out: string[] = [];
  const line = (index: number): string => String(source.slice(0, index).split('\n').length);
  for (const m of source.matchAll(/<table\b/g)) out.push(`raw-table:${line(m.index)}`);
  for (const m of source.matchAll(/<(button|input|select|textarea)(?=[\s>/])/g)) {
    out.push(`raw-${m[1] ?? ''}:${line(m.index)}`);
  }
  for (const m of source.matchAll(/>\s*\{t\('([\w.]*(?:remove|delete)\w*)'\)\}\s*<\/Button>/gi)) {
    if (!TOGGLE_LABELS.has(m[1] ?? '')) out.push(`hand-remove:${line(m.index)}`);
  }
  for (const m of source.matchAll(/>\s*\{t\('common\.cancel'\)\}\s*<\/Button>/g)) {
    out.push(`hand-cancel:${line(m.index)}`);
  }
  const toggleRow =
    /rounded-md border p-3[^"]*"[^>]*>(?:(?!<\/div>\s*<\/div>)[\s\S]){0,600}?<Toggle\b/g;
  for (const m of source.matchAll(toggleRow)) out.push(`toggle-row:${line(m.index)}`);
  for (const m of source.matchAll(/timezoneOptions\([^)]*\)\.map|<option value="(?:miles|km)"/g)) {
    out.push(`unit-or-zone-list:${line(m.index)}`);
  }
  return out;
}

describe('portal primitives guard', () => {
  it('scans the portal sources', () => {
    expect(Object.keys(SOURCES).map(relative)).toContain('components/ui/table.tsx');
  });

  it('uses the shared controls, Table, CancelButton and RemoveButton', () => {
    const found: string[] = [];
    for (const [path, source] of Object.entries(SOURCES)) {
      const file = relative(path);
      if (file.startsWith('components/ui/') || file === 'components/cancel-button.tsx') continue;
      for (const problem of portalPrimitiveProblems(source)) found.push(`${file}:${problem}`);
    }
    expect(found).toEqual([]);
  });

  it('detects raw controls and a hand-built Remove', () => {
    expect(portalPrimitiveProblems('<button\n  type="button"\n>')).toEqual(['raw-button:1']);
    expect(portalPrimitiveProblems('<p />\n<input type="file" />')).toEqual(['raw-input:2']);
    expect(portalPrimitiveProblems('<select>')).toEqual(['raw-select:1']);
    expect(portalPrimitiveProblems('<textarea />')).toEqual(['raw-textarea:1']);
    expect(portalPrimitiveProblems('<PressArea onClick={open}><FileInput /></PressArea>')).toEqual(
      [],
    );
    expect(
      portalPrimitiveProblems("<Button onClick={ask}>\n  {t('account.avatarRemove')}\n</Button>"),
    ).toEqual(['hand-remove:1']);
    expect(portalPrimitiveProblems("<RemoveButton label={t('passkeys.remove')} />")).toEqual([]);
  });

  it('detects a raw table and a hand-built Cancel', () => {
    expect(portalPrimitiveProblems('<table className="w-full">')).toEqual(['raw-table:1']);
    expect(
      portalPrimitiveProblems(
        '<Button variant="outline" onClick={close}>\n  {t(\'common.cancel\')}\n</Button>',
      ),
    ).toEqual(['hand-cancel:1']);
    expect(portalPrimitiveProblems('<CancelButton onClick={close} />')).toEqual([]);
    expect(
      portalPrimitiveProblems(
        '<div className="flex items-center justify-between gap-3 rounded-md border p-3">\n<p>A</p>\n<Toggle checked />\n</div>',
      ),
    ).toEqual(['toggle-row:1']);
    expect(portalPrimitiveProblems('{timezoneOptions(language, value).map((o) => o)}')).toEqual([
      'unit-or-zone-list:1',
    ]);
    expect(portalPrimitiveProblems('<option value="km">km</option>')).toEqual([
      'unit-or-zone-list:1',
    ]);
  });
});

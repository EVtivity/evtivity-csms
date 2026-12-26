// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The layout of v0.1.56 (sites.layout_settings, station_layout_positions,
// station_unit_board_positions) is read once, by the conversion of the update
// (lib/site-layout-conversion.ts), and by nothing else. P3: sites.site_type and
// charger_placement have one writer, setSiteType in lib/station-layout.ts
// (the conversion sets them too, once).

const PACKAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const SKIP_DIRS = new Set([
  '__tests__',
  '__integration__',
  'dist',
  'generated',
  'migrations',
  'node_modules',
]);

const CONVERSION = 'database/src/lib/site-layout-conversion.ts';

const OLD_LAYOUT =
  /\blayout_settings\b|\bstation_layout_positions\b|\bstation_unit_board_positions\b|\bstationLayoutPositions\b|\bstationUnitBoardPositions\b|\bsites\.layoutSettings\b(?!\.)/;

const TYPE_WRITE =
  /\.set\(\{[^}]*\b(?:siteType|chargerPlacement)\b|\b(?:site_type|charger_placement)\s*=\s*\$/;
const TYPE_WRITERS = new Set(['database/src/lib/station-layout.ts', CONVERSION]);

const code = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...sourceFiles(join(dir, entry.name)));
    } else if (/\.(?:ts|tsx|mts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function filesNaming(pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const pkg of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    let files: string[];
    try {
      files = sourceFiles(join(PACKAGES_DIR, pkg.name, 'src'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    for (const file of files) {
      if (pattern.test(code(readFileSync(file, 'utf8')))) {
        hits.push(relative(PACKAGES_DIR, file).split(sep).join('/'));
      }
    }
  }
  return hits;
}

describe('station layout guard', () => {
  it('reads the layout of earlier releases only in the conversion', () => {
    expect(filesNaming(OLD_LAYOUT)).toEqual([CONVERSION]);
  });

  it('writes the site type only through its writer', () => {
    expect(filesNaming(TYPE_WRITE).filter((f) => !TYPE_WRITERS.has(f))).toEqual([]);
  });

  it('finds what it looks for', () => {
    expect(OLD_LAYOUT.test('SELECT layout_settings FROM sites')).toBe(true);
    expect(OLD_LAYOUT.test('select({ l: sites.layoutSettings })')).toBe(true);
    expect(TYPE_WRITE.test("tx.update(sites).set({ siteType: 'depot' })")).toBe(true);
    expect(TYPE_WRITE.test('UPDATE sites SET site_type = ${t}')).toBe(true);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// site_layout_designs and site_layout_floor_plans have one writer,
// packages/database/src/lib/site-layout-design.ts, which checks the revision
// and the design on every save.

const PACKAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const SKIP_DIRS = new Set(['__tests__', '__integration__', 'dist', 'generated', 'node_modules']);

const ALLOWED = /^database\/src\/lib\/site-layout-design\.ts$/;

const WRITE_PATTERNS: RegExp[] = [
  /\.(?:insert|update|delete)\(\s*siteLayoutDesigns\s*\)/g,
  /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?site_layout_designs"?/gi,
  /\.(?:insert|update|delete)\(\s*siteLayoutFloorPlans\s*\)/g,
  /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?site_layout_floor_plans"?/gi,
];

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

function findWrites(): string[] {
  const violations: string[] = [];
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
      const rel = relative(PACKAGES_DIR, file).split(sep).join('/');
      if (ALLOWED.test(rel)) continue;
      const text = readFileSync(file, 'utf8');
      for (const pattern of WRITE_PATTERNS) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text)) != null) {
          const line = text.slice(0, match.index).split('\n').length;
          violations.push(`${rel}:${String(line)}`);
        }
      }
    }
  }
  return violations;
}

function hits(text: string): number {
  return WRITE_PATTERNS.filter((p) => {
    p.lastIndex = 0;
    return p.test(text);
  }).length;
}

describe('site layout design writer guard', () => {
  it('writes site_layout_designs and site_layout_floor_plans only in lib/site-layout-design.ts', () => {
    expect(findWrites()).toEqual([]);
  });

  it('finds every kind of write outside the module', () => {
    for (const text of [
      'await tx.insert(siteLayoutDesigns).values({});',
      'await tx.update(siteLayoutDesigns).set({ revision: 2 });',
      'await tx.delete(siteLayoutDesigns).where(x);',
      'INSERT INTO site_layout_designs (site_id) VALUES ($1)',
      'UPDATE "site_layout_designs" SET revision = 2',
      'DELETE FROM site_layout_designs WHERE site_id = $1',
      'await tx.insert(siteLayoutFloorPlans).values({});',
      'await tx.update(siteLayoutFloorPlans).set({});',
      'await tx.delete( siteLayoutFloorPlans ).where(x);',
      'insert into site_layout_floor_plans (id) values ($1)',
      'UPDATE site_layout_floor_plans SET file_name = $1',
      'DELETE FROM "site_layout_floor_plans"',
    ]) {
      expect(hits(text), text).toBeGreaterThan(0);
    }
  });

  it('does not flag reads', () => {
    expect(hits('await db.select().from(siteLayoutDesigns);')).toBe(0);
    expect(hits('SELECT * FROM site_layout_floor_plans')).toBe(0);
  });
});

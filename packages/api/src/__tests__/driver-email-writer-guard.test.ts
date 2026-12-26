// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// A driver's email address and its state change in one place,
// packages/api/src/services/driver-email.service.ts, which also ends the links sent to the
// address before. A second writer would leave such a link open.

const PACKAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SKIP_DIRS = new Set(['__tests__', '__integration__', 'dist', 'generated', 'node_modules']);
const WRITER = 'api/src/services/driver-email.service.ts';

const COLUMN = '(?:email|pendingEmail|emailVerified|emailSetByOperator)';
const SQL_COLUMN = '(?:email|pending_email|email_verified|email_set_by_operator)';

/** Creating a driver sets the address too: a new driver has no earlier links. */
function writes(text: string): number[] {
  const found: number[] = [];
  const add = (re: RegExp): void => {
    for (const m of text.matchAll(re)) found.push(m.index);
  };
  // `.update(drivers).set({ ... email ... })`, up to its where.
  for (const m of text.matchAll(/\.update\(drivers\)\s*\.set\(([\s\S]*?)\)\s*\.where\(/g)) {
    const set = m[1] ?? '';
    if (new RegExp(`(?:^|[{,\\s])${COLUMN}\\s*[:,}]`).test(set)) found.push(m.index);
  }
  // A field map filled before the update.
  if (/\.update\(drivers\)/.test(text)) {
    add(new RegExp(`\\[['"]${COLUMN}['"]\\]\\s*=(?!=)`, 'g'));
    add(new RegExp(`\\bfields\\.${COLUMN}\\s*=(?!=)`, 'g'));
  }
  add(new RegExp(`UPDATE\\s+"?drivers"?\\s+SET\\b[^;\`]*?\\b${SQL_COLUMN}"?\\s*=(?!=)`, 'gi'));
  // The links are stored by the same file.
  for (const m of text.matchAll(/insert\(userTokens\)\s*\.values\(\{([\s\S]*?)\}\)/g)) {
    if (/\bdriverId\b/.test(m[1] ?? '')) found.push(m.index);
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...sourceFiles(join(dir, entry.name)));
    } else if (/\.(?:ts|mts)$/.test(entry.name)) out.push(join(dir, entry.name));
  }
  return out;
}

describe('driver email writer guard', () => {
  it('writes the email address of a driver and its links only in the email service', () => {
    const violations: string[] = [];
    let writerFound = false;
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
        const text = readFileSync(file, 'utf8');
        const hits = writes(text);
        if (rel === WRITER) writerFound = hits.length > 0;
        else {
          for (const at of hits) {
            violations.push(`${rel}:${String(text.slice(0, at).split('\n').length)}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
    expect(writerFound).toBe(true);
  });

  it('catches each way to write it, and no read', () => {
    for (const sample of [
      'await tx.update(drivers).set({ passwordHash, emailVerified: true }).where(x)',
      'await tx.update(drivers).set({ email }).where(x)',
      "fields['email'] = email; await tx.update(drivers).set(fields).where(x)",
      'sql`UPDATE drivers SET first_name = $1, email = $2 WHERE id = $3`',
      'await tx.insert(userTokens).values({ driverId, tokenHash })',
    ]) {
      expect(writes(sample).length, sample).toBeGreaterThan(0);
    }
    for (const sample of [
      'await db.update(drivers).set({ phone }).where(eq(drivers.id, id)).returning({ email: drivers.email })',
      'await db.insert(userTokens).values({ userId, tokenHash })',
      'SELECT email FROM drivers WHERE email = $1',
    ]) {
      expect(writes(sample), sample).toEqual([]);
    }
  });
});

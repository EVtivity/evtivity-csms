// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// charging_sessions.boot_check_at and boot_available_at have one code writer,
// packages/ocpp/src/server/session-lifecycle/boot-lost-sessions.ts: the boot
// mark, the wait start on an Available report, the clear on a running status,
// and the sweep claim that clears both with the PowerLoss end request. The only
// other writer is the database trigger charging_sessions_clear_boot_check (0492),
// which clears both on every session end. Any other write could end a session
// twice or keep a lost one active.

const PACKAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const SKIP_DIRS = new Set(['__tests__', '__integration__', 'dist', 'generated', 'node_modules']);

const ALLOWED = new Set([
  'ocpp/src/server/session-lifecycle/boot-lost-sessions.ts',
  'database/src/schema/charging.ts',
]);

const WRITE_PATTERNS: RegExp[] = [
  /\bboot_check_at\s*=(?!=)/g,
  /\bbootCheckAt\s*:/g,
  /\bboot_available_at\s*=(?!=)/g,
  /\bbootAvailableAt\s*:/g,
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

function writesIn(text: string): number[] {
  const lines: number[] = [];
  for (const pattern of WRITE_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) != null) {
      lines.push(text.slice(0, match.index).split('\n').length);
    }
  }
  return lines;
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
      if (ALLOWED.has(rel)) continue;
      for (const line of writesIn(readFileSync(file, 'utf8'))) {
        violations.push(`${rel}:${String(line)}`);
      }
    }
  }
  return violations;
}

describe('boot check writer guard', () => {
  it('writes the boot marks only in boot-lost-sessions.ts', () => {
    expect(findWrites()).toEqual([]);
  });

  it('the allowed writer holds the writes', () => {
    const text = readFileSync(
      join(PACKAGES_DIR, 'ocpp/src/server/session-lifecycle/boot-lost-sessions.ts'),
      'utf8',
    );
    expect(writesIn(text).length).toBeGreaterThanOrEqual(8);
  });

  it('finds a raw SQL and a Drizzle write, and not a read', () => {
    expect(writesIn('UPDATE charging_sessions SET boot_check_at = now()')).toHaveLength(1);
    expect(writesIn('db.update(chargingSessions).set({ bootCheckAt: null })')).toHaveLength(1);
    expect(writesIn('WHERE te.created_at >= cs.boot_check_at')).toHaveLength(0);
    expect(writesIn('WHERE boot_check_at IS NOT NULL')).toHaveLength(0);
    expect(writesIn('SET boot_available_at = now()')).toHaveLength(1);
    expect(writesIn('db.update(chargingSessions).set({ bootAvailableAt: null })')).toHaveLength(1);
    expect(writesIn('AND cs.boot_available_at <= now()')).toHaveLength(0);
  });
});

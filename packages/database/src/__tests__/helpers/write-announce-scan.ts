// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Per write path checks of the refresh notice guards: within each top-level
// function, every statement that writes a watched table needs its own notice.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGES = fileURLToPath(new URL('../../../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '__tests__', '__integration__', 'migrations']);

/** Every runtime .ts source of the packages, by path relative to packages/. */
export function packageSources(exempt: ReadonlySet<string>): Array<{ rel: string; text: string }> {
  const out: Array<{ rel: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!path.endsWith('.ts') || path.endsWith('.test.ts')) continue;
      const rel = path.slice(PACKAGES.length);
      if (!exempt.has(rel)) out.push({ rel, text: readFileSync(path, 'utf8') });
    }
  };
  for (const pkg of readdirSync(PACKAGES)) {
    const src = join(PACKAGES, pkg, 'src');
    try {
      if (statSync(src).isDirectory()) walk(src);
    } catch {
      // fail-open: a package without a src folder writes nothing
    }
  }
  return out;
}

const TOP_LEVEL_START =
  /^(?:export )?(?:async )?function \w+|^(?:export )?const \w+ = (?:async )?\(/;

/** The top-level functions of a file: name and source text. */
function topLevelFunctions(text: string): Array<{ name: string; body: string }> {
  const lines = text.split('\n');
  const out: Array<{ name: string; body: string }> = [];
  let current: { name: string; lines: string[] } | null = null;
  for (const line of lines) {
    if (TOP_LEVEL_START.test(line)) {
      if (current != null) out.push({ name: current.name, body: current.lines.join('\n') });
      current = { name: line.trim().slice(0, 80), lines: [] };
    }
    current?.lines.push(line);
  }
  if (current != null) out.push({ name: current.name, body: current.lines.join('\n') });
  return out;
}

/**
 * The functions whose write statements outnumber their notices: one entry per
 * function, `file: function (writes w, notices n)`.
 */
export function unannouncedWrites(
  files: ReadonlyArray<{ rel: string; text: string }>,
  write: RegExp,
  notice: string,
): string[] {
  const found: string[] = [];
  for (const file of files) {
    if (!write.test(file.text)) continue;
    for (const fn of topLevelFunctions(file.text)) {
      const writes = fn.body.split(';').filter((statement) => write.test(statement)).length;
      if (writes === 0) continue;
      const notices = fn.body.split(notice).length - 1;
      if (notices < writes) {
        found.push(
          `${file.rel}: ${fn.name} (writes ${String(writes)}, notices ${String(notices)})`,
        );
      }
    }
  }
  return found;
}

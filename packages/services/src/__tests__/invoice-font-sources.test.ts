// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every bundled invoice font file matches the SHA-256 that SOURCES.md records
// for it (security review PL-I3, OO-I4): a replaced or added file fails here
// before fontkit parses it in the API and the worker.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const FONTS_DIR = path.resolve(import.meta.dirname, '../../assets/fonts');

/** `## Noto Sans` names the folder `noto-sans`. */
function folderOf(heading: string): string {
  return heading.trim().toLowerCase().replace(/\s+/g, '-');
}

/** The recorded hash per `<folder>/<file>`, from the table under each heading. */
function recordedHashes(markdown: string): Map<string, string> {
  const hashes = new Map<string, string>();
  let folder: string | null = null;
  for (const line of markdown.split('\n')) {
    const heading = /^## (.+)$/.exec(line);
    if (heading?.[1] != null) {
      folder = folderOf(heading[1]);
      continue;
    }
    const row = /^\|\s*`([^`]+)`\s*\|\s*`([0-9a-f]{64})`\s*\|/.exec(line);
    if (row?.[1] != null && row[2] != null && folder != null) {
      hashes.set(`${folder}/${row[1]}`, row[2]);
    }
  }
  return hashes;
}

function shippedFiles(): string[] {
  const out: string[] = [];
  for (const folder of readdirSync(FONTS_DIR).sort()) {
    const dir = path.join(FONTS_DIR, folder);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir).sort()) out.push(`${folder}/${name}`);
  }
  return out;
}

function sha256(file: string): string {
  return createHash('sha256')
    .update(readFileSync(path.join(FONTS_DIR, file)))
    .digest('hex');
}

describe('invoice font sources', () => {
  const recorded = recordedHashes(readFileSync(path.join(FONTS_DIR, 'SOURCES.md'), 'utf8'));
  const files = shippedFiles();

  it('lists every shipped file and every file matches its SHA-256', () => {
    expect(files.filter((f) => f.endsWith('.ttf'))).toHaveLength(32);
    const problems = files.flatMap((file) => {
      const expected = recorded.get(file);
      if (expected == null) return [`${file}: no SOURCES.md row`];
      return sha256(file) === expected ? [] : [`${file}: SHA-256 differs from SOURCES.md`];
    });
    expect(problems).toEqual([]);
  });

  it('records no file that is not shipped', () => {
    expect([...recorded.keys()].filter((file) => !files.includes(file))).toEqual([]);
  });

  it('reads a row under its heading and refuses a changed hash', () => {
    const table = recordedHashes(
      `## Noto Sans\n\n| File | SHA-256 |\n| --- | --- |\n| \`A.ttf\` | \`${'a'.repeat(64)}\` |\n`,
    );
    expect(table.get('noto-sans/A.ttf')).toBe('a'.repeat(64));
    expect(table.get('noto-sans/A.ttf')).not.toBe('b'.repeat(64));
  });
});

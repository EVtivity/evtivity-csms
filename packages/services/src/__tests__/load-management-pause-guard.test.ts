// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard (issue 76, safety spec of the pause fix): a pause record is built only
// by the pause decision (`decidePauses` through `pauseRecords`) and parsed only
// by the record parser; whether a pause holds 15 minutes (`AppliedPause.held`)
// is read only by `pauseMayLift`. A boot removes pause records in the state
// module, the one other writer.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');
const SCAN = join(ROOT, 'packages/services/src/__tests__/helpers/load-limit-scan.ts');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '__tests__', '__integration__'].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

function allSources(): string[] {
  return readdirSync(join(ROOT, 'packages')).flatMap((pkg) => {
    try {
      return sourceFiles(join(ROOT, 'packages', pkg, 'src'));
    } catch {
      // fail-open: a package without a src folder holds no source to scan
      return [];
    }
  });
}

/** Files whose source text matches `pattern`, repo relative. */
function filesMatching(pattern: RegExp): string[] {
  return allSources()
    .filter((path) => pattern.test(readFileSync(path, 'utf8')))
    .map((path) => relative(ROOT, path).split('\\').join('/'))
    .sort();
}

describe('pause records (issue 76 guard)', () => {
  it('reads whether a pause holds only in pauseMayLift', { timeout: 30_000 }, () => {
    const out = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        SCAN,
        JSON.stringify({
          root: ROOT,
          scan: 'valueReads',
          recordTypes: ['AppliedPause'],
          owners: [],
          valueFields: ['held'],
        }),
      ],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    const reads = JSON.parse(out) as string[];
    expect(reads.map((r) => r.split(' ')[0])).toEqual([
      'packages/load-rules/src/load-management-rules.ts#pauseMayLift',
    ]);
  });

  it('builds a pause record only in the pause decision and the record parser', () => {
    // A pause record is the only object with a `pausedAtMs` key.
    expect(filesMatching(/\bpausedAtMs\s*:/)).toEqual([
      'packages/load-rules/src/load-limit-records.ts',
      'packages/load-rules/src/load-management-rules.ts',
    ]);
    // Its hold is set only where a new pause is stamped.
    const rules = readFileSync(
      join(ROOT, 'packages/load-rules/src/load-management-rules.ts'),
      'utf8',
    );
    expect(rules.match(/\bheld: inForce\(/g)?.length).toBe(1);
    // A plan record (LM-L1) is stamped only where the plan zeros are recorded.
    expect(rules.match(/\bplan: true,/g)?.length).toBe(1);
    const plan = rules.indexOf('plan: true,');
    expect(rules.lastIndexOf('export function withPlanZeroRecords(', plan)).toBeGreaterThan(
      rules.lastIndexOf('export ', plan - 1) - 1,
    );
    const stamp = rules.indexOf('held: inForce(');
    expect(rules.lastIndexOf('export function pauseRecords(', stamp)).toBeGreaterThan(
      rules.lastIndexOf('export ', stamp - 1) - 1,
    );
  });

  it('removes pause records outside the cycle only on a boot, in the state module', () => {
    expect(filesMatching(/\['pauses'\]/)).toEqual([
      'packages/database/src/lib/load-management-state.ts',
      'packages/load-rules/src/load-limit-records.ts',
    ]);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard: what a station might enforce has one rule, `mightEnforceKw` (and its
// EVSE and draw bound twins) in load-limit-might.ts, beside the other load-limit
// record modules. This test parses the
// source of every package and fails when code elsewhere reads a limit record
// (`mightKw`, `sentKw`, a record's `limit.state` or `limit.commandId`, the
// transition functions), reads a stored entry's raw `allocatedKw` as a limit,
// or names a field of the earlier derived model, so no consumer can count a
// station another way.

import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

// The scans run in a child process: coverage instrumentation of the TypeScript
// compiler makes them several times slower inside the test worker.
const SCAN = join(ROOT, 'packages/services/src/__tests__/helpers/load-limit-scan.ts');
function runScan(request: Record<string, unknown>): unknown {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', SCAN, JSON.stringify({ root: ROOT, ...request })],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(out) as unknown;
}

/** The state model, its service rule and its database writer. */
const RECORD_OWNERS = new Set([
  'packages/load-rules/src/load-limit-state.ts',
  'packages/load-rules/src/load-limit-backoff.ts',
  'packages/load-rules/src/load-limit-clears.ts',
  'packages/load-rules/src/load-limit-credit.ts',
  'packages/load-rules/src/load-limit-evse-records.ts',
  'packages/load-rules/src/load-limit-failures.ts',
  'packages/load-rules/src/load-limit-might.ts',
  'packages/load-rules/src/load-limit-records.ts',
  'packages/load-rules/src/load-limit-reservations.ts',
  'packages/load-rules/src/load-limit-sends.ts',
  'packages/load-rules/src/load-limit-views.ts',
  'packages/database/src/lib/load-management-state.ts',
]);

/** Reading or moving a limit record. */
const RECORD_NAMES = new Set([
  'mightKw',
  'sentKw',
  'limit.state',
  'limit.commandId',
  'limit.reading',
  'limit.acceptedAtMs',
  'priorLimitKw',
  'limitMightKw',
  'limitTransition',
  'retiredEvses',
]);

/**
 * A stored entry's allocation read from the raw row (`entry['allocatedKw']`):
 * the allocation of the last cycle says nothing about what the station holds.
 */
const RAW_ENTRY_NAMES = new Set(['allocatedKw']);

/** Fields of the derived model the state records replaced. */
const REMOVED_NAMES = new Set([
  'confirmedKw',
  'unconfirmedKw',
  'unconfirmed',
  'limitPending',
  'creditUntil',
  'awaitingReply',
  'sentCommandId',
  'sentLimit',
  'sentUnit',
  'enforcedLimitKw',
  'sendLostEntry',
  // Removed with the narrowing to five states (2026-11-30).
  'creditTransition',
  'creditClearResolves',
  'profiledLimit',
  'clearRefusals',
  'clearRetryAfterMs',
  'heldUntilSessionsEnd',
  'lostDefaultWindow',
  'keptEvseDefaultsKw',
  'withoutUnknownCredits',
]);

interface NameUse {
  name: string;
  line: number;
}

// Parsed once for both checks: every package's source, the uses of the tracked names.
let parsed: Array<{ rel: string; uses: NameUse[]; raw: NameUse[] }> | null = null;
function parsedFiles(): Array<{ rel: string; uses: NameUse[]; raw: NameUse[] }> {
  parsed ??= runScan({
    scan: 'names',
    names: [...RECORD_NAMES, ...REMOVED_NAMES],
    rawNames: [...RAW_ENTRY_NAMES],
  }) as Array<{ rel: string; uses: NameUse[]; raw: NameUse[] }>;
  return parsed;
}

/**
 * Names of the removed model that another feature uses for something else: the
 * dynamic QR changes mark a change without an answer as `unconfirmed`.
 */
const OTHER_FEATURES: ReadonlyArray<{ name: string; path: RegExp }> = [
  {
    name: 'unconfirmed',
    path: /web-?payment|WebPayments|SiteDynamicQrPanel|database\/src\/schema\/payments\.ts$/,
  },
];

describe('load management limit records', () => {
  it('scans the source of the packages', { timeout: 30_000 }, () => {
    const files = parsedFiles().map((f) => f.rel);
    expect(files.some((f) => f.endsWith('load-limit-might.ts'))).toBe(true);
    expect(files.length).toBeGreaterThan(500);
  });

  it(
    'are read and moved only by the state model, its rule and its writer',
    { timeout: 30_000 },
    () => {
      const offenders: string[] = [];
      for (const { rel, uses, raw } of parsedFiles()) {
        if (RECORD_OWNERS.has(rel)) continue;
        for (const use of uses) {
          if (RECORD_NAMES.has(use.name)) offenders.push(`${rel}:${String(use.line)} ${use.name}`);
        }
        for (const use of raw) {
          if (RAW_ENTRY_NAMES.has(use.name)) {
            offenders.push(`${rel}:${String(use.line)} ['${use.name}']`);
          }
        }
      }
      expect(offenders).toEqual([]);
    },
  );

  it('leave no field of the earlier derived model in the source', { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    for (const { rel, uses } of parsedFiles()) {
      for (const use of uses) {
        if (OTHER_FEATURES.some((o) => o.name === use.name && o.path.test(rel))) continue;
        if (REMOVED_NAMES.has(use.name)) offenders.push(`${rel}:${String(use.line)} ${use.name}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

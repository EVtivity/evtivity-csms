// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard: every load management decision (rules R1 to R11) lives in one pure
// module, load-management-rules.ts of @evtivity/load-rules. The modules here and
// in that package are scanned together. Every other load management module reads
// inputs, sends commands or stores records. This test fails on a decision
// module that comes back, an unlisted load management module, a function of the
// rules module defined again elsewhere, a decision-named function outside the
// listed ones, and an impure import in the rules module.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SERVICES_SRC = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const RULES_SRC = resolve(SERVICES_SRC, '../../load-rules/src');
const RULES = 'load-management-rules.ts';
// Each module name is unique across the two folders; the file lives in one of them.
const at = (file: string): string =>
  existsSync(join(RULES_SRC, file)) ? join(RULES_SRC, file) : join(SERVICES_SRC, file);

/** The decision modules merged into the rules module. */
const MERGED = [
  'load-management-allocation.ts',
  'load-management-allowances.ts',
  'load-management-credit-split.ts',
  'load-management-evse-defaults.ts',
  'load-management-minimum-fit.ts',
  'load-management-phase-selection.ts',
  'load-management-phases.ts',
  'load-management-unbound-breach.ts',
  'load-management-unit-boxes.ts',
  'load-management-unproven-pauses.ts',
  'evse-limits.ts',
];

/** Every other load management module and why it decides nothing. */
const MODULES: Record<string, string> = {
  'load-management.service.ts': 'the cycle: reads the sources, stores the records, sends',
  'load-management-model.ts': 'types and constants',
  'load-management-site-status.ts': 'reads stations, sessions, readings and settings',
  'load-management-hierarchy.ts': 'reads the tree',
  'load-management-energy-assets.ts': 'reads batteries, solar and local generation onto the tree',
  'load-management-site-allocation.ts': 'reads the stored limits, then allocateZone',
  'load-management-zone.ts': 'who decides about the sessions of a station (LCD-84)',
  'load-management-allocate.ts': 'calls the rules in order on the inputs read (allocateZone)',
  'load-management-send.ts': 'the send pipeline: publishes in the order the rules give',
  'load-management-session-stops.ts': 'sends the session ends the rules choose',
  'load-management-credit-refresh.ts': 'resends credit profiles through the send pipeline',
  'load-management-profiles.ts': 'builds OCPP profiles and ids',
  'load-management-rate-units.ts': 'reads the units a station reports and proved',
  'load-management-foreign-profiles.ts': 'reads profiles of other senders',
  'load-management-plan-bridge.ts': 'reads and clears depot plan profiles',
  'load-management-held-alert.ts': 'stores and alerts the recorded breach',
  'load-management-health.ts': 'stores the site health snapshot after the send, decides nothing',
  'evse-limit-profiles.ts': 'builds EVSE profiles and parses their records',
  // The state model: one transition function and one counting rule over the
  // stored records (the rule file's "State reads"), guarded by load-limit-guard.
  'load-limit-backoff.ts': 'state model: the refusal backoff of a record',
  'load-limit-clears.ts': 'state model: records of clears',
  'load-limit-credit.ts': 'state model: the credit record',
  'load-limit-evse-records.ts': 'state model: EVSE records',
  'load-limit-failures.ts': 'state model: records after a failed send or a config save',
  'load-limit-might.ts': 'state model: what a station may enforce',
  'load-limit-records.ts': 'state model: the entry types and their parsing',
  'load-limit-reservations.ts': 'state model: which records are not in force',
  'load-limit-sends.ts': 'state model: records of a send',
  'load-limit-views.ts': 'state model: read views of the records',
  'load-limit-state.ts': 'state model: the limit record, its transitions and backoff',
};

/** Decision-named functions outside the rules module, each with why it is not a decision. */
const ALLOWED_NAMES: Record<string, string> = {
  'load-management-site-allocation.ts#allocateSite': 'allocateZone with the depot planner',
  'load-management-allocate.ts#allocateZone': 'calls the rules in order on the inputs read',
  'load-management-site-allocation.ts#computeSiteAllocation': 'reads the inputs, then allocateSite',
  'load-management-session-stops.ts#endPausedSessions': 'records and sends the chosen ends',
  'load-limit-backoff.ts#retryStationIds': 'state model: records not in force and out of backoff',
  'load-limit-backoff.ts#retryHeldForCredit': 'state model: a credit record waiting on its clear',
  'load-limit-state.ts#cutAwaitsFollowReading':
    'state model: whether a lowered limit still waits for the reading that proves it',
  'load-limit-state.ts#cutUnansweredOver':
    'state model: whether a lowered limit went unanswered too long',
};

const DECISION_NAME =
  /^(?:export\s+)?(?:async\s+)?function\s+((?:compute|allocate|choose|decide|pause|resume|share|split|cut|reduce|fit|floor|idle|retry|select|hold|stop|end|within|below|lowers)\w*)/gm;

const lmModules = (): string[] =>
  [...readdirSync(SERVICES_SRC), ...readdirSync(RULES_SRC)].filter(
    (f) =>
      f.endsWith('.ts') &&
      (f.startsWith('load-management') ||
        f.startsWith('load-limit-') ||
        f === 'evse-limit-profiles.ts'),
  );

describe('load management decisions live in the rules module', () => {
  it('keeps the merged decision modules deleted', () => {
    for (const file of MERGED) {
      expect(existsSync(join(SERVICES_SRC, file)), file).toBe(false);
      expect(existsSync(join(RULES_SRC, file)), file).toBe(false);
    }
  });

  it('lists every load management module with its role', () => {
    const unlisted = lmModules().filter((f) => f !== RULES && MODULES[f] == null);
    expect(unlisted).toEqual([]);
    const gone = Object.keys(MODULES).filter((f) => !existsSync(at(f)));
    expect(gone).toEqual([]);
  });

  it('defines no function of the rules module again elsewhere', () => {
    const rules = readFileSync(at(RULES), 'utf8');
    const names = new Set(
      [...rules.matchAll(/^export\s+(?:async\s+)?function\s+(\w+)/gm)].map((m) => m[1]),
    );
    const again: string[] = [];
    for (const file of lmModules().filter((f) => f !== RULES)) {
      const text = readFileSync(at(file), 'utf8');
      for (const m of text.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm)) {
        if (names.has(m[1])) again.push(`${file}#${String(m[1])}`);
      }
    }
    expect(again).toEqual([]);
  });

  it('allows a decision-named function outside the rules module only when listed', () => {
    const found: string[] = [];
    for (const file of lmModules().filter((f) => f !== RULES)) {
      const text = readFileSync(at(file), 'utf8');
      for (const m of text.matchAll(DECISION_NAME)) {
        const key = `${file}#${String(m[1])}`;
        if (ALLOWED_NAMES[key] == null) found.push(key);
      }
    }
    expect(found).toEqual([]);
  });

  it('keeps the rules module pure: no database, pub/sub, clock or process access', () => {
    const rules = readFileSync(at(RULES), 'utf8');
    for (const banned of [
      "from '@evtivity/database'",
      "from 'drizzle-orm'",
      "from '@evtivity/lib/pubsub-instance'",
      "from 'node:",
      'Date.now(',
      'new Date()',
      'process.env',
      './load-management-send.js',
      './load-management.service.js',
    ]) {
      expect(rules.includes(banned), banned).toBe(false);
    }
  });
});

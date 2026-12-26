// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

// What a session knows about its station's clock and meter is read and written in
// one place, session-measurement.ts (plan 2026-12-23-plausible-meter-values, M10).
// Another reader would decide from half of the state.

const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url));
const STATE =
  /\bjudged_at\b|\bstart_(floor|received|live)_at\b|\bmeter_prev_(offset_)?wh\b|\bmeter_last_register_(wh|at)\b|\bmeter_register_offset_wh\b|chargingSessions\.(clockOffsetMs|judgedAt|startFloorAt|startReceivedAt|startLiveAt|meterPrev|meterLastRegister|meterRegisterOffset)/;

const ALLOWED: Record<string, string> = {
  'database/src/lib/limit-month.ts':
    'whether a running session reported anything since a month ended',
  'database/src/lib/session-measurement.ts': 'the writer',
  'database/src/lib/session-rebill.ts': 'the last judged time ends a session without an end',
  'ocpp/src/server/csms-session-end.ts': 'the CSMS ends a session at its last judged time',
  'ocpp/src/server/event-projections.ts': 'a power reading older than the newest register reading',
  'ocpp/src/server/session-lifecycle/transaction-projector.ts': 'stores the judged start',
  'worker/src/handlers/stale-session-cleanup.ts': 'a stale session ends at its last judged time',
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return /^(dist|node_modules|__tests__|__integration__|schema|migrations)$/.test(entry.name)
        ? []
        : sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !entry.name.startsWith('seed') ? [path] : [];
  });
}

describe('session measurement state', () => {
  it('is read and written only where the reason is listed', () => {
    const users = readdirSync(PACKAGES)
      .flatMap((name) => {
        const src = join(PACKAGES, name, 'src');
        try {
          return sources(src);
        } catch {
          return []; // A directory without sources.
        }
      })
      .filter((path) => STATE.test(readFileSync(path, 'utf8')))
      .map((path) => relative(PACKAGES, path));
    expect(users.sort()).toEqual(Object.keys(ALLOWED).sort());
  });
});

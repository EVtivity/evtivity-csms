// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard (plan I4, Task 5.5): every module that sends a limit-setting OCPP
// message (SetChargingProfile, ClearChargingProfile, UsePriorityCharging)
// either calls `loadManagementProfileConflict`, which refuses members of a
// Local Controller's zone, or is listed here with why it never reaches one.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');
const SOURCES = [
  'packages/api/src',
  'packages/services/src',
  'packages/worker/src',
  // The OCPP server also sends limits (CSMS review L6).
  'packages/ocpp/src',
];
const ACTION = /'(SetChargingProfile|ClearChargingProfile|UsePriorityCharging)'/;
const CHECK = 'loadManagementProfileConflict(';

const LISTED: Record<string, string> = {
  'packages/api/src/lib/load-management-profile-conflict.ts': 'the rule itself',
  'packages/services/src/load-management-send.ts':
    'load management: members of a delegated panel are not managed stations (withDelegatedZones)',
  'packages/services/src/charging-plan-dispatch.ts':
    'the depot plan: a delegated panel is refused on Departure Aware sites, and the cycle leaves zone members out of its clears',
  'packages/ocpp/src/services/charging-profile-computer.ts':
    'the ISO 15118 TxProfile: iso15118SendDecision counts a zone member as load managed (readTxProfileStation zoneMember)',
  'packages/ocpp/src/server/command-listener.ts':
    'transport of API commands: the API route ran the conflict rule before publishing',
  'packages/ocpp/src/server/command-dispatcher.ts':
    'transport: sends what its callers built and checked',
  'packages/ocpp/src/server/command-translation.ts': 'version translation of a checked command',
  'packages/ocpp/src/server/message-correlator.ts': 'transport: request and reply matching',
  'packages/services/src/station-limit-check-steps.ts':
    'the Charging Limit Check: startLimitCheck refuses a zone member (controller_zone)',
};

function sourceFiles(dir: string, into: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === '__tests__' || name === '__integration__' || name === 'generated') continue;
      sourceFiles(path, into);
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
      into.push(path);
    }
  }
  return into;
}

describe('limit-setting senders refuse controller zone members', () => {
  const senders = SOURCES.flatMap((dir) => sourceFiles(join(ROOT, dir)))
    .filter((path) => ACTION.test(readFileSync(path, 'utf8')))
    .map((path) => relative(ROOT, path));

  it('every sender calls the conflict rule or is listed', () => {
    const unchecked = senders.filter(
      (path) => LISTED[path] == null && !readFileSync(join(ROOT, path), 'utf8').includes(CHECK),
    );
    expect(unchecked).toEqual([]);
  });

  it('lists only senders that exist', () => {
    expect(Object.keys(LISTED).filter((path) => !senders.includes(path))).toEqual([]);
  });

  it('the conflict rule checks zone membership for every action', () => {
    const rule = readFileSync(
      join(ROOT, 'packages/api/src/lib/load-management-profile-conflict.ts'),
      'utf8',
    );
    expect(rule.match(/isControllerZoneMemberIdentity\(stationIdentity\)/g)?.length).toBe(2);
  });
});

describe('the ISO 15118 TxProfile path reads zone membership', () => {
  it('readTxProfileStation selects zone_member and sets zoneMember', () => {
    const source = readFileSync(join(ROOT, 'packages/ocpp/src/services/charging-needs.ts'), 'utf8');
    expect(source).toMatch(/AS zone_member/);
    expect(source).toMatch(/zoneMember: true/);
  });
});

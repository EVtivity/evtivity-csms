// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard (issue 76 queue fix, Q1): only load management limit sends set a replace
// key. A keyed CALL has no queue age limit and waits behind every other CALL,
// so any other command that set one would lose the 30 s queue drop and could
// be replaced by an unrelated send. The key is defined in the publish helper,
// carried by the command listener and the correlator, and set only where load
// management publishes its SetChargingProfile limits.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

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

function filesNaming(pattern: RegExp): Map<string, string> {
  const found = new Map<string, string>();
  for (const pkg of readdirSync(join(ROOT, 'packages'))) {
    let files: string[] = [];
    try {
      files = sourceFiles(join(ROOT, 'packages', pkg, 'src'));
    } catch {
      // fail-open: a package without a src folder holds no source to scan
    }
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      if (pattern.test(text)) found.set(relative(ROOT, path).split('\\').join('/'), text);
    }
  }
  return found;
}

describe('replace keys (issue 76 guard)', () => {
  it('names a replace key only in the publish helper, the OCPP server lane and the load management send', () => {
    expect([...filesNaming(/\breplaceKey\b/).keys()].sort()).toEqual([
      'packages/lib/src/ocpp-command-publish.ts',
      'packages/ocpp/src/server/command-listener.ts',
      'packages/ocpp/src/server/message-correlator.ts',
      'packages/services/src/load-management-send.ts',
    ]);
  });

  it('sets a replace key in the load management send only on its limits and clears, by the profile id (D7)', () => {
    const send =
      filesNaming(/\breplaceKey\b/).get('packages/services/src/load-management-send.ts') ?? '';
    const sets = [...send.matchAll(/replaceKey: ([^,\n]+),/g)];
    // Every key is the profile's: the one helper derives it from the payload sent.
    expect(sets.map((m) => m[1])).toEqual([
      'limitReplaceKey(command.payload)',
      'limitReplaceKey(payload)',
      'limitReplaceKey(payload)',
      'limitReplaceKey(payload)',
      'limitReplaceKey(payload)',
    ]);
    const owners = sets.map((m) => {
      const fn = send.lastIndexOf('function ', m.index);
      return send.slice(fn, send.indexOf('(', fn));
    });
    expect(owners).toEqual([
      'function publishPreparedCommand',
      'function clearLoadManagementProfiles',
      'function dispatchEvseLimitRelease',
      'function dispatchEvseDefaultRelease',
      'function dispatchCreditClear',
    ]);
    for (const m of sets) {
      const call = send.lastIndexOf('publishOcppCommand(pubsub, {', m.index);
      expect(send.slice(call, m.index)).toMatch(
        /action: '(SetChargingProfile|ClearChargingProfile)'/,
      );
    }
  });

  it('gives a set and a clear of one profile id the same key', async () => {
    const { limitReplaceKey } = await import('../load-management-send.js');
    expect(
      limitReplaceKey({
        evseId: 3,
        chargingProfile: { id: 8, chargingProfilePurpose: 'TxDefaultProfile' },
      }),
    ).toBe(limitReplaceKey({ chargingProfileId: 8 }));
    expect(limitReplaceKey({ chargingProfileId: 8 })).not.toBe(
      limitReplaceKey({ chargingProfileId: 9 }),
    );
  });
});

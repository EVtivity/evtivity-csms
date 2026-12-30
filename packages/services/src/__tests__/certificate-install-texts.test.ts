// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The page shows the reason of every wait and failure of a run in words, in all five languages: a
// new reason fails here until it has its texts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = read('../certificate-install-step.ts');
const union = (type: string): string[] => {
  const text = new RegExp(`export type ${type} =([\\s\\S]*?);`).exec(source)?.[1] ?? '';
  return [...text.matchAll(/'(\w+)'/g)].map((m) => m[1] ?? '');
};

describe('the texts of a certificate installation', () => {
  it.each(['en', 'de', 'es', 'zh', 'zh-TW'])('name every reason in %s', (language) => {
    const { chargerCertificates } = JSON.parse(
      read(`../../../csms/src/i18n/locales/${language}.json`),
    ) as {
      chargerCertificates: {
        reason: Record<string, string>;
        run: { now: Record<string, string> };
      };
    };
    const reasons = [...union('FailureReason'), ...union('LeavingReason'), 'not_back'];
    expect(reasons.length).toBeGreaterThan(25);
    expect(reasons.filter((r) => !(r in chargerCertificates.reason))).toEqual([]);
    const waits = union('WaitReason');
    expect(waits.length).toBeGreaterThan(3);
    expect(waits.filter((r) => !(r in chargerCertificates.run.now))).toEqual([]);
  });

  // An installed root may be the only one the charger trusts from then on.
  it('never call the roots a failed run leaves behind harmless', () => {
    const { stays, reason } = (
      JSON.parse(read('../../../csms/src/i18n/locales/en.json')) as {
        chargerCertificates: { stays: Record<string, string>; reason: Record<string, string> };
      }
    ).chargerCertificates;
    expect(stays['roots']).toMatch(/only these root certificates.*install that root/s);
    // A run gives up after two restarts, or after three.
    expect(reason['restart_ignored']).not.toContain('three');
  });
});

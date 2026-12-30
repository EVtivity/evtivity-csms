// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { REPLACED_WAIT_MS, replacedCertificate } from '../certificate-replacement.js';
import type { ReplacedCertificateFacts } from '../certificate-replacement.js';

const HOUR = 3_600_000;
const DONE = new Date('2026-12-01T00:00:00Z');
const at = (hours: number): Date => new Date(DONE.getTime() + hours * HOUR);
const WAIT = REPLACED_WAIT_MS / HOUR;

/** `o5 n6`: the old certificate signed in after 5 hours, the new one after 6. */
function facts(signIns: string, nowHours: number, over: Partial<ReplacedCertificateFacts> = {}) {
  return {
    replacedAt: DONE,
    signIns: signIns
      .split(' ')
      .filter((part) => part !== '')
      .map((part) => ({
        certificate: part.startsWith('o') ? ('old' as const) : ('new' as const),
        at: at(Number(part.slice(1))),
      })),
    oldLastUsedAt: null,
    newLastUsedAt: DONE,
    oldConnected: false,
    now: at(nowHours),
    ...over,
  };
}

describe('replacedCertificate', () => {
  it.each([
    ['never used again', '', WAIT - 1, 'wait'],
    ['never used again', '', WAIT, 'revoke'],
    ['used before the replacement only', 'o-1 n2', WAIT, 'revoke'],
    // S2: the station went back, and the old certificate is its only way in.
    ['the station went back to it', 'o5', WAIT - 1, 'keep'],
    ['the station went back to it', 'o5', WAIT, 'keep'],
    ['the station went back to it long ago', 'n1 o5 o9', 100 * WAIT, 'keep'],
    // Used once after the replacement, then the new one again: no fallback any more.
    ['the station went back and returned', 'o5 n6', WAIT - 1, 'wait'],
    ['the station went back and returned', 'o5 n6', WAIT, 'revoke'],
    ['it used the old one several times in a row', 'o5 o6 o7 n8', WAIT, 'revoke'],
    ['it returned after the wait', `o5 n${String(WAIT + 1)}`, WAIT + 2, 'revoke'],
    // Back and forth: a faulty station, or a copy of the certificate.
    ['back and forth', 'o5 n6 o7', 8, 'alternating'],
    ['back and forth', 'o5 n6 o7 n8', 9, 'alternating'],
    ['back and forth', 'o5 n6 o7 n8', 100 * WAIT, 'alternating'],
    ['back and forth, told in any order', 'n6 o7 o5', 8, 'alternating'],
  ] as const)('%s (%s) after %s hours: %s', (_what, signIns, now, expected) => {
    expect(replacedCertificate(facts(signIns, now))).toBe(expected);
  });

  it('keeps the certificate that holds the connection, whatever the times say', () => {
    expect(replacedCertificate(facts('', WAIT, { oldConnected: true }))).toBe('keep');
    expect(replacedCertificate(facts('o5 n6', WAIT, { oldConnected: true }))).toBe('keep');
  });

  describe('without the sign-ins, which the log keeps for a limited time', () => {
    it.each([
      ['the old one is the last one used', 6, 5, 'keep'],
      ['the new one is the last one used', 5, 6, 'revoke'],
    ] as const)('%s', (_what, old, renewed, expected) => {
      const over = { oldLastUsedAt: at(old), newLastUsedAt: at(renewed) };
      expect(replacedCertificate(facts('', WAIT, over))).toBe(expected);
    });

    it('counts a use the log shows only once', () => {
      // The time of a use is written with the sign-in, the log row a moment later.
      const moment = new Date(at(5).getTime() - 2000);
      const over = { oldLastUsedAt: moment, newLastUsedAt: at(4) };
      expect(replacedCertificate(facts('n4 o5', WAIT, over))).toBe('keep');
      expect(replacedCertificate(facts('n4 o5 n6', WAIT, over))).toBe('revoke');
    });
  });
});

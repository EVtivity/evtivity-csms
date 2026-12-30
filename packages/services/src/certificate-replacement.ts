// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What becomes of a station's old client certificate after it signed in with a new one. Pure.

/** The old certificate stays accepted at least this long after the replacement. */
export const REPLACED_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
/** `last_used_at` is written with a sign-in and its log row a moment later. */
const SAME_USE_MS = 5 * 60 * 1000;

export interface ReplacedCertificateFacts {
  /** When the station had signed in with the new certificate and its run ended. */
  replacedAt: Date;
  /** The sign-ins of the station with one of the two, in any order, as far as the log keeps them. */
  signIns: readonly { certificate: 'old' | 'new'; at: Date }[];
  /** `last_used_at` of both: written at most once an hour, kept for good. */
  oldLastUsedAt: Date | null;
  newLastUsedAt: Date | null;
  /** The station is, or was last, connected with the old one. */
  oldConnected: boolean;
  now: Date;
}

/**
 * - `wait`: the station may still go back to it (A02.FR.28).
 * - `revoke`: the station uses the new one, so it threw this one away (A02.FR.10).
 * - `keep`: the station went back to it and has not used the new one since. It is its way in (S2).
 * - `alternating`: used after the new one more than once. A faulty station, or somebody with a
 *   copy. Never revoked by itself, because it may be the station's way in: an operator looks.
 */
export type ReplacedCertificateDecision = 'wait' | 'revoke' | 'keep' | 'alternating';

export function replacedCertificate(facts: ReplacedCertificateFacts): ReplacedCertificateDecision {
  const { replacedAt, now } = facts;
  const signIns = [...facts.signIns];
  for (const [certificate, at] of [
    ['old', facts.oldLastUsedAt],
    ['new', facts.newLastUsedAt],
  ] as const) {
    if (at == null) continue;
    const logged = signIns.some(
      (s) => s.certificate === certificate && s.at.getTime() >= at.getTime() - SAME_USE_MS,
    );
    if (!logged) signIns.push({ certificate, at });
  }
  const after = signIns
    .filter((s) => s.at.getTime() > replacedAt.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  // The replacement itself was a sign-in with the new one.
  let last: 'old' | 'new' = 'new';
  let returns = 0;
  for (const { certificate } of after) {
    if (certificate === 'old' && last === 'new') returns += 1;
    last = certificate;
  }
  if (returns > 1) return 'alternating';
  if (last === 'old' || facts.oldConnected) return 'keep';
  return now.getTime() - replacedAt.getTime() >= REPLACED_WAIT_MS ? 'revoke' : 'wait';
}

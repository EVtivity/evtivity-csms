// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Random orders of events around the installation of a certificate, with a model of a charger that
// knows what it really holds (helpers/charger-model.ts). After every event: the charger can sign in
// now and after a power loss (S2, S3), nothing asks for profile 3 too early (S1), nothing interrupts
// a car (S7), a charger that vanished in the middle shows in time (S8), every run ends, and its
// state is true. Up to three runs follow each other on the same charger. The
// failures it found are cases of certificate-install-step.test.ts. A failure prints the seed and
// what happened.
//
// Left out, because no order of messages helps: an OCPP 1.6 charger that cannot connect on profile
// 3 and does not go back to its old profile either (A05.FR.08 is a SHOULD).

import { describe, expect, it } from 'vitest';
import { Walk, random } from './helpers/charger-model.js';
import type { Traits } from './helpers/charger-model.js';

const RUNS = 5000;
const EVENTS = 80;

const standard: Traits = {
  protocol: 'ocpp2.1',
  profile: 2,
  fallsBack: true,
  lateProfile: false,
  lateCertificate: false,
  cannotUse3: false,
  otherCertificate: false,
  refusesRestart: false,
  behindGateway: false,
};
const ALL = { operator: true, servers: true };

const SCENARIOS: [string, Partial<Traits>, typeof ALL][] = [
  ['2.x', {}, ALL],
  ['2.x that cannot use profile 3', { cannotUse3: true }, ALL],
  ['2.x that refuses to restart', { refusesRestart: true }, ALL],
  ['2.x with another registered certificate', { otherCertificate: true }, ALL],
  ['2.x behind a gateway that ends the encryption', { behindGateway: true, cannotUse3: true }, ALL],
  [
    '1.6 behind a gateway that ends the encryption',
    { protocol: 'ocpp1.6', behindGateway: true, cannotUse3: true },
    ALL,
  ],
  ['1.6 by the standard', { protocol: 'ocpp1.6' }, ALL],
  ['1.6 that does not fall back', { protocol: 'ocpp1.6', fallsBack: false }, ALL],
  [
    '1.6 that applies the profile at its next start and does not fall back',
    { protocol: 'ocpp1.6', fallsBack: false, lateProfile: true },
    ALL,
  ],
  [
    '1.6 that cannot use profile 3',
    { protocol: 'ocpp1.6', cannotUse3: true, lateProfile: true },
    ALL,
  ],
  [
    '1.6 that refuses to restart',
    { protocol: 'ocpp1.6', lateProfile: true, fallsBack: false, refusesRestart: true },
    ALL,
  ],
  ['a renewal', { profile: 3 }, ALL],
  [
    'a renewal on a 1.6 charger that applies the certificate at its next start',
    { protocol: 'ocpp1.6', profile: 3, fallsBack: false, lateCertificate: true },
    ALL,
  ],
];

function walk(traits: Traits, seed: number, allowed: typeof ALL): string | null {
  const world = new Walk(traits, random(seed));
  const check = (): string | null => {
    if (!world.shutOut) {
      if (!world.canSignIn(false)) return 'S2: the charger cannot sign in';
      if (!world.canSignIn(true)) return 'S2: the charger cannot sign in after a power loss';
    }
    return null;
  };
  for (let i = 0; i < EVENTS; i++) {
    world.event(allowed);
    const problem =
      check() ??
      world.look() ??
      check() ??
      (world.notBackInTime() ? null : 'S8: gone, not shown') ??
      (world.truthful() ? null : 'the last run does not say that the charger switched');
    if (problem != null) return `${problem}\nseed ${String(seed)}\n${world.trail.join('\n')}`;
  }
  const problem = world.runOut() ?? check();
  return problem == null ? null : `${problem}\nseed ${String(seed)}\n${world.trail.join('\n')}`;
}

describe('random walks over an installation', () => {
  it.each(SCENARIOS)('%s', { timeout: 30_000 }, (_name, traits, allowed) => {
    const problems = new Map<string, string>();
    for (let seed = 1; seed <= RUNS; seed++) {
      const problem = walk({ ...standard, ...traits }, seed, allowed);
      const kind = problem?.split('\n')[0] ?? '';
      // The shortest story of each kind says the most.
      if (problem != null && problem.length < (problems.get(kind)?.length ?? Infinity)) {
        problems.set(kind, problem);
      }
    }
    expect([...problems.values()].join('\n\n')).toBe('');
  });
});

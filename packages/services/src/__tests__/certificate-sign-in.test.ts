// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Can the station sign in with a certificate of its own? The SQL that reads the facts:
// 263-station-certificate and 297-station-security-changes (integration).

import { describe, expect, it } from 'vitest';
import { certificateSignInOf } from '../certificate-install.js';

describe('certificateSignInOf', () => {
  const direct = { member: false, relayed: true, accepted: false, known: false };
  const member = { ...direct, member: true };

  it.each([
    [
      'a direct station with an accepted certificate',
      { ...direct, accepted: true, known: true },
      'yes',
    ],
    ['a direct station without one', direct, 'no'],
    ['a direct station whose certificate ended', { ...direct, known: true }, 'no'],
    ['a member with an accepted certificate', { ...member, accepted: true, known: true }, 'yes'],
    // H1: the controller has a certificate (relayed), which says nothing about the member.
    ['a member without a known certificate', member, 'unknown'],
    ['a member whose certificate ended', { ...member, known: true }, 'no'],
    [
      'a member whose controller cannot sign in',
      { member: true, relayed: false, accepted: true, known: true },
      'no',
    ],
  ] as const)('%s', (_name, facts, answer) => {
    expect(certificateSignInOf(facts)).toBe(answer);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { BlockedDestinationError } from '@evtivity/lib';
import { OcpiHttpError } from '../lib/ocpi-client.js';
import {
  RegistrationFailure,
  registrationFailureCode,
  unansweredCode,
} from '../lib/registration-failure.js';

const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), {
  code: 'ECONNREFUSED',
});
const aborted = new DOMException('This operation was aborted', 'AbortError');

describe('registrationFailureCode', () => {
  it.each([
    ['a connection nobody takes', new TypeError('fetch failed', { cause: refused }), 'NOT_REACHED'],
    ['our time limit', aborted, 'NOT_REACHED'],
    [
      'an address in a private network',
      new TypeError('fetch failed', { cause: new BlockedDestinationError('peer', '10.0.0.1') }),
      'ADDRESS_NOT_ALLOWED',
    ],
    ['HTTP 401', new OcpiHttpError('x', 401), 'REFUSED_TOKEN'],
    ['HTTP 500', new OcpiHttpError('x', 500), 'ANSWERED_WITH_ERROR'],
    ['a page that is not OCPI', new OcpiHttpError('x', 200), 'ANSWER_UNUSABLE'],
    ['a known reason', new RegistrationFailure('PARTNER_SUSPENDED'), 'SUSPENDED'],
    ['a database error', Object.assign(new Error('x'), { name: 'PostgresError' }), 'NOT_STORED'],
    ['anything else', new Error('secret detail'), 'FAILED'],
    ['a programming error', new TypeError('x is undefined'), 'FAILED'],
  ])('words %s', (_, err, code) => {
    const prefix =
      code === 'NOT_STORED' || code === 'FAILED' ? 'PARTNER_REGISTRATION_' : 'PARTNER_';
    expect(registrationFailureCode(err)).toBe(prefix + code);
  });

  it('leaves the answer of a partner to a push alone', () => {
    expect(unansweredCode(new Error('Partner answered 2001'))).toBeNull();
    expect(unansweredCode(new OcpiHttpError('x', 401))).toBeNull();
  });
});

it('every code has a text on the partner page', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const codes = [...read('../lib/registration-failure.ts').matchAll(/^ {2}\| '(PARTNER_\w+)'/gm)];
  const page = read('../../../csms/src/pages/RoamingPartnerDetail.tsx');
  expect(codes).toHaveLength(12);
  for (const [, code] of codes) expect(page).toContain(`${String(code)}: '`);
});

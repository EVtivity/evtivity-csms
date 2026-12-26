// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The other load order of certificate-libraries.test.ts. A file of its own: a process loads
// each package once.

import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { doCertificateWork, EXPECTED_WORK } from './helpers/certificate-work.js';

describe('the certificate libraries, loaded before the passkeys', () => {
  it('make authorities and sign a certificate before and after', async () => {
    expect(await doCertificateWork()).toMatchObject(EXPECTED_WORK);
    await import('@simplewebauthn/server');
    expect(await doCertificateWork()).toMatchObject(EXPECTED_WORK);
  });
});

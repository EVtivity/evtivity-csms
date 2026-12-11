// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { emailVerificationExempt } from '../lib/email-verification-gate.js';

describe('emailVerificationExempt', () => {
  it('exempts the legal read and answer of a driver whose email is not verified', () => {
    expect(emailVerificationExempt('GET', '/v1/portal/legal')).toBe(true);
    expect(emailVerificationExempt('POST', '/v1/portal/legal/accept')).toBe(true);
  });

  it('keeps the exemption to the exact method and route', () => {
    expect(emailVerificationExempt('POST', '/v1/portal/legal')).toBe(false);
    expect(emailVerificationExempt('HEAD', '/v1/portal/legal')).toBe(false);
    expect(emailVerificationExempt('GET', '/v1/portal/legal/accept')).toBe(false);
    expect(emailVerificationExempt('GET', '/v1/portal/legal/x1')).toBe(false);
    expect(emailVerificationExempt('GET', '/v1/portal/legalese')).toBe(false);
  });

  it('keeps the earlier exemptions and gates other portal routes', () => {
    expect(emailVerificationExempt('POST', '/v1/portal/auth/login')).toBe(true);
    expect(emailVerificationExempt('POST', '/v1/portal/guest/start/:stationId/:evseId')).toBe(true);
    expect(emailVerificationExempt('PUT', '/v1/portal/driver/notification-preferences')).toBe(true);
    expect(emailVerificationExempt('GET', '/v1/stations')).toBe(true);
    expect(emailVerificationExempt('GET', '/v1/portal/vehicles')).toBe(false);
    expect(emailVerificationExempt('GET', '/v1/portal/sessions')).toBe(false);
  });
});

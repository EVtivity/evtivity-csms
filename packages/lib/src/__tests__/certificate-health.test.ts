// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { certificateHealth } from '../certificate-health.js';
import type { CertificateFacts } from '../certificate-health.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const inDays = (days: number): Date => new Date(NOW.getTime() + days * 86_400_000);
const facts = (change: Partial<CertificateFacts> = {}): CertificateFacts => ({
  hasCertificate: true,
  validTo: inDays(300),
  renewal: 'csms',
  renewAutomatically: true,
  failedRenewals: 0,
  alternating: false,
  ...change,
});
const health = (change?: Partial<CertificateFacts>): string =>
  certificateHealth(facts(change), NOW);

describe('certificateHealth', () => {
  it('names a certificate far from its end valid', () => {
    expect(health()).toBe('valid');
    expect(health({ validTo: inDays(60.1) })).toBe('valid');
    expect(health({ validTo: null })).toBe('valid');
  });

  it('knows no certificate and an ended one, whatever else is true', () => {
    expect(health({ hasCertificate: false, failedRenewals: 5 })).toBe('none');
    expect(health({ validTo: NOW })).toBe('expired');
    expect(health({ validTo: inDays(-1), alternating: true })).toBe('expired');
  });

  it('warns once the time of the automatic renewal has passed', () => {
    expect(health({ validTo: inDays(60) })).toBe('expiring_soon');
    expect(health({ validTo: inDays(30.1) })).toBe('expiring_soon');
  });

  it('calls a renewal failed after three tries, or thirty days before the end', () => {
    expect(health({ failedRenewals: 2 })).toBe('valid');
    expect(health({ failedRenewals: 3 })).toBe('renewal_failed');
    expect(health({ validTo: inDays(30) })).toBe('renewal_failed');
    // Nobody tried: the operator renews by hand.
    expect(health({ validTo: inDays(30), renewAutomatically: false })).toBe('expiring_soon');
    expect(health({ alternating: true })).toBe('renewal_failed');
  });

  it('only warns for a certificate somebody else renews', () => {
    for (const renewal of ['controller', 'by_hand'] as const) {
      expect(health({ renewal, validTo: inDays(31) })).toBe('valid');
      expect(health({ renewal, validTo: inDays(30) })).toBe('expiring_soon');
      expect(health({ renewal, validTo: inDays(1), failedRenewals: 3 })).toBe('expiring_soon');
    }
  });
});

// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH,
  normalizeStationCertificateOrganization,
  stationCertificateOrganizationOf,
} from '../local-controller-cso-name.js';

describe('normalizeStationCertificateOrganization', () => {
  it('trims the value and keeps inner spaces', () => {
    expect(normalizeStationCertificateOrganization('  Example CPO GmbH  ')).toBe(
      'Example CPO GmbH',
    );
  });

  it('reads empty and blank as no check', () => {
    expect(normalizeStationCertificateOrganization('')).toBe('');
    expect(normalizeStationCertificateOrganization('   ')).toBe('');
  });

  it('takes 64 characters and refuses 65', () => {
    const max = 'A'.repeat(STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH);
    expect(normalizeStationCertificateOrganization(max)).toBe(max);
    expect(normalizeStationCertificateOrganization(`${max}B`)).toBeNull();
    // Spaces around a 64 character name are trimmed before the length check.
    expect(normalizeStationCertificateOrganization(` ${max} `)).toBe(max);
  });

  it('refuses characters outside printable ASCII', () => {
    expect(normalizeStationCertificateOrganization('Caf\u00e9 Charging')).toBeNull();
    expect(normalizeStationCertificateOrganization('A\tB')).toBeNull();
    expect(normalizeStationCertificateOrganization('A\u0000B')).toBeNull();
    expect(normalizeStationCertificateOrganization('A\u007fB')).toBeNull();
    expect(normalizeStationCertificateOrganization('~!@#$%^&*()_+{}|:"<>?')).toBe(
      '~!@#$%^&*()_+{}|:"<>?',
    );
  });
});

describe('stationCertificateOrganizationOf', () => {
  it('reads null, empty and blank as no check', () => {
    expect(stationCertificateOrganizationOf(null)).toBe('');
    expect(stationCertificateOrganizationOf(undefined)).toBe('');
    expect(stationCertificateOrganizationOf(' ')).toBe('');
    expect(stationCertificateOrganizationOf('Example')).toBe('Example');
  });
});

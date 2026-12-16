// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificate type selects of the station certificate install dialog and the CA certificate
// upload dialog show translated labels, never hard-coded English.

import { describe, expect, it } from 'vitest';
import stationCertificates from '../StationCertificates.tsx?raw';
import caCertificatesTab from '../certificates/CaCertificatesTab.tsx?raw';
import en from '../../i18n/locales/en.json';

const TYPES = [
  'V2GRootCertificate',
  'MORootCertificate',
  'CSMSRootCertificate',
  'ManufacturerRootCertificate',
];

const SOURCES: Record<string, string> = {
  'StationCertificates.tsx': stationCertificates,
  'CaCertificatesTab.tsx': caCertificatesTab,
};

describe('Certificate type labels', () => {
  for (const [file, source] of Object.entries(SOURCES)) {
    it(`${file} labels every certificate type option with its translation key`, () => {
      for (const type of TYPES) {
        expect(source, `${file} ${type}`).toMatch(
          new RegExp(
            `<option value="${type}">\\s*\\{t\\('pnc\\.certificateTypes\\.${type}'\\)\\}\\s*</option>`,
          ),
        );
      }
      expect(source, file).not.toMatch(/>\s*(V2G|MO|CSMS|Manufacturer) Root Certificate\s*</);
    });
  }

  it('has the English labels', () => {
    expect(en.pnc.certificateTypes.CSMSRootCertificate).toBe('CSMS Root Certificate');
  });
});

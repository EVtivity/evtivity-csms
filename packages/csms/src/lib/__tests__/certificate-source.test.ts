// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en.json';
import caTab from '@/components/certificates/CaCertificatesTab.tsx?raw';
import stationTab from '@/components/certificates/StationCertificatesTab.tsx?raw';
import { certificateSourceText } from '../certificate-source';

const texts: Record<string, string> = en.chargerCertificates.certificateSource;
const t = ((key: string, { defaultValue }: { defaultValue: string }) =>
  texts[key.replace('chargerCertificates.certificateSource.', '')] ??
  defaultValue) as unknown as TFunction;

describe('certificateSourceText', () => {
  it.each([
    'manual_upload',
    'manual_install',
    'certificate_install',
    'charger_authority',
    'pki_provider',
    'station',
    'hubject',
    'seed',
  ])('has words for %s', (source) => {
    expect(certificateSourceText(t, source)).toBe(texts[source]);
    expect(texts[source]).toBeTruthy();
  });

  it('shows a dash without a source and an unknown one as it is', () => {
    expect(certificateSourceText(t, null)).toBe('-');
    expect(certificateSourceText(t, 'new_one')).toBe('new_one');
  });

  it('is what both tables of certificates show', () => {
    for (const source of [caTab, stationTab]) {
      expect(source).toContain('certificateSourceText(t, cert.source)');
    }
  });
});

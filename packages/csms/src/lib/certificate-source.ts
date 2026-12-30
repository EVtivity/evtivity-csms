// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/** Where a certificate came from, in words. */
export const certificateSourceText = (t: TFunction, source: string | null): string =>
  source == null
    ? '-'
    : t(
        `chargerCertificates.certificateSource.${source}` as 'chargerCertificates.certificateSource.station',
        { defaultValue: source },
      );

const CERTIFICATE_TYPES = [
  'V2GRootCertificate',
  'MORootCertificate',
  'CSMSRootCertificate',
  'ManufacturerRootCertificate',
  'OEMRootCertificate',
  'ChargingStationCertificate',
  'V2GCertificate',
  'V2G20Certificate',
  'V2GCertificateChain',
  'LCCertificate',
];
const CERTIFICATE_SOURCES = [
  'manual_upload',
  'station',
  'hubject',
  'manual_install',
  'certificate_install',
  'charger_authority',
  'pki_provider',
  'seed',
];

/** The text of every type, source and status a certificate list shows, so it sorts by them. */
export function certificateSortTexts(
  t: TFunction,
  statuses: readonly string[],
): Record<'certificateType' | 'source' | 'status', Record<string, string>> {
  const texts = (values: readonly string[], text: (value: string) => string) =>
    Object.fromEntries(values.map((value) => [value, text(value)]));
  return {
    certificateType: texts(CERTIFICATE_TYPES, (type) =>
      t(`pnc.certificateTypes.${type}` as 'pnc.certificateTypes.V2GRootCertificate'),
    ),
    source: texts(CERTIFICATE_SOURCES, (source) => certificateSourceText(t, source)),
    status: texts(statuses, (status) => t(`pnc.${status}` as 'pnc.active')),
  };
}

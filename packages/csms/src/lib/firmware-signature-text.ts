// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { FIRMWARE_SIGNATURE_REASONS } from '@evtivity/lib/firmware-signature';
import type { FirmwareSignatureError } from '@evtivity/lib/firmware-signature';

/** The text of each error of the signing fields, as the form finds it. */
export const FIRMWARE_SIGNATURE_TEXT_KEYS = {
  incomplete: 'firmwareCampaigns.signingIncomplete',
  invalidCertificate: 'firmwareCampaigns.invalidSigningCertificate',
  certificateTooLong: 'firmwareCampaigns.signingCertificateTooLong',
  invalidSignature: 'firmwareCampaigns.invalidSignature',
  signatureTooLong: 'firmwareCampaigns.signatureTooLong',
} as const satisfies Record<FirmwareSignatureError, string>;

/**
 * The refusal of the signing fields by the API in the user's language, null for any other text.
 * The form lets a certificate through that has its BEGIN and END lines; only the API reads what
 * stands between them, so its refusal says that the text is no certificate.
 */
export function firmwareSignatureRefusal(t: TFunction, message: string): string | null {
  const error = (Object.keys(FIRMWARE_SIGNATURE_REASONS) as FirmwareSignatureError[]).find(
    (key) => FIRMWARE_SIGNATURE_REASONS[key] === message,
  );
  if (error == null) return null;
  return error === 'invalidCertificate'
    ? t('errors.CERTIFICATE_UNREADABLE')
    : t(FIRMWARE_SIGNATURE_TEXT_KEYS[error]);
}

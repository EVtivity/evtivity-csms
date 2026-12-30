// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X509Certificate } from 'node:crypto';
import { z } from 'zod';
import {
  FIRMWARE_SIGNATURE_MAX_LENGTH,
  FIRMWARE_SIGNATURE_REASONS,
  FIRMWARE_SIGNING_CERTIFICATE_MAX_LENGTH,
  ValidationError,
  validateFirmwareSignature,
} from '@evtivity/lib';

/** Request body field: the Firmware Signing certificate of a secure firmware update. */
export const firmwareSigningCertificateField = z
  .string()
  .max(FIRMWARE_SIGNING_CERTIFICATE_MAX_LENGTH)
  .describe(
    'PEM encoded X.509 Firmware Signing certificate the firmware was signed with (OCPP 2.1 L01.FR.11). Set together with signature.',
  );

/** Request body field: the firmware signature of a secure firmware update. */
export const firmwareSignatureField = z
  .string()
  .max(FIRMWARE_SIGNATURE_MAX_LENGTH)
  .describe(
    'Base64 encoded firmware signature the station verifies with the signing certificate. Set together with signingCertificate.',
  );

/**
 * Validates the signing fields of a firmware update: both or neither, a PEM
 * certificate that parses as X.509, and a base64 signature. Throws a 400
 * VALIDATION_ERROR naming the failing field (`field`), so a form can mark it.
 */
export function assertFirmwareSignature(
  signingCertificate: string | null | undefined,
  signature: string | null | undefined,
): void {
  let error = validateFirmwareSignature(signingCertificate, signature);
  if (error == null && signingCertificate != null && signingCertificate !== '') {
    try {
      new X509Certificate(signingCertificate);
    } catch {
      // fail-open: a certificate that does not parse is reported as invalidCertificate
      error = 'invalidCertificate';
    }
  }
  if (error != null) {
    const aboutSignature =
      error === 'invalidSignature' ||
      error === 'signatureTooLong' ||
      (error === 'incomplete' && signingCertificate != null && signingCertificate !== '');
    throw new ValidationError(FIRMWARE_SIGNATURE_REASONS[error], {
      field: aboutSignature ? 'signature' : 'signingCertificate',
    });
  }
}

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AppError, certificateBlocks, holdsOtherPem } from '@evtivity/lib';

/**
 * The certificates of a certificate field, without the text around them. Store, send and audit
 * only what this returns. A field that also holds a private key or another encoded text is
 * refused (400 `CERTIFICATE_ONLY`); the error never quotes the value. A text without a certificate
 * comes back as it is, for the check of the route.
 */
export function certificatesOnly(value: string): string {
  if (holdsOtherPem(value)) {
    throw new AppError(
      'The text holds something other than a certificate, such as a private key',
      400,
      'CERTIFICATE_ONLY',
    );
  }
  return certificateBlocks(value) ?? value;
}

/** `certificatesOnly` for the fields of a body that may be left out or cleared, in place. */
export function keepCertificatesOnly<K extends string>(
  body: Partial<Record<K, string | null | undefined>>,
  ...fields: K[]
): void {
  for (const field of fields) {
    const value = body[field];
    if (value != null) body[field] = certificatesOnly(value);
  }
}

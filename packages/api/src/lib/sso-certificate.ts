// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createPublicKey, X509Certificate } from 'node:crypto';
import { certificateBlocks, holdsPrivateKey } from '@evtivity/lib/pem';

/** What the SAML library can verify a reply with, or null for anything else. */
export interface SsoCertificate {
  /** End of validity; null for a bare public key, which has none. */
  expiresAt: Date | null;
}

/** What is stored: the public key or certificate block without the text around it. */
export function ssoCertificateText(value: string): string {
  const publicKey = /-----BEGIN PUBLIC KEY-----[^-]*-----END PUBLIC KEY-----/.exec(value)?.[0];
  return publicKey ?? certificateBlocks(value) ?? value.trim();
}

/** Reads the certificate of the identity provider: PEM, or the bare base64 a provider shows. */
export function readSsoCertificate(value: string): SsoCertificate | null {
  // A private key pasted along would be stored with the certificate.
  if (holdsPrivateKey(value)) return null;
  const text = ssoCertificateText(value);
  if (text === '') return null;
  try {
    if (text.includes('BEGIN PUBLIC KEY')) {
      createPublicKey(text);
      return { expiresAt: null };
    }
    const body = text.includes('-----BEGIN') ? text : Buffer.from(text, 'base64');
    return { expiresAt: new Date(new X509Certificate(body).validTo) };
  } catch {
    // fail-open: unreadable input is what the caller reports.
    return null;
  }
}

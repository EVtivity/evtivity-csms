// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X509Certificate } from 'node:crypto';

/** A root with its cross-signed or successor certificate, never a system bundle. */
const MAX_CERTIFICATES = 4;
const MAX_LENGTH = 32 * 1024;

/**
 * The CA certificates a Local Controller checks the CSMS against, as saved in
 * `localController.csmsRootCa`: empty, or PEM certificates that are CAs and
 * valid now. Returns the text to store, or null when it is refused.
 */
export function normalizeCsmsRootCa(value: unknown, now = new Date()): string | null {
  if (typeof value !== 'string' || value.length > MAX_LENGTH) return null;
  const text = value.trim();
  if (text === '') return '';
  const blocks = text.match(
    /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g,
  );
  if (blocks == null || blocks.length > MAX_CERTIFICATES) return null;
  // Nothing but certificates: a private key pasted along would be shown to every reader.
  if (blocks.reduce((rest, block) => rest.replace(block, ''), text).trim() !== '') return null;
  for (const block of blocks) {
    let certificate: X509Certificate;
    try {
      certificate = new X509Certificate(block);
    } catch {
      // fail-open: text that is no certificate is the refusal itself (null)
      return null;
    }
    if (!certificate.ca) return null;
    if (certificate.validFromDate > now || certificate.validToDate < now) return null;
  }
  return `${blocks.join('\n')}\n`;
}

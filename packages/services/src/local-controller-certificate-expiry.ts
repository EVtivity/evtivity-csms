// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X509Certificate } from 'node:crypto';

/** An active LCCertificate row of one controller: its leaf PEM and expiry. */
export interface LcCertificateExpiryRow {
  certificate: string | null;
  validTo: Date | string;
}

/** The key type of a PEM certificate ('ec', 'rsa', ...); 'unknown' when it does not parse. */
function keyTypeOf(pem: string | null): string {
  if (pem == null) return 'unknown';
  try {
    return new X509Certificate(pem).publicKey.asymmetricKeyType ?? 'unknown';
  } catch {
    // fail-open: a leaf that does not parse is watched in its own group, never dropped
    return 'unknown';
  }
}

/**
 * The LCCertificate expiry to watch for one controller (the expiry alerts and
 * the controller page). A controller serves one certificate per key type (EC
 * and RSA, OCPP A00.FR.421) and renews each on its own. The newest
 * certificate of a type replaces the older ones of that type, which stay
 * active (A02.FR.28), so they never count. The earliest expiry among the
 * newest of each type is the one that needs attention: an RSA certificate
 * that expires before a renewed EC one is still watched. Null without rows.
 */
export function watchedLcCertificateExpiry(rows: readonly LcCertificateExpiryRow[]): Date | null {
  const newest = new Map<string, number>();
  for (const row of rows) {
    const time = new Date(row.validTo).getTime();
    if (Number.isNaN(time)) continue;
    const type = keyTypeOf(row.certificate);
    const seen = newest.get(type);
    if (seen == null || time > seen) newest.set(type, time);
  }
  if (newest.size === 0) return null;
  return new Date(Math.min(...newest.values()));
}

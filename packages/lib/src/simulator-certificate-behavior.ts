// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * How a simulated station departs from the standard while a client certificate is installed on it
 * (css_stations.certificate_behavior, tests and the demo only). Not a device profile: those hold
 * observed behavior of real chargers. The css_stations CHECK lists the same values.
 */
export const CERTIFICATE_BEHAVIORS = [
  /** Knows no certificate message and no security configuration. */
  'not_supported',
  /** Refuses every CSMS root. */
  'refuse_root',
  /** AdditionalRootCertificateCheck: one CSMS root, replaced only by one the old root signed. */
  'one_root_only',
  /** Refuses the signed certificate. */
  'refuse_certificate',
  /** Installs the signed certificate and never answers. */
  'lose_answer',
  /** Does not connect again after it switched to the new profile or certificate. */
  'never_back',
  /** Cannot connect with the new profile and returns on the old one. */
  'fall_back',
  /** Accepts a renewed certificate and goes on with the old one. */
  'keep_old_certificate',
  /** Uses a renewed certificate from its next connection on, and does not make that itself. */
  'wait_for_close',
  /** OCPP 1.6: applies a new security profile at the next reset only. */
  'needs_reset',
  /** Makes RSA keys, and refuses every CSMS root with another key (A00.FR.422). */
  'rsa_only',
] as const;

/**
 * How it treats its CSMS roots (css_stations.root_behaviors): several at once, beside a certificate
 * behavior. The css_stations CHECK lists the same values.
 */
export const ROOT_BEHAVIORS = [
  /** Throws every older CSMS root away for a new one, without a word. */
  'keeps_newest',
  /** Does not know GetInstalledCertificateIds. */
  'lists_none',
  /** Reads its CSMS roots at its start only. */
  'reads_at_start',
] as const;

export type RootBehavior = (typeof ROOT_BEHAVIORS)[number];

export function isRootBehavior(value: unknown): value is RootBehavior {
  return typeof value === 'string' && (ROOT_BEHAVIORS as readonly string[]).includes(value);
}

export type CertificateBehavior = (typeof CERTIFICATE_BEHAVIORS)[number];

export function isCertificateBehavior(value: unknown): value is CertificateBehavior {
  return typeof value === 'string' && (CERTIFICATE_BEHAVIORS as readonly string[]).includes(value);
}

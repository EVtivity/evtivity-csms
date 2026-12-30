// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// How it stands with the certificate a charger or a Local Controller signs in with. The only place
// that names these states. `certificateHealthSql` says the same in SQL for lists and counts; one
// integration test compares both.

/** The states, the most urgent first: the order of the list. */
export const CERTIFICATE_HEALTH = [
  'expired',
  'renewal_failed',
  'expiring_soon',
  'none',
  'valid',
] as const;
export type CertificateHealth = (typeof CERTIFICATE_HEALTH)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
/** The automatic renewal starts between 90 and 60 days before the end. */
export const RENEWAL_WINDOW_DAYS = { from: 90, to: 60 } as const;
/** An automatic renewal that has not worked by then has failed. */
export const RENEWAL_FAILED_DAYS = 30;
/** Failed renewals in a row that count as failed, however long the certificate lasts. */
export const RENEWAL_FAILED_TRIES = 3;

export interface CertificateFacts {
  hasCertificate: boolean;
  /** Its end; null when the CSMS does not know it. */
  validTo: Date | null;
  /** Who renews it: the CSMS (its own authority signed it), the controller itself, or a person. */
  renewal: 'csms' | 'controller' | 'by_hand';
  /** The setting Renew Automatically. */
  renewAutomatically: boolean;
  /** Renewals that failed since the CSMS signed it. */
  failedRenewals: number;
  /** The charger changes back and forth between two certificates (reason of its last run). */
  alternating: boolean;
}

export function certificateHealth(facts: CertificateFacts, now: Date): CertificateHealth {
  if (!facts.hasCertificate) return 'none';
  const left = facts.validTo == null ? Infinity : facts.validTo.getTime() - now.getTime();
  if (left <= 0) return 'expired';
  if (facts.renewal !== 'csms') {
    return left <= RENEWAL_FAILED_DAYS * DAY_MS ? 'expiring_soon' : 'valid';
  }
  const late = facts.renewAutomatically && left <= RENEWAL_FAILED_DAYS * DAY_MS;
  if (facts.alternating || facts.failedRenewals >= RENEWAL_FAILED_TRIES || late) {
    return 'renewal_failed';
  }
  return left <= RENEWAL_WINDOW_DAYS.to * DAY_MS ? 'expiring_soon' : 'valid';
}

/** SQL expressions of the facts, in the same order of meaning. Names of the caller's own query only. */
export type CertificateFactsSql = Record<keyof CertificateFacts, string>;

/** `certificateHealth` as an SQL expression (text). `renewal` yields the same three words. */
export function certificateHealthSql(facts: CertificateFactsSql): string {
  const within = (days: number): string =>
    `${facts.validTo} <= now() + interval '${String(days * 24)} hours'`;
  return `CASE
    WHEN NOT (${facts.hasCertificate}) THEN 'none'
    WHEN ${facts.validTo} <= now() THEN 'expired'
    WHEN ${facts.renewal} <> 'csms' THEN
      CASE WHEN ${within(RENEWAL_FAILED_DAYS)} THEN 'expiring_soon' ELSE 'valid' END
    WHEN ${facts.alternating} OR ${facts.failedRenewals} >= ${String(RENEWAL_FAILED_TRIES)}
      OR (${facts.renewAutomatically} AND ${within(RENEWAL_FAILED_DAYS)}) THEN 'renewal_failed'
    WHEN ${within(RENEWAL_WINDOW_DAYS.to)} THEN 'expiring_soon'
    ELSE 'valid'
  END`;
}

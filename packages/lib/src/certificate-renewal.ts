// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// When the CSMS renews the certificate of a charger by itself. Pure: certificate-renewal.ts of the
// services reads the facts and opens the runs.

import { RENEWAL_WINDOW_DAYS } from './certificate-health.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How long the authority of the CSMS makes a charger certificate valid, never past its own end. A
 * charger may be without power for a season; blocking works in the database at once.
 */
export const CHARGER_CERTIFICATE_DAYS = 365;
/** Automatic renewals that work at the same time, over all chargers. */
export const MAX_AUTOMATIC_RENEWALS = 20;
/** The end is near: a failed renewal is tried again every day, and a lost charger holds none back. */
export const URGENT_RENEWAL_DAYS = 14;
/** A new certificate has to last at least this much longer. */
const WORTH_DAYS = 7;

/** A number from 0 up to 1 for a text: every bit of the text changes it (FNV-1a, then mixed). */
function fraction(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/**
 * The moment the renewal of a certificate may start: between 90 and 60 days before its end, by the
 * id of the charger, so chargers installed on one day do not renew on one day. A short certificate
 * starts after half of its life at the earliest and leaves a third of it.
 */
export function renewalStart(stationId: string, validFrom: Date, validTo: Date): Date {
  const life = validTo.getTime() - validFrom.getTime();
  const first = Math.min(RENEWAL_WINDOW_DAYS.from * DAY_MS, life / 2);
  const last = Math.min(RENEWAL_WINDOW_DAYS.to * DAY_MS, life / 3);
  return new Date(validTo.getTime() - last - (first - last) * fraction(stationId));
}

export interface RenewalFacts {
  stationId: string;
  validFrom: Date;
  validTo: Date;
  /** Stored when it was signed; null on a certificate from before. */
  renewAfter: Date | null;
  /** Renewals that failed since it was signed. */
  failed: number;
  /** When the last renewal since then ended without a new certificate, cancelled ones included. */
  lastEndedAt: Date | null;
  /** The end of the authority that signs now. */
  authorityEnds: Date;
}

/** When the next renewal may start; null while a new certificate would last no longer. */
export function renewalTryAt(facts: RenewalFacts, now: Date): Date | null {
  const { validTo, failed, lastEndedAt } = facts;
  const newEnd = Math.min(
    now.getTime() + CHARGER_CERTIFICATE_DAYS * DAY_MS,
    facts.authorityEnds.getTime(),
  );
  if (newEnd - validTo.getTime() < WORTH_DAYS * DAY_MS) return null;
  if (lastEndedAt == null) {
    return facts.renewAfter ?? renewalStart(facts.stationId, facts.validFrom, validTo);
  }
  const urgent = validTo.getTime() - lastEndedAt.getTime() <= URGENT_RENEWAL_DAYS * DAY_MS;
  return new Date(lastEndedAt.getTime() + (failed > 1 && !urgent ? 3 : 1) * DAY_MS);
}

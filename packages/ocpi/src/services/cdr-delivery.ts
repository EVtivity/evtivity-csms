// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a partner's answer to a CDR says about where the CDR is now.

import { trimTrailingSlashes } from '@evtivity/lib';
import { OcpiHttpError, type OcpiClient } from '../lib/ocpi-client.js';
import { OcpiStatusCode } from '../lib/ocpi-response.js';
import type { OcpiCdr } from '../types/ocpi.js';

/** Stored on the CDR when the partner has another CDR under its id; the CSMS words it. */
export const CDR_DIFFERS_AT_PARTNER = 'CDR_DIFFERS_AT_PARTNER';

export type CdrDelivery =
  | { outcome: 'accepted' }
  /** refused: the partner did not take it. unknown: it may have it. */
  | { outcome: 'refused' | 'unknown'; error: string };

/** Errors before the request left us: the partner cannot have the CDR. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH']);

function errorCode(err: unknown): string | null {
  for (let e: unknown = err, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return null;
}

const saysDuplicate = (message: string): boolean => /already|exist|duplicate/i.test(message);

/** The same amounts, whatever the partner added or left out around them. */
function samePrice(ours: unknown, theirs: unknown): boolean {
  if (ours == null || theirs == null || typeof ours !== 'object' || typeof theirs !== 'object') {
    return false;
  }
  const net = (price: object): unknown =>
    (price as { before_taxes?: unknown }).before_taxes ??
    (price as { excl_vat?: unknown }).excl_vat;
  return typeof net(ours) === 'number' && net(ours) === net(theirs);
}

function sameCdr(ours: OcpiCdr, theirs: Partial<OcpiCdr>): boolean {
  return (
    theirs.id === ours.id &&
    theirs.currency === ours.currency &&
    (theirs.credit ?? false) === (ours.credit ?? false) &&
    (theirs.credit_reference_id ?? null) === (ours.credit_reference_id ?? null) &&
    theirs.total_energy === ours.total_energy &&
    samePrice(ours.total_cost, theirs.total_cost)
  );
}

/** The CDR the partner has under our id: ours, another one, or no usable answer. */
async function atPartner(
  client: OcpiClient,
  url: string,
  cdr: OcpiCdr,
): Promise<'ours' | 'other' | 'no_answer'> {
  try {
    const reply = await client.get<Partial<OcpiCdr> | null>(
      `${trimTrailingSlashes(url)}/${encodeURIComponent(cdr.id)}`,
    );
    if (reply.status_code !== OcpiStatusCode.SUCCESS || reply.data?.id == null) return 'no_answer';
    return sameCdr(cdr, reply.data) ? 'ours' : 'other';
  } catch {
    // fail-open: a partner without the GET says nothing about the CDR
    return 'no_answer';
  }
}

/**
 * POSTs a CDR. The same stored CDR goes on every attempt, so a partner that
 * already has it (a lost answer) refuses it as a duplicate: it is asked for
 * the CDR, and counts as accepted when that is ours.
 */
export async function deliverCdr(
  client: OcpiClient,
  url: string,
  cdr: OcpiCdr,
): Promise<CdrDelivery> {
  let outcome: 'refused' | 'unknown';
  let error: string;
  try {
    const reply = await client.post(url, cdr);
    if (reply.status_code === OcpiStatusCode.SUCCESS) return { outcome: 'accepted' };
    const code: number = reply.status_code;
    error = `Partner rejected CDR: ${String(code)} ${reply.status_message}`;
    // 2xxx: the request was wrong. 3xxx: the partner failed on it, stored or not.
    outcome = code >= 2000 && code < 3000 ? 'refused' : 'unknown';
  } catch (err) {
    error = err instanceof Error ? err.message : 'CDR push failed';
    const code = errorCode(err);
    if (code != null && NOT_CONNECTED.has(code)) return { outcome: 'refused', error };
    if (!(err instanceof OcpiHttpError)) return { outcome: 'unknown', error };
    const { status } = err;
    outcome =
      status >= 400 && status < 500 && status !== 408 && status !== 409 ? 'refused' : 'unknown';
  }
  const found = await atPartner(client, url, cdr);
  if (found === 'ours') return { outcome: 'accepted' };
  if (found === 'other') return { outcome: 'unknown', error: CDR_DIFFERS_AT_PARTNER };
  return { outcome: saysDuplicate(error) ? 'unknown' : outcome, error };
}

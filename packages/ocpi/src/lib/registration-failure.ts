// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DrizzleQueryError } from 'drizzle-orm/errors';
import { blockedDestinationOf } from '@evtivity/lib';
import { OcpiHttpError } from './ocpi-client.js';

/**
 * Why a registration with a partner failed, as the code the sync log holds.
 * The partner page words each one in the operator's language
 * (`SYNC_REASONS` in RoamingPartnerDetail.tsx); the technical cause is in the
 * server log only.
 */
export type RegistrationFailureCode =
  | 'PARTNER_NOT_REACHED'
  | 'PARTNER_ADDRESS_NOT_ALLOWED'
  | 'PARTNER_REFUSED_TOKEN'
  | 'PARTNER_ANSWERED_WITH_ERROR'
  | 'PARTNER_ANSWER_UNUSABLE'
  | 'PARTNER_NO_COMMON_VERSION'
  | 'PARTNER_ALREADY_CONNECTED'
  | 'PARTNER_REGISTRATION_TOKEN_REQUIRED'
  | 'PARTNER_SUSPENDED'
  | 'PARTNER_CHANGED_DURING_REGISTRATION'
  | 'PARTNER_REGISTRATION_NOT_STORED'
  | 'PARTNER_REGISTRATION_FAILED';

/** A registration that ended for a known reason. The message is for the log. */
export class RegistrationFailure extends Error {
  constructor(
    readonly code: RegistrationFailureCode,
    message: string = code,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'RegistrationFailure';
  }
}

/** The code of a request that never got an answer from the partner, or null. */
export function unansweredCode(
  err: unknown,
): 'PARTNER_NOT_REACHED' | 'PARTNER_ADDRESS_NOT_ALLOWED' | null {
  if (blockedDestinationOf(err) != null) return 'PARTNER_ADDRESS_NOT_ALLOWED';
  if (!(err instanceof Error)) return null;
  // Our time limit aborts the request; fetch wraps every connection error in
  // a TypeError with the cause.
  if (err.name === 'AbortError') return 'PARTNER_NOT_REACHED';
  return err instanceof TypeError && err.cause != null ? 'PARTNER_NOT_REACHED' : null;
}

/** The code of a failed registration, for the sync log. */
export function registrationFailureCode(err: unknown): RegistrationFailureCode {
  if (err instanceof RegistrationFailure) return err.code;
  if (err instanceof OcpiHttpError) {
    if (err.status === 401 || err.status === 403) return 'PARTNER_REFUSED_TOKEN';
    return err.status >= 400 ? 'PARTNER_ANSWERED_WITH_ERROR' : 'PARTNER_ANSWER_UNUSABLE';
  }
  if (err instanceof DrizzleQueryError || (err instanceof Error && err.name === 'PostgresError')) {
    return 'PARTNER_REGISTRATION_NOT_STORED';
  }
  return unansweredCode(err) ?? 'PARTNER_REGISTRATION_FAILED';
}

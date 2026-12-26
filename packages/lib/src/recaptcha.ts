// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readCappedBody, ResponseTooLargeError } from './read-capped-body.js';

const VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';

/** Largest verify reply read; a real one is a few hundred bytes. */
export const RECAPTCHA_MAX_REPLY_BYTES = 16 * 1024;

export interface RecaptchaResult {
  success: boolean;
  score: number;
  action?: string;
  /** The host of the page the token was made on. */
  hostname?: string;
  errorCodes?: string[];
}

/**
 * What the token must have been made for: the action the
 * page ran it with, and one of the app hosts the page was served from. A token made on
 * another site with the same site key, or for another form, is refused.
 */
export interface RecaptchaExpectation {
  action: string;
  hostnames: readonly string[];
}

/** Longest wait for the reCAPTCHA verify endpoint. */
export const RECAPTCHA_VERIFY_TIMEOUT_MS = 10_000;

export async function verifyRecaptcha(
  token: string,
  secretKey: string,
  threshold: number,
  expected?: RecaptchaExpectation,
): Promise<RecaptchaResult> {
  const params = new URLSearchParams();
  params.set('secret', secretKey);
  params.set('response', token);

  const res = await fetch(VERIFY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    // A slow verify endpoint never holds a sign-in request for the
    // undici default (300 s); a timeout fails like a network error.
    signal: AbortSignal.timeout(RECAPTCHA_VERIFY_TIMEOUT_MS),
  });

  if (!res.ok) {
    return { success: false, score: 0, errorCodes: [`HTTP ${String(res.status)}`] };
  }

  let body: Buffer;
  try {
    body = await readCappedBody(res, RECAPTCHA_MAX_REPLY_BYTES);
  } catch (err) {
    // An oversized reply is refused like a failed check, never read whole.
    if (err instanceof ResponseTooLargeError) {
      return { success: false, score: 0, errorCodes: ['response-too-large'] };
    }
    throw err;
  }
  const data = JSON.parse(body.toString('utf8')) as {
    success: boolean;
    score?: number;
    action?: string;
    hostname?: string;
    'error-codes'?: string[];
  };

  const score = data.score ?? 0;
  const matches =
    expected == null ||
    (data.action === expected.action &&
      data.hostname != null &&
      expected.hostnames.includes(data.hostname.toLowerCase()));

  return {
    success: data.success && score >= threshold && matches,
    score,
    ...(data.action != null ? { action: data.action } : {}),
    ...(data.hostname != null ? { hostname: data.hostname } : {}),
    ...(data['error-codes'] != null ? { errorCodes: data['error-codes'] } : {}),
  };
}

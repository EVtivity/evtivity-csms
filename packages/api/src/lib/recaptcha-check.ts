// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger, FastifyReply } from 'fastify';
import { getRecaptchaConfig, type RecaptchaConfig } from '@evtivity/database';
import { decryptSettingOrNull, verifyRecaptcha } from '@evtivity/lib';
import { config as apiConfig } from './config.js';
import { portalUrls } from './portal-url.js';

/** The actions the CSMS and portal pages run reCAPTCHA with. */
export type RecaptchaAction = 'login' | 'register' | 'reset_password' | 'guest_start';

/**
 * The hosts the CSMS and portal pages are served from: CSMS_URL, the Company
 * Portal URL and PORTAL_URL.
 */
async function appHostnames(): Promise<string[]> {
  const hosts: string[] = [];
  for (const url of [apiConfig.CSMS_URL, ...(await portalUrls())]) {
    const parsed = URL.parse(url);
    if (parsed != null) hosts.push(parsed.hostname.toLowerCase());
  }
  return hosts;
}

/** The action of the check that runs before reCAPTCHA is switched on. */
const SETTINGS_CHECK_ACTION = 'settings_check';

/**
 * The reCAPTCHA settings in effect, null while it is off. Every sign-in page and every
 * check reads this: RECAPTCHA_DISABLED lets a locked out operator back in.
 */
export async function recaptchaInEffect(): Promise<RecaptchaConfig | null> {
  if (apiConfig.RECAPTCHA_DISABLED) return null;
  return getRecaptchaConfig();
}

/** Says in the log at every start that the way back in is still open. */
export function warnRecaptchaDisabled(log: Pick<FastifyBaseLogger, 'warn'>): void {
  if (!apiConfig.RECAPTCHA_DISABLED) return;
  log.warn(
    'RECAPTCHA_DISABLED is set: reCAPTCHA protects no sign-in, registration or guest start. Remove it once the keys in Settings > Security > reCAPTCHA work',
  );
}

/** Why a set of reCAPTCHA settings did not pass its check. */
export const RECAPTCHA_CHECK_REASONS = [
  'unreachable',
  'secret_key',
  'web_address',
  'score',
  'keys',
] as const;
export type RecaptchaCheckReason = (typeof RECAPTCHA_CHECK_REASONS)[number];

/**
 * Runs the real check of new reCAPTCHA settings: a token the administrator's browser made
 * with the Site Key, verified by Google with the Secret Key, as the next sign-in will be.
 * Null when it passed.
 */
export async function checkRecaptchaSettings(
  token: string,
  secretKey: string,
  threshold: number,
  log: FastifyBaseLogger,
): Promise<{ reason: RecaptchaCheckReason; score?: number; hostname?: string } | null> {
  const hostnames = await appHostnames();
  let result: Awaited<ReturnType<typeof verifyRecaptcha>>;
  try {
    result = await verifyRecaptcha(token, secretKey, threshold, {
      action: SETTINGS_CHECK_ACTION,
      hostnames,
    });
  } catch (err) {
    log.warn({ err }, 'The reCAPTCHA settings check could not reach Google, nothing is saved');
    return { reason: 'unreachable' };
  }
  if (result.success) return null;
  const codes = result.errorCodes ?? [];
  if (codes.some((code) => code.startsWith('HTTP ') || code === 'response-too-large')) {
    return { reason: 'unreachable' };
  }
  if (codes.some((code) => code.endsWith('-input-secret'))) return { reason: 'secret_key' };
  if (codes.length > 0 || result.action !== SETTINGS_CHECK_ACTION) return { reason: 'keys' };
  if (result.hostname == null || !hostnames.includes(result.hostname.toLowerCase())) {
    return {
      reason: 'web_address',
      ...(result.hostname != null ? { hostname: result.hostname } : {}),
    };
  }
  return { reason: 'score', score: result.score };
}

/**
 * Verify a reCAPTCHA token from a request body. Returns true when reCAPTCHA
 * is disabled or the token verified above the configured threshold. Returns
 * false after sending a 400 / 403 response when missing or rejected.
 *
 * Shared between operator login (POST /v1/auth/login) and the four portal
 * pre-auth endpoints (login, register, forgot-password, reset-password) so
 * the response shape stays in lockstep across realms.
 */
export async function checkRecaptcha(
  token: string | undefined,
  reply: FastifyReply,
  action: RecaptchaAction,
): Promise<boolean> {
  const config = await recaptchaInEffect();
  if (config == null) return true;
  if (token == null || token === '') {
    await reply
      .status(400)
      .send({ error: 'reCAPTCHA token is required', code: 'RECAPTCHA_REQUIRED' });
    return false;
  }
  const secretKey = decryptSettingOrNull(config.secretKeyEnc, apiConfig.SETTINGS_ENCRYPTION_KEY);
  // A secret this process cannot read is a misconfiguration. Fail closed (P9).
  if (secretKey == null) {
    throw new Error('reCAPTCHA is enabled but security.recaptcha.secretKeyEnc is not set');
  }
  const result = await verifyRecaptcha(token, secretKey, config.threshold, {
    action,
    hostnames: await appHostnames(),
  });
  if (!result.success) {
    await reply
      .status(403)
      .send({ error: 'reCAPTCHA verification failed', code: 'RECAPTCHA_FAILED' });
    return false;
  }
  return true;
}

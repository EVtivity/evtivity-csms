// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import { createLogger } from '@evtivity/lib';
import {
  COMPANY_PORTAL_URL_KEY,
  normalizePortalUrl,
  portalUrlAllowed,
  type PortalUrlRules,
} from '@evtivity/lib/portal-url';
import { db } from '../config.js';
import { settings } from '../schema/settings.js';

const logger = createLogger('portal-url-setting');

export { COMPANY_PORTAL_URL_KEY };

const TTL_MS = 60_000;
let cachedValue: string | null | undefined;
let cachedAt = 0;

export function clearCompanyPortalUrlCache(): void {
  cachedValue = undefined;
  cachedAt = 0;
}

/**
 * The Company Portal URL without a trailing slash. Null when unset, not a
 * valid portal URL (normalizePortalUrl), or on a read error with nothing
 * cached. Cached 60 s.
 */
export async function getCompanyPortalUrl(): Promise<string | null> {
  const now = Date.now();
  if (cachedValue !== undefined && now - cachedAt < TTL_MS) return cachedValue;
  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, COMPANY_PORTAL_URL_KEY));
    const url = normalizePortalUrl(row?.value ?? '');
    cachedValue = url != null && url !== '' ? url : null;
    cachedAt = now;
    return cachedValue;
  } catch (err) {
    logger.warn(
      { err, key: COMPANY_PORTAL_URL_KEY },
      'getCompanyPortalUrl failed, using the cached value or none',
    );
    return cachedValue ?? null;
  }
}

/**
 * The driver portal address portal links are built from: the Company Portal
 * URL when set, valid and allowed by `rules` (https only in production, a
 * loopback host excepted), else the process's PORTAL_URL (`fallback`),
 * without a trailing slash.
 */
export async function resolvePortalUrl(
  fallback: string,
  rules: PortalUrlRules = {},
): Promise<string> {
  const setting = await getCompanyPortalUrl();
  if (setting != null && portalUrlAllowed(setting, rules)) return setting;
  return fallback.trim().replace(/\/+$/, '');
}

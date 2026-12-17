// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { inArray } from 'drizzle-orm';
import { createLogger } from '@evtivity/lib';
import {
  WEB_PAYMENT_SETTING_DEFAULTS,
  WEB_PAYMENT_SETTING_KEYS,
  resolveWebPaymentSettings,
  type WebPaymentSettings,
} from '@evtivity/lib/web-payment-settings';
import { db } from '../config.js';
import { settings } from '../schema/settings.js';

const logger = createLogger('web-payment-settings');

const TTL_MS = 60_000;
let cachedValue: WebPaymentSettings | undefined;
let cachedAt = 0;

/** Drops the cached settings so the next read sees a just-saved value. */
export function clearWebPaymentSettingsCache(): void {
  cachedValue = undefined;
  cachedAt = 0;
}

/**
 * The dynamic QR code settings (Settings > Payment): the EVSE hold after a
 * valid scan and the defaults of a new setup. 60 s cache. A read error returns
 * the defaults, hold off included, never a cached hold: a failed read must not
 * make a station block local use.
 */
export async function getWebPaymentSettings(): Promise<WebPaymentSettings> {
  const now = Date.now();
  if (cachedValue !== undefined && now - cachedAt < TTL_MS) return cachedValue;
  try {
    const rows = await db
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(inArray(settings.key, [...WEB_PAYMENT_SETTING_KEYS]));
    const byKey: Record<string, unknown> = {};
    for (const row of rows) byKey[row.key] = row.value;
    cachedValue = resolveWebPaymentSettings(byKey);
    cachedAt = now;
    return cachedValue;
  } catch (err) {
    logger.warn({ err }, 'Web payment settings read failed, using the defaults with the hold off');
    return { ...WEB_PAYMENT_SETTING_DEFAULTS, holdEnabled: false };
  }
}

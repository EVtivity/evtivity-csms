// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { like } from 'drizzle-orm';
import {
  createLogger,
  MOBILE_APP_ANDROID_APP_LINKS_KEY,
  MOBILE_APP_ANDROID_PACKAGES_KEY,
  MOBILE_APP_IOS_APP_IDS_KEY,
  MOBILE_APP_URL_SCHEMES_KEY,
  parseAndroidAppLinks,
  parseMobileAppList,
  type MobileAppConfig,
  type MobileAppLinkConfig,
} from '@evtivity/lib';
import { db } from '../config.js';
import { settings } from '../schema/settings.js';

const logger = createLogger('mobile-app-settings');

// The operator's mobile app builds (`mobile.app.*` settings, see
// `@evtivity/lib` mobile-app.ts). Read on every app card setup, so cached.

const EMPTY: MobileAppConfig = { urlSchemes: [], androidPackageNames: [] };
const TTL_MS = 60_000;
let cache: MobileAppConfig | undefined;
let cachedAt = 0;

function parse(rows: { key: string; value: unknown }[]): MobileAppConfig {
  const map = new Map(rows.map((row) => [row.key, row.value]));
  return {
    urlSchemes:
      parseMobileAppList(MOBILE_APP_URL_SCHEMES_KEY, map.get(MOBILE_APP_URL_SCHEMES_KEY)) ?? [],
    androidPackageNames:
      parseMobileAppList(
        MOBILE_APP_ANDROID_PACKAGES_KEY,
        map.get(MOBILE_APP_ANDROID_PACKAGES_KEY),
      ) ?? [],
  };
}

/** The configured app builds (60 s cache). An unreadable setting allows no app. */
export async function getMobileAppConfig(): Promise<MobileAppConfig> {
  const now = Date.now();
  if (cache != null && now - cachedAt < TTL_MS) return cache;
  try {
    const rows = await db
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(like(settings.key, 'mobile.app.%'));
    cache = parse(rows);
    cachedAt = now;
    return cache;
  } catch (err) {
    // Fail closed: without the settings no app return URL is accepted, and
    // the next call retries the read.
    logger.warn(
      { err, key: 'mobile.app.*' },
      'getMobileAppConfig failed, using the cached value or no app builds',
    );
    return cache ?? EMPTY;
  }
}

const NO_LINKS: MobileAppLinkConfig = { iosAppIds: [], androidAppLinks: [] };
let linkCache: MobileAppLinkConfig | undefined;
let linkCachedAt = 0;

/**
 * The app builds that portal links may open (`mobile.app.iosAppIds`,
 * `mobile.app.androidAppLinks`, 60 s cache), for the two association files.
 * An invalid stored value reads as empty. A read failure answers the cached
 * value, else no app: the files are then not served and phones open the
 * portal in the browser.
 */
export async function getMobileAppLinkConfig(): Promise<MobileAppLinkConfig> {
  const now = Date.now();
  if (linkCache != null && now - linkCachedAt < TTL_MS) return linkCache;
  try {
    const rows = await db
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(like(settings.key, 'mobile.app.%'));
    const map = new Map(rows.map((row) => [row.key, row.value]));
    linkCache = {
      iosAppIds:
        parseMobileAppList(MOBILE_APP_IOS_APP_IDS_KEY, map.get(MOBILE_APP_IOS_APP_IDS_KEY)) ?? [],
      androidAppLinks: parseAndroidAppLinks(map.get(MOBILE_APP_ANDROID_APP_LINKS_KEY)) ?? [],
    };
    linkCachedAt = now;
    return linkCache;
  } catch (err) {
    logger.warn(
      { err, key: 'mobile.app.*' },
      'getMobileAppLinkConfig failed, using the cached value or no app builds',
    );
    return linkCache ?? NO_LINKS;
  }
}

export function clearMobileAppConfigCache(): void {
  cache = undefined;
  cachedAt = 0;
  linkCache = undefined;
  linkCachedAt = 0;
}

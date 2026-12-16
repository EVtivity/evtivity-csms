// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import { createLogger } from '@evtivity/lib';
import { LOCAL_CONTROLLER_SETTING_KEY } from '@evtivity/lib/local-controller';
import { db } from '../config.js';
import { settings } from '../schema/settings.js';

const logger = createLogger('local-controller-setting');

let cachedEnabled: boolean | undefined;
let cachedAt = 0;
const TTL_MS = 60_000;

/** Drop the cached switch so the next read sees a just-saved setting. */
export function clearLocalControllerSettingCache(): void {
  cachedEnabled = undefined;
  cachedAt = 0;
}

/**
 * True only while `localController.enabled` is stored as true (a missing row
 * reads off). A read error keeps the last cached value, else off.
 */
export async function isLocalControllerEnabled(): Promise<boolean> {
  const now = Date.now();
  if (cachedEnabled !== undefined && now - cachedAt < TTL_MS) return cachedEnabled;
  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, LOCAL_CONTROLLER_SETTING_KEY));
    cachedEnabled = row?.value === true;
    cachedAt = now;
    return cachedEnabled;
  } catch (err) {
    logger.warn(
      { err, key: LOCAL_CONTROLLER_SETTING_KEY },
      'isLocalControllerEnabled failed, using the cached value or off',
    );
    return cachedEnabled ?? false;
  }
}

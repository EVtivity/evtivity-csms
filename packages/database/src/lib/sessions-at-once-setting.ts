// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import { createLogger } from '@evtivity/lib';
import { isSessionsAtOnceValue } from '@evtivity/lib/sessions-at-once';
import { db } from '../config.js';
import { settings } from '../schema/settings.js';

const logger = createLogger('sessions-at-once-setting');

/** How many charging sessions one RFID card without its own value may run at once. */
export const SESSIONS_AT_ONCE_SETTING_KEY = 'rfid.sessionsAtOncePerCard';

let cachedValue: number | undefined;
let cachedAt = 0;
const TTL_MS = 60_000;

/** Drop the cached value so the next read sees a just-saved setting. */
export function clearSessionsAtOnceCache(): void {
  cachedValue = undefined;
  cachedAt = 0;
}

/**
 * The company sessions-at-once limit per RFID card, 1 when the row is missing.
 * A stored value that is not a whole number from 1 to 100 reads as 1 (warn).
 *
 * It decides how many sessions a card may start, so it fails closed: a read
 * error returns the last cached value, and with none it returns 1.
 */
export async function getSessionsAtOncePerCard(): Promise<number> {
  const now = Date.now();
  if (cachedValue !== undefined && now - cachedAt < TTL_MS) {
    return cachedValue;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, SESSIONS_AT_ONCE_SETTING_KEY));

    let value = 1;
    if (row != null) {
      if (isSessionsAtOnceValue(row.value)) {
        value = row.value;
      } else {
        logger.warn(
          { key: SESSIONS_AT_ONCE_SETTING_KEY },
          'Stored sessions at once value is not a whole number from 1 to 100, using 1',
        );
      }
    }
    cachedValue = value;
    cachedAt = now;
    return value;
  } catch (err) {
    logger.warn(
      { err, key: SESSIONS_AT_ONCE_SETTING_KEY },
      'getSessionsAtOncePerCard failed, using the cached value or 1',
    );
    return cachedValue ?? 1;
  }
}

// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { inArray } from 'drizzle-orm';
import { createLogger } from '@evtivity/lib';
import {
  LIST_PAGE_SIZE_DEFAULTS,
  LIST_PAGE_SIZE_DEVICES,
  LIST_PAGE_SIZE_SETTING_KEYS,
  isListPageSize,
  type ListPageSizes,
} from '@evtivity/lib/list-page-size';
import { db } from '../config.js';
import { settings } from '../schema/settings.js';

const logger = createLogger('list-page-size-setting');

let cachedValue: ListPageSizes | undefined;
let cachedAt = 0;
const TTL_MS = 60_000;

/** Drop the cached sizes so the next read sees a just-saved setting. */
export function clearListPageSizeCache(): void {
  cachedValue = undefined;
  cachedAt = 0;
}

/**
 * The rows per page of the CSMS and portal lists for each device class
 * (`system.listPageSize.desktop`, `.tablet`, `.mobile`). A missing row reads
 * as 10, a stored value that is not a whole number from 5 to 100 as 10
 * (warn). A display preference, so it fails open: a read error returns the
 * last cached sizes, and with none the defaults.
 */
export async function getListPageSizes(): Promise<ListPageSizes> {
  const now = Date.now();
  if (cachedValue !== undefined && now - cachedAt < TTL_MS) {
    return cachedValue;
  }

  try {
    const keys = LIST_PAGE_SIZE_DEVICES.map((device) => LIST_PAGE_SIZE_SETTING_KEYS[device]);
    const rows = await db
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(inArray(settings.key, keys));
    const sizes = { ...LIST_PAGE_SIZE_DEFAULTS };
    for (const device of LIST_PAGE_SIZE_DEVICES) {
      const key = LIST_PAGE_SIZE_SETTING_KEYS[device];
      const row = rows.find((r) => r.key === key);
      if (row == null) continue;
      if (isListPageSize(row.value)) {
        sizes[device] = row.value;
      } else {
        logger.warn({ key }, 'Stored list page size is not a whole number from 5 to 100, using 10');
      }
    }
    cachedValue = sizes;
    cachedAt = now;
    return sizes;
  } catch (err) {
    logger.warn({ err }, 'getListPageSizes failed, using the cached sizes or the defaults');
    return cachedValue ?? { ...LIST_PAGE_SIZE_DEFAULTS };
  }
}

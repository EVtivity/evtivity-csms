// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CACHE_INVALIDATE_CHANNEL } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { clearFreeVendCache } from '@evtivity/database';
import { invalidateAutochargeCaches } from './autocharge-invalidation.js';

/** The `cache_invalidate` message kind that clears the Free Vend reader in every other process. */
export const FREE_VEND_INVALIDATION_KIND = 'free_vend';

interface WarnLogger {
  warn: (obj: unknown, msg?: string) => void;
}

/**
 * After the commit of a Free Vend switch, before it is answered: this process
 * reads the new value at once, and every other API and OCPP process clears its
 * cache, so the next start at the site is free or priced as switched.
 * Fail-open: a cached value expires within 60 s anyway.
 */
export async function invalidateFreeVendCaches(log: WarnLogger): Promise<void> {
  clearFreeVendCache();
  try {
    await getPubSub().publish(
      CACHE_INVALIDATE_CHANNEL,
      JSON.stringify({ kind: FREE_VEND_INVALIDATION_KIND }),
    );
  } catch (err: unknown) {
    log.warn({ err }, 'Failed to publish the Free Vend cache invalidation');
  }
}

/**
 * After a station moved to another site (or was taken from one): the switches
 * of a site that are cached per station follow the new site at once.
 */
export async function invalidateStationSiteCaches(log: WarnLogger): Promise<void> {
  await Promise.all([invalidateFreeVendCaches(log), invalidateAutochargeCaches(log)]);
}

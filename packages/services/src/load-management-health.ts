// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ServiceLogger } from '@evtivity/lib';
import type { SiteLimitHealth } from '@evtivity/load-rules/station-limit-status';
import {
  siteLimitHealth,
  type SiteLimitHealthAllocation,
} from '@evtivity/load-rules/load-limit-views';

/** What the cycle allocated, for the health snapshot stored after its send. */
export interface CycleSeen {
  allocation?: SiteLimitHealthAllocation;
  nowMs?: number;
}

/** Stores a site's health, built by `derive` from the records the send left. */
export type StoreSiteHealth = (
  derive: (appliedAllocations: unknown) => SiteLimitHealth,
) => Promise<void>;

/**
 * Stores the site's limit health (`siteLimitHealth`, the derivation of the
 * Load Management tab) once the cycle's send is over, from the cycle's
 * allocation and the records the send left. It decides nothing, is not
 * awaited, so it never holds a send, and a failure only logs.
 */
export function storeHealthAfterSend(
  siteId: string,
  log: ServiceLogger,
  storeHealth: StoreSiteHealth | undefined,
  seen: CycleSeen,
): void {
  const { allocation, nowMs } = seen;
  if (storeHealth == null || allocation == null || nowMs == null) return;
  let stored: Promise<void>;
  try {
    stored = storeHealth((appliedAllocations) =>
      siteLimitHealth({ allocation, appliedAllocations, nowMs }),
    );
  } catch (err: unknown) {
    log.warn(
      { err, siteId },
      'Load management health not stored, the Dashboard shows the last one',
    );
    return;
  }
  void stored.catch((err: unknown) => {
    log.warn(
      { err, siteId },
      'Load management health not stored, the Dashboard shows the last one',
    );
  });
}

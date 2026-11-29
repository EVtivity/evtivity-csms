// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import {
  clearInterruptedLimitChecks,
  defaultLimitCheckDeps,
  type LimitCheckDeps,
} from '@evtivity/services/station-limit-check.service';

/**
 * Cron `limit-check-cleanup` (every 5 minutes): ends Charging Limit Check runs
 * nobody finished and clears the test profiles a station has not confirmed
 * cleared, once the station is online.
 */
export async function limitCheckCleanupHandler(
  log: Logger,
  deps: LimitCheckDeps = defaultLimitCheckDeps(log),
): Promise<void> {
  const result = await clearInterruptedLimitChecks(deps);
  if (result.abandoned > 0 || result.cleared > 0) {
    log.info(result, 'Charging Limit Check test profiles cleared');
  }
}

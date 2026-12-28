// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, count, eq, isNotNull } from 'drizzle-orm';
import { db, panels, sites } from '@evtivity/database';
import { AppError } from '@evtivity/lib';

/** Strategies a delegated panel's site may use (D6). */
export const LOCAL_CONTROLLER_STRATEGIES = ['equal_share', 'priority_based'] as const;

export function strategyUnsupported(): AppError {
  return new AppError(
    'Local controllers support Equal Share and station priority only',
    409,
    'LOCAL_CONTROLLER_STRATEGY_UNSUPPORTED',
  );
}

/** A Drizzle transaction. */
export type StrategyTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Locks the site row for a write of `site_load_management`; false when the
 * site is gone. FOR NO KEY UPDATE: it keeps out every other site lock, and
 * lets a foreign key check pass. The load management cycle holds the
 * `site_load_management` row while it inserts its log, whose foreign key takes
 * FOR KEY SHARE on the site. With FOR UPDATE here the two would wait for each
 * other.
 */
export async function lockSiteForSettings(tx: StrategyTx, siteId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: sites.id })
    .from(sites)
    .where(eq(sites.id, siteId))
    .for('no key update');
  return rows.length > 0;
}

/**
 * Takes the site row lock (the lock `setDelegatedPanel` and the joins and
 * leaves take) and refuses a strategy a delegated panel cannot run (D6). The
 * site strategy route calls it inside the transaction that writes the
 * strategy, so a delegation and a strategy change cannot pass each other's
 * check.
 */
export async function lockSiteAndAssertStrategy(
  tx: StrategyTx,
  siteId: string,
  strategy: string,
): Promise<void> {
  await lockSiteForSettings(tx, siteId);
  if ((LOCAL_CONTROLLER_STRATEGIES as readonly string[]).includes(strategy)) return;
  const [row] = await tx
    .select({ n: count() })
    .from(panels)
    .where(and(eq(panels.siteId, siteId), isNotNull(panels.localControllerId)));
  if ((row?.n ?? 0) > 0) throw strategyUnsupported();
}

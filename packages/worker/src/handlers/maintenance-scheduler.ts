// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { db, maintenanceEvents } from '@evtivity/database';
import type { Logger } from 'pino';
import {
  closeMissedWindows,
  enterMaintenance,
  exitMaintenance,
  queueLostStarts,
  queueUnfinishedMaintenance,
} from '@evtivity/services/maintenance.service';

const SYSTEM_ACTOR = { type: 'system' as const, label: 'maintenance-scheduler' };

// The station fan-out goes to the maintenance-fanout queue, never inline: the
// queue job takes the per-site lock (so a cron enter cannot interleave with an
// operator cancel, end or station edit), survives a worker restart, and keeps a
// slow fan-out from blocking the other cron jobs of this replica.
const FANOUT_OPTIONS = { detachSideEffects: true } as const;

/**
 * The minute job of the maintenance windows. Every step reads the state again and
 * writes with its own guard, so an outage, a second worker or an operator who
 * edits at the same moment never makes a step act on an older state. Order: ends
 * first (a window that starts when another ends takes over its stations), then
 * windows that are over before they could start, starts, and what is still open.
 */
export async function maintenanceSchedulerHandler(log: Logger): Promise<void> {
  const step = async (name: string, run: () => Promise<unknown>): Promise<number> => {
    try {
      const count = await run();
      return typeof count === 'number' ? count : 1;
    } catch (err) {
      log.warn({ err }, `maintenance-scheduler: ${name} failed`);
      return 0;
    }
  };

  const dueEnd = await db
    .select({ id: maintenanceEvents.id })
    .from(maintenanceEvents)
    .where(
      and(eq(maintenanceEvents.status, 'active'), lte(maintenanceEvents.plannedEndAt, sql`now()`)),
    );
  for (const { id } of dueEnd) {
    await step(`ending ${id}`, () =>
      exitMaintenance(id, SYSTEM_ACTOR, log, { ...FANOUT_OPTIONS, onlyWhenOver: true }),
    );
  }

  const missed = await step('closing missed windows', () => closeMissedWindows(log));

  // SELECT-only here. enterMaintenance performs the atomic status+started_at
  // transition inside its own guarded UPDATE, so its single-mutation contract
  // (and its `started_at IS NULL` re-entry guard) stays intact.
  const dueStart = await db
    .select({ id: maintenanceEvents.id })
    .from(maintenanceEvents)
    .where(
      and(
        eq(maintenanceEvents.status, 'scheduled'),
        lte(maintenanceEvents.plannedStartAt, sql`now()`),
        gt(maintenanceEvents.plannedEndAt, sql`now()`),
      ),
    );
  for (const { id } of dueStart) {
    await step(`starting ${id}`, () => enterMaintenance(id, SYSTEM_ACTOR, log, FANOUT_OPTIONS));
  }

  const restarted = await step('the check of lost starts', () => queueLostStarts(log));
  // What a session, a lost connection or a missing answer held back.
  const unfinished = await step('the check of unfinished windows', () =>
    queueUnfinishedMaintenance(log),
  );

  log.info(
    { activated: dueStart.length, ended: dueEnd.length, missed, restarted, unfinished },
    'maintenance-scheduler tick',
  );
}

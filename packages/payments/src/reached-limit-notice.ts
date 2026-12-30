// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { readFleetCreditLimit, readUsageLimits } from '@evtivity/database';
import type { ServiceLogger } from '@evtivity/lib';
import { dispatchFleetCreditLimitNotices } from './fleet-credit-notices.js';
import { dispatchUsageLimitNotices, type UsageNoticeSubject } from './fleet-usage-notices.js';

/** At most one read of a fleet's limits for a notice in this time. */
export const FLEET_CREDIT_THROTTLE_MS = 60_000;

/** What the per-fleet credit throttle bounds (plan S8, P6). */
export type FleetCreditThrottleKind =
  /** The running notice check (the fleet-wide exposure aggregate). */
  | 'notices'
  /** The running usage limit alert check of a fleet's sessions. */
  | 'usage';

/**
 * Per-fleet, in-process throttle of the fleet credit work a meter reading or a refused start triggers: each kind
 * runs at most once per interval and fleet.
 */
export class FleetCreditThrottle {
  private readonly lastAt = new Map<string, number>();

  constructor(private readonly intervalMs: number) {}

  due(kind: FleetCreditThrottleKind, fleetId: string, now: number): boolean {
    const last = this.lastAt.get(`${kind}:${fleetId}`);
    return last == null || now - last >= this.intervalMs;
  }

  mark(kind: FleetCreditThrottleKind, fleetId: string, now: number): void {
    this.lastAt.set(`${kind}:${fleetId}`, now);
  }
}

export interface ReachedLimitNoticeDeps {
  sql: postgres.Sql;
  logger: ServiceLogger;
  /** Notification template directories of the calling process. */
  templatesDirs: string[];
}

/** Refused starts have a throttle of their own: a reading just before must not swallow the notice. */
const refusedStarts = new FleetCreditThrottle(FLEET_CREDIT_THROTTLE_MS);

/**
 * Tells the fleet that a limit is used up after Authorize, StartTransaction or the portal refused a
 * start for it. No session starts then, so neither the payment gate nor a reading sends the notice: a limit
 * set at or below the use of the month would refuse every start without a word. The refusal names
 * one limit and hides the others, so both are read: the credit at most
 * once per fleet and minute in this process, the usage limits once per fleet, member and RFID card.
 * The claim of the notices keeps it to one per limit and
 * period. Fail-open, each read on its own: the refusal stands.
 */
export async function sendReachedLimitNotices(
  deps: ReachedLimitNoticeDeps,
  subject: UsageNoticeSubject & { fleetId: string },
  throttle: FleetCreditThrottle = refusedStarts,
  now: number = Date.now(),
): Promise<void> {
  const { sql, logger, templatesDirs } = deps;
  const { fleetId } = subject;
  const templates = { templatesDirs };
  const run = async (
    kind: 'usage' | 'notices',
    of: string,
    send: () => Promise<void>,
  ): Promise<void> => {
    if (!throttle.due(kind, of, now)) return;
    throttle.mark(kind, of, now);
    try {
      await send();
    } catch (err) {
      logger.warn(
        { err, fleetId, limit: kind === 'usage' ? 'usage' : 'credit' },
        'Notice of a used up fleet limit failed; the refusal stands',
      );
    }
  };
  // The usage limits of the member and of the RFID card differ from start to start.
  const usageOf = [fleetId, subject.driverId, subject.tokenId].join(':');
  await Promise.all([
    run('usage', usageOf, async () => {
      const usage = await readUsageLimits(sql, {
        tokenId: subject.tokenId,
        fleetId,
        driverId: subject.driverId,
      });
      if (usage != null) await dispatchUsageLimitNotices(usage, subject, templates, logger);
    }),
    run('notices', fleetId, async () => {
      const credit = await readFleetCreditLimit(sql, fleetId);
      if (credit != null) await dispatchFleetCreditLimitNotices(credit, templates, logger);
    }),
  ]);
}

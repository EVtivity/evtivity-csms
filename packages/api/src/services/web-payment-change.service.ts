// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AppError, createLogger } from '@evtivity/lib';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { chargingStations, db, stationWebPaymentChanges } from '@evtivity/database';

// The only writer of station_web_payment_changes, and the only place that
// decides who may change the dynamic QR codes of a station. One change per
// station runs at a time, across the station page, site batches and API processes. A claim is a
// lease on the database clock, so a stopped process frees its stations.

const logger = createLogger('web-payment-change');

/**
 * How long a claim holds without a renewal. Longer than one station command
 * (35 s), and every command renews it, so a command never outlives its claim.
 */
export const CHANGE_LEASE_SECONDS = 90;

export type WebPaymentChangeAction = 'enable' | 'disable';
export type WebPaymentChangeStatus = 'queued' | 'running' | 'done' | 'failed' | 'skipped';

/** Why a change failed or was skipped. */
export const WEB_PAYMENT_CHANGE_REASONS = [
  'already_on',
  'already_off',
  'offline',
  'ocpp_version',
  'not_supported',
  'refused',
  'no_answer',
  'moved',
  'interrupted',
  'error',
] as const;
export type WebPaymentChangeReason = (typeof WEB_PAYMENT_CHANGE_REASONS)[number];

export interface ChangeClaim {
  stationDbId: string;
  token: string;
}

export interface WebPaymentChangeView {
  action: WebPaymentChangeAction;
  status: WebPaymentChangeStatus;
  reason: WebPaymentChangeReason | null;
  /** When the change ended, else when it was requested, ISO 8601. */
  at: string;
}

export interface StationChange extends WebPaymentChangeView {
  batchId: string | null;
  /** The site the batch ran at, null for a change from the station page. */
  batchSiteId: string | null;
  requestedAt: Date;
  /**
   * An enable may have changed the secret at the station without the CSMS
   * knowing. Stays until a later change succeeds, a skipped one never clears it.
   */
  unconfirmed: boolean;
  /** When the station last answered that it has no dynamic QR codes. */
  notSupportedAt: Date | null;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const c = stationWebPaymentChanges;
const leaseEnd = sql`now() + make_interval(secs => ${CHANGE_LEASE_SECONDS})`;
const liveClaim = sql`(${c.status} IN ('queued', 'running') AND ${c.leaseUntil} > now())`;

// A new change replaces the row: an enable a stopped process left running may
// have reached the station, so that stays known.
const keepUnconfirmed = sql`(${c.unconfirmed} OR (${c.status} = 'running' AND ${c.action} = 'enable'))`;

export function changeInProgress(): AppError {
  return new AppError(
    'Another change of this station is in progress. Try again in a moment.',
    409,
    'STATION_CHANGE_IN_PROGRESS',
  );
}

/** Claims the station for one change now, or null while another change holds it. */
export async function claimChange(
  stationDbId: string,
  action: WebPaymentChangeAction,
): Promise<ChangeClaim | null> {
  const token = randomUUID();
  const row = {
    action,
    status: 'running',
    reason: null,
    batchId: null,
    batchSiteId: null,
    claimToken: token,
    leaseUntil: leaseEnd,
    requestedAt: sql`now()`,
    finishedAt: null,
    updatedAt: sql`now()`,
  };
  const claimed = await db
    .insert(c)
    .values({ stationId: stationDbId, ...row })
    .onConflictDoUpdate({
      target: c.stationId,
      set: { ...row, unconfirmed: keepUnconfirmed },
      setWhere: sql`NOT ${liveClaim}`,
    })
    .returning({ stationId: c.stationId });
  return claimed.length > 0 ? { stationDbId, token } : null;
}

export interface BatchEntry {
  stationDbId: string;
  /** Null queues the station; a reason records it as skipped. */
  skip: WebPaymentChangeReason | null;
}

/**
 * Records a batch in one statement: each station is queued, or skipped with its
 * reason. A station another change holds is left as it is and not returned.
 */
export async function queueBatch(
  batchId: string,
  siteId: string,
  action: WebPaymentChangeAction,
  entries: BatchEntry[],
): Promise<Set<string>> {
  if (entries.length === 0) return new Set();
  const recorded = await db
    .insert(c)
    .values(
      entries.map(({ stationDbId, skip }) => ({
        stationId: stationDbId,
        action,
        status: skip == null ? 'queued' : 'skipped',
        reason: skip,
        batchId,
        batchSiteId: siteId,
        claimToken: batchId,
        leaseUntil: skip == null ? leaseEnd : null,
        finishedAt: skip == null ? null : sql`now()`,
      })),
    )
    .onConflictDoUpdate({
      target: c.stationId,
      set: {
        action: sql`excluded.action`,
        status: sql`excluded.status`,
        reason: sql`excluded.reason`,
        batchId: sql`excluded.batch_id`,
        batchSiteId: sql`excluded.batch_site_id`,
        unconfirmed: keepUnconfirmed,
        claimToken: sql`excluded.claim_token`,
        leaseUntil: sql`excluded.lease_until`,
        requestedAt: sql`now()`,
        finishedAt: sql`excluded.finished_at`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`NOT ${liveClaim}`,
    })
    .returning({ stationId: c.stationId });
  return new Set(recorded.map((r) => r.stationId));
}

/** Starts a queued station of a batch, or null when its claim ended meanwhile. */
export async function startQueued(
  stationDbId: string,
  batchId: string,
): Promise<ChangeClaim | null> {
  const started = await db
    .update(c)
    .set({ status: 'running', leaseUntil: leaseEnd, updatedAt: sql`now()` })
    .where(
      and(
        eq(c.stationId, stationDbId),
        eq(c.claimToken, batchId),
        eq(c.status, 'queued'),
        liveClaim,
      ),
    )
    .returning({ stationId: c.stationId });
  return started.length > 0 ? { stationDbId, token: batchId } : null;
}

/** Keeps the waiting stations of a batch claimed while this process works through it. */
export async function renewQueued(batchId: string): Promise<void> {
  await db
    .update(c)
    .set({ leaseUntil: leaseEnd })
    .where(and(eq(c.claimToken, batchId), eq(c.status, 'queued'), liveClaim));
}

/** Ends the waiting stations of batches this process no longer works on. */
export async function interruptQueued(batchIds: string[]): Promise<void> {
  if (batchIds.length === 0) return;
  await db
    .update(c)
    .set({
      status: 'failed',
      reason: 'interrupted',
      leaseUntil: null,
      finishedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(and(inArray(c.claimToken, batchIds), eq(c.status, 'queued')));
}

/** Extends the claim before a station command. Throws when it is no longer held. */
export async function renewClaim(claim: ChangeClaim): Promise<void> {
  const held = await db
    .update(c)
    .set({ leaseUntil: leaseEnd })
    .where(and(eq(c.stationId, claim.stationDbId), eq(c.claimToken, claim.token), liveClaim))
    .returning({ stationId: c.stationId });
  if (held.length === 0) throw changeInProgress();
}

/**
 * Runs a write of the station's configuration in a transaction that locks the
 * claim, so a change that lost its claim never overwrites the newer one.
 */
export async function withHeldClaim<T>(
  claim: ChangeClaim,
  write: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const held = await tx
      .select({ stationId: c.stationId })
      .from(c)
      .where(and(eq(c.stationId, claim.stationDbId), eq(c.claimToken, claim.token), liveClaim))
      .for('update');
    if (held.length === 0) throw changeInProgress();
    return write(tx);
  });
}

/** What a result says about the station itself. A skipped change says nothing. */
function outcomeMarks(
  status: 'done' | 'failed' | 'skipped',
  reason: WebPaymentChangeReason | null,
): Record<string, unknown> {
  if (status === 'done') return { unconfirmed: false, notSupportedAt: null };
  if (status !== 'failed') return {};
  if (reason === 'not_supported') return { notSupportedAt: sql`now()` };
  // The enable may have reached the station: which secret it holds is not known.
  if (reason === 'no_answer' || reason === 'error') {
    return { unconfirmed: sql`(${c.unconfirmed} OR ${c.action} = 'enable')` };
  }
  return {};
}

/**
 * Stores the result of a change its claim still holds and refreshes the pages
 * that show it. Never throws: a result that cannot be stored reads as
 * interrupted once the lease ends.
 */
export async function finishChange(
  claim: ChangeClaim,
  status: 'done' | 'failed' | 'skipped',
  reason: WebPaymentChangeReason | null,
): Promise<void> {
  try {
    const [row] = await db
      .update(c)
      .set({
        status,
        reason,
        leaseUntil: null,
        finishedAt: sql`now()`,
        updatedAt: sql`now()`,
        ...outcomeMarks(status, reason),
      })
      .where(
        and(
          eq(c.stationId, claim.stationDbId),
          eq(c.claimToken, claim.token),
          eq(c.status, 'running'),
        ),
      )
      .returning({
        siteId: sql<
          string | null
        >`(SELECT cs.site_id FROM ${chargingStations} cs WHERE cs.id = ${c.stationId})`,
      });
    if (row != null) announceChange(row.siteId, claim.stationDbId);
  } catch (err: unknown) {
    logger.warn(
      { err, stationId: claim.stationDbId },
      'Storing the result of a dynamic QR code change failed, it will read as interrupted',
    );
  }
}

/** Refreshes the site QR Codes tab and the station card. Ids only, never awaited. */
export function announceChange(siteId: string | null, stationDbId: string | null): void {
  announceCsmsEvent(`station.webPayments:${stationDbId ?? siteId ?? ''}`, {
    eventType: 'station.webPayments',
    stationId: stationDbId,
    siteId,
    sessionId: null,
  });
}

/**
 * The newest change of each station. A claim whose lease ended (a stopped
 * process) reads as failed and interrupted: the one place that decides it.
 */
export async function readChanges(stationDbIds: string[]): Promise<Map<string, StationChange>> {
  if (stationDbIds.length === 0) return new Map();
  const rows = await db
    .select({
      stationId: c.stationId,
      action: c.action,
      status: c.status,
      reason: c.reason,
      batchId: c.batchId,
      batchSiteId: c.batchSiteId,
      unconfirmed: c.unconfirmed,
      notSupportedAt: c.notSupportedAt,
      requestedAt: c.requestedAt,
      finishedAt: c.finishedAt,
      live: sql<boolean>`${liveClaim}`,
    })
    .from(c)
    .where(inArray(c.stationId, stationDbIds));
  return new Map(
    rows.map((r) => {
      const interrupted = (r.status === 'queued' || r.status === 'running') && !r.live;
      return [
        r.stationId,
        {
          action: r.action as WebPaymentChangeAction,
          status: interrupted ? 'failed' : (r.status as WebPaymentChangeStatus),
          reason: interrupted ? 'interrupted' : (r.reason as WebPaymentChangeReason | null),
          at: (r.finishedAt ?? r.requestedAt).toISOString(),
          batchId: r.batchId,
          batchSiteId: r.batchSiteId,
          requestedAt: r.requestedAt,
          unconfirmed:
            r.unconfirmed || (interrupted && r.status === 'running' && r.action === 'enable'),
          notSupportedAt: r.notSupportedAt,
        },
      ];
    }),
  );
}

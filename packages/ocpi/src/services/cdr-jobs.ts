// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The `ocpi-cdrs` BullMQ queue, owned by the OCPI server (producer and
// consumer), so no other process imports OCPI code. It holds every OCPI
// background job (the Redis user of the OCPI server may use this queue only):
//
// - `cdr` (jobId `cdr-<sessionId>`, `cdr-<sessionId>-r<n>` after the n-th
//   operator reissue): issue the CDR of a completed CPO session and add its
//   `cdr-push`. Added by the session push job after it pushes a
//   completed session, by the push listener for an operator reissue (every
//   OCPI replica adds the same jobId, so one job runs), and by the sweep.
// - `cdr-sweep` (job scheduler, every 5 minutes): adds `cdr` jobs for
//   completed sessions of the last 30 days, and reissued sessions of any age,
//   without a live CDR (a lost pub/sub message, an OCPI restart, an outage
//   longer than a day), oldest first; `cdr-push` jobs for stored CDRs still
//   pending after 10 minutes, or failed with attempts left and none for an
//   hour, at a partner with a CDRs receiver (an operator credit or retry, a lost
//   push or retry) that can go on now (`nextCdrStep`);
//   `legacy-evse-removal` and `fleet-card-invalidation` jobs. It also prunes `ocpi_removed_evses` past
//   the retention period, and runs one step of the one-time CDR backfill
//   (`runCdrBackfillStep`).
// - `cdr-push` (deduplicated by `cdr-push-<ocpiCdrId>`): POST a stored CDR.
//   One runs at a time per CDR; one asked for while it runs runs after it, and
//   an operator retry takes the place of an attempt that waits.
// - `cdr-next` (no fixed id): look which CDRs of a session can go on now and
//   add their `cdr-push`. For a change outside a push, such as a credit an
//   operator settled: a fixed id could meet a job that looked before the change.
// - `push-*`: the location, session, tariff and token pushes
//   (push.service.ts), deduplicated per object and partner.
// - `legacy-evse-removal` (jobId `legacy-evse-removal-<partnerId>`): sends
//   REMOVED once per partner for the EVSE uids published before v0.1.32.
// - `fleet-card-invalidation` (jobId `fleet-card-invalidation-<partnerId>`):
//   pushes the fleet RFID cards members held before v0.1.53 as valid = false
//   once per partner with a Tokens receiver. Removed when done or failed, so
//   the sweep adds it again until the partner is marked.

import { Queue, Worker } from 'bullmq';
import type { ConnectionOptions, Job } from 'bullmq';
import { and, asc, between, eq, gt, gte, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import {
  db,
  chargingSessions,
  isRoamingEnabled,
  loadCdrChains,
  nextCdrStep,
  ocpiCdrBackfill,
  ocpiCdrs,
  pruneRemovedOcpiEvses,
  ocpiPartnerEndpoints,
  ocpiPartners,
  ocpiRoamingSessions,
  inOperatorStation,
} from '@evtivity/database';
import { createBullMQConnection, createLogger, logBullMQErrors } from '@evtivity/lib';
import { partnerMayUse } from '../lib/partner-roles.js';
import { issueSessionCdr, readyCdrsOfSession, pushCdr } from './cdr.service.js';
import {
  isPushJobName,
  processPushJob,
  pushJobOptions,
  pushFleetCardInvalidation,
  pushLegacyEvseRemoval,
  repeatPartnerObjects,
} from './push.service.js';
import type { PushJobSink } from './push.service.js';

const logger = createLogger('ocpi-cdr-jobs');

export const OCPI_CDR_QUEUE = 'ocpi-cdrs';

/** A CDR is issued a minute after the session push, so late cost updates land first. */
export const CDR_DELAY_MS = 60_000;
const SWEEP_EVERY_MS = 5 * 60_000;
/**
 * The sweep covers sessions that ended between 2 minutes and 30 days ago
 * (a reissued session at any age), and CDRs still pending 10 minutes after
 * they were stored.
 */
const SWEEP_MIN_AGE_MS = 2 * 60_000;
const SWEEP_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const SWEEP_PENDING_PUSH_AGE_MS = 10 * 60_000;
const SWEEP_BATCH = 500;
/** A failed CDR with no attempt for this long has no job any more (its longest wait is 32 minutes). */
const SWEEP_FAILED_AGE_MS = 60 * 60_000;
/** Pages of pending CDRs one sweep looks through for ready ones. */
const SWEEP_MAX_PAGES = 40;
/** The one-time backfill covers sessions that ended this long before its cutoff. */
export const BACKFILL_WINDOW_DAYS = 30;
/** Backfill sessions scheduled per sweep tick (every 5 minutes), at most 600 an hour. */
const BACKFILL_BATCH = 50;
/** Spacing of the backfill jobs of one tick, so partners get one CDR every few seconds. */
const BACKFILL_SPACING_MS = 5_000;

/**
 * The jobId of a session's CDR job. `generation` counts the session's
 * superseded CDRs: a reissue gets a new jobId, while every add of the same
 * generation (replicas, sweep) is one job.
 */
export function cdrJobId(sessionId: string, generation = 0): string {
  return generation > 0 ? `cdr-${sessionId}-r${String(generation)}` : `cdr-${sessionId}`;
}

/** The deduplication id of a CDR push. */
export function cdrPushId(ocpiCdrId: string): string {
  return `cdr-push-${ocpiCdrId}`;
}

export function fleetCardInvalidationJobId(partnerId: string): string {
  return `fleet-card-invalidation-${partnerId}`;
}

export function legacyRemovalJobId(partnerId: string): string {
  return `legacy-evse-removal-${partnerId}`;
}

export function createOcpiCdrQueue(connection: ConnectionOptions): Queue {
  return new Queue(OCPI_CDR_QUEUE, {
    connection,
    defaultJobOptions: {
      // Completed jobs are kept longer than the sweep window, so their jobId
      // still dedups a re-add from the sweep or a later session push.
      removeOnComplete: { age: 2 * 24 * 60 * 60 },
      removeOnFail: { age: 7 * 24 * 60 * 60 },
    },
  });
}

/** Schedules the CDR of a session (idempotent per session and generation, P7). */
export async function scheduleSessionCdr(
  queue: Queue,
  sessionId: string,
  delayMs = CDR_DELAY_MS,
  generation = 0,
): Promise<void> {
  const jobId = cdrJobId(sessionId, generation);
  // A job that failed for good (the final cost came too late) frees its id.
  const earlier = (await queue.getJob(jobId)) as Job | undefined;
  if (earlier != null && (await earlier.isFailed())) await earlier.remove();
  await queue.add(
    'cdr',
    { sessionId },
    {
      jobId,
      delay: delayMs,
      ...CDR_RETRIES,
    },
  );
}

/** The attempts of a job that reaches a partner or decides about its CDRs. */
const CDR_RETRIES = { attempts: 8, backoff: { type: 'exponential', delay: 30_000 } };

/**
 * Schedules the POST of a stored CDR, one job per CDR. BullMQ drops an add under
 * an id that exists. `ask`:
 * - `next`: one asked for while the push runs is kept and runs after it, since
 *   the push may have looked before the change.
 * - `retry` (an operator): also takes the place of an attempt that waits. Its
 *   stamp makes the job id, so the same click from another OCPI server adds
 *   nothing while the first one's job exists, also when that one waits already.
 * - `sweep`: dropped while any push of the CDR exists; the next sweep asks again.
 */
export async function scheduleCdrPush(
  queue: Queue,
  ocpiCdrId: string,
  { ask = 'next', stamp, attempts = CDR_RETRIES.attempts }: CdrPushRequest = {},
): Promise<void> {
  const id = cdrPushId(ocpiCdrId);
  // Versions before v0.1.57 used it as the job id. One that still runs or
  // waits sends the CDR itself: two would POST it side by side.
  const earlier = (await queue.getJob(id)) as Job | undefined;
  if (earlier != null && !(await earlier.isFailed()) && !(await earlier.isCompleted())) {
    if (ask !== 'retry' || !(await earlier.isDelayed())) return;
    await earlier.remove();
  }
  await queue.add(
    'cdr-push',
    { cdrId: ocpiCdrId },
    {
      ...CDR_RETRIES,
      attempts,
      ...(stamp != null ? { jobId: `${id}-${stamp}` } : {}),
      deduplication: {
        id,
        ...(ask !== 'sweep' ? { keepLastIfActive: true } : {}),
        ...(ask === 'retry' ? { replace: true } : {}),
      },
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}

interface CdrPushRequest {
  ask?: 'next' | 'retry' | 'sweep';
  /** Of a `retry`: the time of the click. */
  stamp?: string;
  attempts?: number;
}

/** Asks which CDRs of the CDR's session can go on now (`cdr-next`). */
export async function scheduleNextCdrs(queue: Queue, ocpiCdrId: string): Promise<void> {
  await queue.add(
    'cdr-next',
    { cdrId: ocpiCdrId },
    { ...CDR_RETRIES, removeOnComplete: true, removeOnFail: true },
  );
}

/** The push sink of the queue: push jobs with their deduplication id, and the CDR jobs. */
export function queuePushSink(queue: Queue): PushJobSink {
  return {
    add: async (name, data, deduplicationId) => {
      await queue.add(name, data, pushJobOptions(deduplicationId));
    },
    scheduleCdr: (sessionId, generation) => scheduleSessionCdr(queue, sessionId, 0, generation),
    pushStoredCdr: (ocpiCdrId, retry) =>
      retry != null
        ? scheduleCdrPush(queue, ocpiCdrId, { ask: 'retry', stamp: retry })
        : scheduleNextCdrs(queue, ocpiCdrId),
  };
}

/**
 * Issues the session's CDR and returns its id for its `cdr-push`, or null when
 * the session gets none. A run after an earlier one returns the stored CDR.
 */
export async function runCdrJob(sessionId: string): Promise<string | null> {
  const issued = await issueSessionCdr(sessionId);
  if (issued.status === 'cost_missing') {
    throw new Error(`The final cost of session ${sessionId} is not stored yet`);
  }
  if (issued.status !== 'created' && issued.status !== 'existing') {
    logger.debug({ sessionId, status: issued.status }, 'No CDR for session');
    return null;
  }
  return issued.cdrId;
}

/**
 * POSTs a stored CDR; a failed POST throws so BullMQ retries. The CDR when
 * others of its session may go on now, else null. `again`: an earlier attempt of
 * this job failed. A new job leaves a failed CDR alone, so a request kept while
 * a push ran starts no second series of attempts.
 */
export async function runCdrPushJob(ocpiCdrId: string, again = false): Promise<string | null> {
  const pushed = await pushCdr(ocpiCdrId, again);
  if (pushed === 'failed') throw new Error(`CDR ${ocpiCdrId} push failed`);
  if (pushed === 'running') throw new Error(`Another request for CDR ${ocpiCdrId} has not ended`);
  return pushed === 'no_receiver' || pushed === 'not_found' ? null : ocpiCdrId;
}

/** After a step of one CDR: the CDRs of its session that can go on (`nextCdrStep`), itself too. */
async function scheduleReadyCdrs(queue: Queue, cdrId: string): Promise<void> {
  for (const ocpiCdrId of await readyCdrsOfSession(cdrId)) {
    await scheduleCdrPush(queue, ocpiCdrId);
  }
}

/**
 * Sends REMOVED for the partner's pre-v0.1.32 EVSE uids, then marks the
 * partner done. Nothing is marked when the partner has no locations receiver
 * or token yet.
 */
export async function runLegacyEvseRemovalJob(partnerId: string): Promise<void> {
  const sent = await pushLegacyEvseRemoval(partnerId);
  if (sent == null) return;
  await db
    .update(ocpiPartners)
    .set({ legacyEvseUidsRemovedAt: new Date() })
    .where(and(eq(ocpiPartners.id, partnerId), isNull(ocpiPartners.legacyEvseUidsRemovedAt)));
  logger.info({ partnerId, sent }, 'Legacy EVSE uids removed at partner');
}

/**
 * Pushes every member-held fleet RFID card to the partner as valid = false
 * once, then marks the partner done. Nothing is marked when the partner has
 * no Tokens receiver or token yet (it pulls, or the next sweep tries again).
 */
export async function runFleetCardInvalidationJob(partnerId: string): Promise<void> {
  const sent = await pushFleetCardInvalidation(partnerId);
  if (sent == null) return;
  await db
    .update(ocpiPartners)
    .set({ fleetCardsInvalidatedAt: new Date() })
    .where(and(eq(ocpiPartners.id, partnerId), isNull(ocpiPartners.fleetCardsInvalidatedAt)));
  logger.info({ partnerId, sent }, 'Fleet cards pushed as invalid to partner');
}

/**
 * One step of the one-time CDR backfill:
 * completed roaming sessions that ended in the BACKFILL_WINDOW_DAYS before
 * the cutoff (the time migration 0141 ran) get their CDR through the same
 * `cdr-<sessionId>` jobs, so a session the sweep already scheduled is not
 * scheduled twice, and `issueSessionCdr` never issues a second CDR. Each step
 * takes the next BACKFILL_BATCH sessions after the cursor (ended_at, id),
 * schedules them BACKFILL_SPACING_MS apart, then advances the cursor; a
 * crash re-schedules at most one batch, which the jobIds dedup. An empty
 * step marks the backfill completed, and it never runs again. Recipient and
 * P5 rules are the job's (session's eMSP only, completed sessions only).
 */
export async function runCdrBackfillStep(queue: Queue): Promise<void> {
  const [state] = await db.select().from(ocpiCdrBackfill).where(eq(ocpiCdrBackfill.id, 1)).limit(1);
  if (state == null || state.completedAt != null) return;

  const from = new Date(state.cutoffAt.getTime() - BACKFILL_WINDOW_DAYS * 24 * 60 * 60_000);
  const cursor =
    state.cursorEndedAt != null && state.cursorSessionId != null
      ? sql`(${chargingSessions.endedAt}, ${chargingSessions.id}) > (${state.cursorEndedAt}, ${state.cursorSessionId})`
      : sql`true`;
  const sessions = await db
    .select({ sessionId: chargingSessions.id, endedAt: chargingSessions.endedAt })
    .from(ocpiRoamingSessions)
    .innerJoin(chargingSessions, eq(chargingSessions.id, ocpiRoamingSessions.chargingSessionId))
    .where(
      and(
        eq(chargingSessions.status, 'completed'),
        // A conformance test station's session gets no CDR (cpoSessionLink).
        inOperatorStation(chargingSessions.stationId),
        gte(chargingSessions.endedAt, from),
        lt(chargingSessions.endedAt, state.cutoffAt),
        cursor,
        sql`NOT EXISTS (
          SELECT 1 FROM ocpi_cdrs c
          WHERE c.charging_session_id = ${chargingSessions.id} AND c.is_credit = false
        )`,
      ),
    )
    .orderBy(asc(chargingSessions.endedAt), asc(chargingSessions.id))
    .limit(BACKFILL_BATCH);

  const last = sessions[sessions.length - 1];
  if (last?.endedAt == null) {
    await db
      .update(ocpiCdrBackfill)
      .set({ completedAt: new Date() })
      .where(and(eq(ocpiCdrBackfill.id, 1), isNull(ocpiCdrBackfill.completedAt)));
    logger.info('One-time CDR backfill completed');
    return;
  }
  for (const [i, { sessionId }] of sessions.entries()) {
    await scheduleSessionCdr(queue, sessionId, i * BACKFILL_SPACING_MS);
  }
  await db
    .update(ocpiCdrBackfill)
    .set({ cursorEndedAt: last.endedAt, cursorSessionId: last.sessionId })
    .where(eq(ocpiCdrBackfill.id, 1));
  logger.info({ sessions: sessions.length }, 'CDR backfill scheduled a batch');
}

/**
 * When the last attempt of a failed CDR ended, or an earlier time: a reissue
 * moves `updated_at` of the CDR it replaces, and says nothing about attempts.
 */
const lastAttemptAt = sql`(CASE WHEN ${ocpiCdrs.supersededAt} = ${ocpiCdrs.updatedAt}
  THEN ${ocpiCdrs.createdAt} ELSE ${ocpiCdrs.updatedAt} END)`;

/** Sets a failed CDR back to pending for the attempts that were left; never a held credit. */
async function resumeFailedCdr(ocpiCdrId: string): Promise<boolean> {
  const rows = await db
    .update(ocpiCdrs)
    .set({ pushStatus: 'pending', updatedAt: new Date() })
    .where(
      and(
        eq(ocpiCdrs.ocpiCdrId, ocpiCdrId),
        isNotNull(ocpiCdrs.chargingSessionId),
        eq(ocpiCdrs.pushStatus, 'failed'),
        isNull(ocpiCdrs.heldAt),
      ),
    )
    .returning({ id: ocpiCdrs.id });
  return rows.length > 0;
}

interface CdrToPush {
  ocpiCdrId: string;
  /** Requests left of the ones a CDR gets without an operator. */
  attempts: number;
}

/**
 * Stored CDRs that can go on now (`nextCdrStep`) and have no job any more:
 * pending for 10 minutes, or failed with attempts left and none for an hour, at
 * partners with a CDRs receiver (a partner without one reads them). Pages past
 * the ones that wait, so those never keep a ready one out of the batch. A
 * failed one counts only when this version sent it, and since the credentials
 * the partner has now: one an earlier version gave up on, or of a registration
 * before this one, may be settled, and an operator decides.
 */
async function readyCdrs(now: Date): Promise<CdrToPush[]> {
  const ready: CdrToPush[] = [];
  let after = 0;
  for (let page = 0; page < SWEEP_MAX_PAGES && ready.length < SWEEP_BATCH; page++) {
    const rows = await db
      .select({
        id: ocpiCdrs.id,
        ocpiCdrId: ocpiCdrs.ocpiCdrId,
        sessionId: ocpiCdrs.chargingSessionId,
        pushStatus: ocpiCdrs.pushStatus,
        pushAttempts: ocpiCdrs.pushAttempts,
        status: ocpiPartners.status,
        approvedRoles: ocpiPartners.approvedRoles,
      })
      .from(ocpiCdrs)
      .innerJoin(ocpiPartners, eq(ocpiPartners.id, ocpiCdrs.partnerId))
      .where(
        and(
          isNotNull(ocpiCdrs.chargingSessionId),
          isNull(ocpiCdrs.heldAt),
          or(
            and(
              eq(ocpiCdrs.pushStatus, 'pending'),
              lt(ocpiCdrs.createdAt, new Date(now.getTime() - SWEEP_PENDING_PUSH_AGE_MS)),
            ),
            and(
              eq(ocpiCdrs.pushStatus, 'failed'),
              between(ocpiCdrs.pushAttempts, 1, CDR_RETRIES.attempts - 1),
              lt(ocpiCdrs.updatedAt, new Date(now.getTime() - SWEEP_FAILED_AGE_MS)),
              // A disconnect retires the token, so a later registration has a newer one.
              sql`EXISTS (
                SELECT 1 FROM ocpi_credentials_tokens t
                WHERE t.partner_id = ${ocpiCdrs.partnerId} AND t.direction = 'received'
                  AND t.is_active AND t.created_at <= ${lastAttemptAt}
              )`,
            ),
          ),
          gt(ocpiCdrs.id, after),
          sql`EXISTS (
            SELECT 1 FROM ocpi_partner_endpoints e
            WHERE e.partner_id = ${ocpiCdrs.partnerId}
              AND e.module = 'cdrs' AND e.interface_role = 'RECEIVER'
          )`,
        ),
      )
      .orderBy(asc(ocpiCdrs.id))
      .limit(SWEEP_BATCH);
    const chains = await loadCdrChains(rows.flatMap((r) => r.sessionId ?? []));
    for (const row of rows) {
      // It stays as it is until the partner may be sent CDRs (`pushCdr`).
      if (!partnerMayUse(row, 'cpo/cdrs')) continue;
      const step = nextCdrStep(chains.get(row.sessionId ?? '') ?? [], row.ocpiCdrId);
      if (step !== 'send' && step !== 'drop') continue;
      if (row.pushStatus === 'failed' && !(await failedToPending(row.id, row.pushAttempts))) {
        continue;
      }
      const attempts = Math.max(1, CDR_RETRIES.attempts - row.pushAttempts);
      ready.push({ ocpiCdrId: row.ocpiCdrId, attempts });
    }
    if (rows.length < SWEEP_BATCH) break;
    after = rows.at(-1)?.id ?? after;
  }
  return ready;
}

/** Sets a failed CDR back to pending, for its next attempts; false when it moved on meanwhile. */
async function failedToPending(id: number, attempts: number): Promise<boolean> {
  const rows = await db
    .update(ocpiCdrs)
    .set({ pushStatus: 'pending', updatedAt: new Date() })
    .where(
      and(
        eq(ocpiCdrs.id, id),
        eq(ocpiCdrs.pushStatus, 'failed'),
        eq(ocpiCdrs.pushAttempts, attempts),
      ),
    )
    .returning({ id: ocpiCdrs.id });
  return rows.length > 0;
}

/** Adds the jobs the sweep finds missing. Does nothing while roaming is off. */
export async function runCdrSweep(queue: Queue, now: Date = new Date()): Promise<void> {
  if (!(await isRoamingEnabled())) return;

  // Removed EVSEs past their retention period (served as REMOVED until then).
  await pruneRemovedOcpiEvses(now);
  await runCdrBackfillStep(queue);

  // Live CDR: not a credit, not superseded by an operator reissue. The
  // generation (superseded CDRs) picks the jobId of a reissue.
  const generation = sql<number>`(
    SELECT count(*)::int FROM ocpi_cdrs g
    WHERE g.charging_session_id = ${chargingSessions.id}
      AND g.is_credit = false AND g.superseded_at IS NOT NULL
  )`;
  const sessions = await db
    .select({ sessionId: chargingSessions.id, generation })
    .from(ocpiRoamingSessions)
    .innerJoin(chargingSessions, eq(chargingSessions.id, ocpiRoamingSessions.chargingSessionId))
    .where(
      and(
        eq(chargingSessions.status, 'completed'),
        // Not before its final cost is stored (issueSessionCdr).
        sql`(${chargingSessions.finalCostCents} IS NOT NULL OR ${chargingSessions.tariffId} IS NULL)`,
        // A conformance test station's session gets no CDR (cpoSessionLink),
        // so the sweep would schedule it again on every run.
        inOperatorStation(chargingSessions.stationId),
        lt(chargingSessions.endedAt, new Date(now.getTime() - SWEEP_MIN_AGE_MS)),
        sql`(${chargingSessions.endedAt} > ${new Date(now.getTime() - SWEEP_MAX_AGE_MS)} OR ${generation} > 0)`,
        sql`NOT EXISTS (
          SELECT 1 FROM ocpi_cdrs c
          WHERE c.charging_session_id = ${chargingSessions.id}
            AND c.is_credit = false AND c.superseded_at IS NULL
        )`,
      ),
    )
    // Oldest first: a backlog drains in order instead of the oldest sessions
    // aging out of the window.
    .orderBy(asc(chargingSessions.endedAt), asc(chargingSessions.id))
    .limit(SWEEP_BATCH);
  for (const { sessionId, generation: gen } of sessions) {
    await scheduleSessionCdr(queue, sessionId, 0, gen);
  }

  const open = await readyCdrs(now);
  for (const { ocpiCdrId, attempts } of open) {
    await scheduleCdrPush(queue, ocpiCdrId, { ask: 'sweep', attempts });
  }

  const repeated = await repeatPartnerObjects(queuePushSink(queue), now);

  const partners = await db
    .selectDistinct({ id: ocpiPartners.id })
    .from(ocpiPartners)
    .innerJoin(
      ocpiPartnerEndpoints,
      and(
        eq(ocpiPartnerEndpoints.partnerId, ocpiPartners.id),
        eq(ocpiPartnerEndpoints.module, 'locations'),
        eq(ocpiPartnerEndpoints.interfaceRole, 'RECEIVER'),
      ),
    )
    .where(and(eq(ocpiPartners.status, 'connected'), isNull(ocpiPartners.legacyEvseUidsRemovedAt)));
  for (const { id } of partners) {
    await queue.add(
      'legacy-evse-removal',
      { partnerId: id },
      {
        jobId: legacyRemovalJobId(id),
        attempts: 5,
        backoff: { type: 'exponential', delay: 60_000 },
      },
    );
  }

  // Fleet cards a member held before v0.1.53 were pushed valid: each partner
  // with a Tokens receiver that existed then gets them once as invalid. A
  // final failure frees the job id, so the next sweep adds it again.
  const fleetCardPartners = await db
    .selectDistinct({ id: ocpiPartners.id })
    .from(ocpiPartners)
    .innerJoin(
      ocpiPartnerEndpoints,
      and(
        eq(ocpiPartnerEndpoints.partnerId, ocpiPartners.id),
        eq(ocpiPartnerEndpoints.module, 'tokens'),
        eq(ocpiPartnerEndpoints.interfaceRole, 'RECEIVER'),
      ),
    )
    .where(and(eq(ocpiPartners.status, 'connected'), isNull(ocpiPartners.fleetCardsInvalidatedAt)));
  for (const { id } of fleetCardPartners) {
    await queue.add(
      'fleet-card-invalidation',
      { partnerId: id },
      {
        jobId: fleetCardInvalidationJobId(id),
        attempts: 5,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  if (
    sessions.length > 0 ||
    open.length > 0 ||
    repeated > 0 ||
    partners.length > 0 ||
    fleetCardPartners.length > 0
  ) {
    logger.info(
      {
        cdrs: sessions.length,
        openCdrs: open.length,
        repeated,
        legacyRemovals: partners.length,
        fleetCardInvalidations: fleetCardPartners.length,
      },
      'OCPI sweep scheduled jobs',
    );
  }
}

export async function processOcpiCdrJob(job: Job, queue: Queue): Promise<void> {
  if (isPushJobName(job.name)) {
    await processPushJob(job.name, job.data, {
      sink: queuePushSink(queue),
      onSessionCompleted: (sessionId) => scheduleSessionCdr(queue, sessionId),
    });
    return;
  }
  const data = job.data as { sessionId?: string; partnerId?: string; cdrId?: string };
  switch (job.name) {
    case 'cdr':
      if (data.sessionId != null) {
        // Its own job, so that no two jobs POST one CDR side by side.
        const cdrId = await runCdrJob(data.sessionId);
        if (cdrId == null) return;
        // A job of v0.1.56 POSTed the CDR itself and waited for its next attempt.
        const resumed = job.attemptsMade > 0 && (await resumeFailedCdr(cdrId));
        await scheduleCdrPush(
          queue,
          cdrId,
          resumed ? { attempts: Math.max(1, CDR_RETRIES.attempts - job.attemptsMade) } : {},
        );
      }
      return;
    case 'cdr-next':
      if (data.cdrId != null) await scheduleReadyCdrs(queue, data.cdrId);
      return;
    case 'cdr-push':
      if (data.cdrId != null) {
        const cdrId = await runCdrPushJob(data.cdrId, job.attemptsMade > 0);
        if (cdrId != null) await scheduleReadyCdrs(queue, cdrId);
      }
      return;
    case 'legacy-evse-removal':
      if (data.partnerId != null) await runLegacyEvseRemovalJob(data.partnerId);
      return;
    case 'fleet-card-invalidation':
      if (data.partnerId != null) await runFleetCardInvalidationJob(data.partnerId);
      return;
    case 'cdr-sweep':
      await runCdrSweep(queue);
      return;
    default:
      logger.warn({ name: job.name }, 'Unknown OCPI job');
  }
}

export interface OcpiCdrJobs {
  queue: Queue;
  /** For the push listener: adds the push and CDR jobs of an `ocpi_push` message. */
  pushSink: PushJobSink;
  stop: () => Promise<void>;
}

const SWEEP_SCHEDULER = 'ocpi-cdr-sweep';
const SWEEP_CHECK_EVERY_MS = 30_000;

async function scheduleSweep(queue: Queue): Promise<void> {
  await queue.upsertJobScheduler(SWEEP_SCHEDULER, { every: SWEEP_EVERY_MS }, { name: 'cdr-sweep' });
}

/**
 * Sets the sweep again when Redis lost it: a Redis without persistence that
 * restarts while this server runs is empty, and the sweep is what finds every
 * job lost with it.
 */
export async function ensureSweepScheduled(queue: Queue): Promise<void> {
  if ((await queue.getJobScheduler(SWEEP_SCHEDULER)) != null) return;
  logger.warn('The OCPI sweep is missing in Redis and is scheduled again');
  await scheduleSweep(queue);
}

/** Creates the queue, its sweep scheduler, and its worker (one Redis connection each). */
export async function startOcpiCdrJobs(redisUrl: string): Promise<OcpiCdrJobs> {
  const queue = logBullMQErrors(
    createOcpiCdrQueue(createBullMQConnection(redisUrl)),
    OCPI_CDR_QUEUE,
  );
  await scheduleSweep(queue);
  const sweepCheck = setInterval(() => {
    ensureSweepScheduled(queue).catch((err: unknown) => {
      logger.warn({ err }, 'Checking the OCPI sweep schedule failed; it is checked again');
    });
  }, SWEEP_CHECK_EVERY_MS);
  sweepCheck.unref();

  const worker = new Worker(OCPI_CDR_QUEUE, (job) => processOcpiCdrJob(job, queue), {
    connection: createBullMQConnection(redisUrl),
    // Push jobs wait on partner HTTP (up to 30 s each): enough slots that one
    // slow partner does not hold the CDR and other partners' jobs.
    concurrency: 20,
  });
  // BullMQ re-emits connection errors on each Queue and Worker.
  logBullMQErrors(worker, OCPI_CDR_QUEUE);
  worker.on('failed', (job, err) => {
    logger.error(
      { jobName: job?.name, jobId: job?.id, attemptsMade: job?.attemptsMade, err },
      'OCPI job failed',
    );
  });

  return {
    queue,
    pushSink: queuePushSink(queue),
    stop: async () => {
      clearInterval(sweepCheck);
      await worker.close();
      await queue.close();
    },
  };
}

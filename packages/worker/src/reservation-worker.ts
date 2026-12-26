// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DelayedError, Worker, type Queue, type ConnectionOptions } from 'bullmq';
import type { PubSubClient } from '@evtivity/lib';
import { createLogger } from '@evtivity/lib';
import { QUEUE_NAMES } from './queues.js';
import { logJobStarted, logJobCompleted, logJobFailed } from './job-logger.js';
import { handleReservationActivate } from './handlers/reservation-activate.js';

const log = createLogger('reservation-worker');

/**
 * Adds the delayed activation job of a scheduled reservation, or moves the
 * one it has to the new delay (an edited start). One job per reservation
 * (P7): every worker replica receives each pub/sub message, and the Redis
 * recovery rebuilds the same job id from the database. A job that waits for a
 * worker or runs is left alone: the activation reads the stored start and
 * waits for it when it is still ahead. A finished one is replaced.
 */
export async function enqueueReservationActivation(
  reservationQueue: Queue,
  reservationDbId: string,
  delayMs: number,
): Promise<void> {
  const jobId = `reservation-activate-${reservationDbId}`;
  const existing = await reservationQueue.getJob(jobId);
  if (existing != null) {
    const state = await existing.getState();
    if (state === 'delayed') {
      await existing.changeDelay(delayMs);
      return;
    }
    if (state === 'failed' || state === 'completed') await existing.remove();
  }
  await reservationQueue.add(
    'reservation-activate',
    { reservationDbId },
    {
      jobId,
      delay: delayMs,
      attempts: 3,
    },
  );
}

let reservationQueue: Queue | null = null;

/** Sets the reservation queue the expiry cron adds overdue activations to. Call once at startup. */
export function setReservationQueue(queue: Queue | null): void {
  reservationQueue = queue;
}

/**
 * Adds the activation of a scheduled reservation whose start has passed
 * (G6: the reservation_schedule message was lost), to run now. The job id is
 * the one the bridge uses, so a job that already exists is not added again:
 * one still delayed (the message that moved its start was lost) runs now, and
 * one that failed all its attempts (kept by BullMQ under that id, so an add
 * is a no-op) is retried instead, so the row does not stay scheduled.
 */
export async function enqueueOverdueReservationActivation(reservationDbId: string): Promise<void> {
  if (reservationQueue == null) throw new Error('Reservation queue is not set');
  const existing = await reservationQueue.getJob(`reservation-activate-${reservationDbId}`);
  if (existing != null && (await existing.isFailed())) {
    await existing.retry();
    return;
  }
  if (existing != null && (await existing.isDelayed())) {
    await existing.promote();
    return;
  }
  await enqueueReservationActivation(reservationQueue, reservationDbId, 0);
}

/**
 * Subscribes to the reservation_schedule pub/sub channel and enqueues delayed
 * BullMQ jobs that fire at the reservation's startsAt time.
 */
export async function startReservationBridge(
  pubsub: PubSubClient,
  reservationQueue: Queue,
): Promise<() => Promise<void>> {
  const subscription = await pubsub.subscribe('reservation_schedule', (payload: string) => {
    let data: { reservationDbId: string; delayMs: number };
    try {
      data = JSON.parse(payload) as { reservationDbId: string; delayMs: number };
    } catch (err) {
      log.warn({ err, payload: payload.slice(0, 200) }, 'Malformed reservation_schedule payload');
      return;
    }

    enqueueReservationActivation(reservationQueue, data.reservationDbId, data.delayMs).catch(
      (err: unknown) => {
        log.error(
          { err, reservationDbId: data.reservationDbId },
          'Failed to enqueue reservation-activate job',
        );
      },
    );
  });

  log.info('Reservation schedule bridge started');

  return async () => {
    await subscription.unsubscribe();
    log.info('Reservation schedule bridge stopped');
  };
}

/**
 * Creates the BullMQ Worker that processes delayed reservation activation jobs.
 */
export function createReservationWorker(
  connection: ConnectionOptions,
  pubsub: PubSubClient,
): Worker {
  const worker = new Worker(
    QUEUE_NAMES.RESERVATIONS,
    async (job, token) => {
      const logId = await logJobStarted(job.name, 'reservations');
      const startTime = Date.now();
      try {
        const outcome = await handleReservationActivate(job, pubsub);
        await logJobCompleted(logId, Date.now() - startTime);
        if (outcome.waitUntil != null) {
          await job.moveToDelayed(outcome.waitUntil.getTime(), token);
          throw new DelayedError();
        }
      } catch (err) {
        // Not a failure: the job waits for the reservation's start again.
        if (err instanceof DelayedError) throw err;
        const errorMsg = err instanceof Error ? err.message : 'Unknown error';
        await logJobFailed(logId, Date.now() - startTime, errorMsg).catch(() => {});
        throw err;
      }
    },
    { connection, concurrency: 5 },
  );

  worker.on('failed', (job, err) => {
    if (job == null) return;
    log.error({ jobName: job.name, error: err }, 'Reservation job failed');
  });

  return worker;
}

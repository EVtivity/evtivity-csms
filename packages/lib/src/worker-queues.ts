// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The worker queues that other processes add jobs to (`@evtivity/lib/job-queues`):
// their names and default job options, shared by the worker (which creates the
// queues) and every producer. BullMQ applies the options of the Queue instance
// that adds a job, so all of them must use the same. No imports, so the worker
// queue module stays light.

/** Member notices of a fleet account billing change (API). */
export const FLEET_BILLING_FANOUT_QUEUE = 'fleet-billing-fanout';

/**
 * attempts: 1, each member is fail-open, so a job fails only when the member
 * list cannot be read, and a retry after a partial run would notify members
 * twice.
 */
export const FLEET_BILLING_FANOUT_JOB_OPTIONS = {
  removeOnComplete: 100,
  removeOnFail: { count: 500 },
  attempts: 1,
};

/** Per-station OCPP fan-out of a maintenance window (API, worker cron, OCPP re-assert). */
export const MAINTENANCE_FANOUT_QUEUE = 'maintenance-fanout';

/**
 * attempts: 1, the fan-out increments reservations_cancelled_count and
 * sessions_stopped_count with non-idempotent SQL, so a retry after a partial
 * failure would double-count. A failed job is logged; an operator re-save
 * triggers the fan-out again.
 */
export const MAINTENANCE_FANOUT_JOB_OPTIONS = {
  removeOnComplete: 100,
  removeOnFail: { count: 500 },
  attempts: 1,
};

/** Delayed simulated payment provider events (every process with the simulated provider). */
export const PAYMENT_WEBHOOK_QUEUE = 'payment-webhooks';

/** Retrying is safe: the pipeline dedupes each event on its id (webhook_events, P7). */
export const PAYMENT_WEBHOOK_JOB_OPTIONS = {
  removeOnComplete: 200,
  removeOnFail: { count: 500 },
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
};

/** Delayed payment stops: the stop of a start the CSMS refused, after a grace period (OCPP). */
export const PAYMENT_STOP_QUEUE = 'payment-stops';

/**
 * Retrying is safe: the job changes no session state, and a repeated
 * RequestStopTransaction for a transaction the station already ended is
 * refused by the station.
 */
export const PAYMENT_STOP_JOB_OPTIONS = {
  removeOnComplete: 200,
  removeOnFail: { count: 500 },
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
};

/** Station screen renders: station and session events, config repushes (OCPP, API, worker cron). */
export const STATION_MESSAGE_QUEUE = 'station-messages';

/** Retrying is safe: the content hash skips screens already sent. */
export const STATION_MESSAGE_JOB_OPTIONS = {
  removeOnComplete: 50,
  removeOnFail: { count: 100 },
  attempts: 2,
  backoff: { type: 'exponential', delay: 5000 },
};

/**
 * Load management cycles: the worker's periodic tick per site, and the
 * recomputes an event asks for (`requestLoadManagementRecompute`, API and
 * OCPP), debounced and collapsed per site by their job ids.
 */
export const LOAD_MANAGEMENT_QUEUE = 'load-management';
export const LOAD_MANAGEMENT_RECOMPUTE_JOB_NAME = 'load-management-recompute';
/** How long a recompute waits for more events of the same site (300 to 1000 ms). */
export const LOAD_MANAGEMENT_RECOMPUTE_DEBOUNCE_MS = 500;
export const LOAD_MANAGEMENT_RECOMPUTE_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: true,
  attempts: 1,
};
/** The event job id of a site; a recompute asked while it runs follows as the other id. */
export function loadManagementEventJobId(siteId: string): string {
  return `load-management-event-${siteId}`;
}
export function loadManagementFollowUpJobId(siteId: string): string {
  return `load-management-followup-${siteId}`;
}

/** Station-watch alert dispatches (API, OCPP and worker paths that free a station). */
export const STATION_WATCH_QUEUE = 'station-watch';

/**
 * attempts: 1, the dispatch claims watches with DELETE ... RETURNING, so a
 * retry after a partial failure would find the rows already gone.
 */
export const STATION_WATCH_JOB_OPTIONS = {
  removeOnComplete: 100,
  removeOnFail: { count: 500 },
  attempts: 1,
};

/**
 * Driver and user avatar objects a delete could not remove (API, worker, conformance
 * cleanup): an image a replace or removal left, and every object of an erased
 * or deleted driver or user. The name predates user avatars and stays: the Redis ACLs name it.
 */
export const DRIVER_AVATAR_CLEANUP_QUEUE = 'driver-avatar-cleanup';

/**
 * Retrying is safe: S3 answers success for a key that is gone, and each job
 * checks again that no driver row still points at what it deletes.
 * Exponential from 1 minute, 10 attempts (about 17 hours), so a storage outage
 * of a few hours does not leave the objects behind. A finished job frees its
 * job id.
 */
export const DRIVER_AVATAR_CLEANUP_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { count: 500 },
  attempts: 10,
  backoff: { type: 'exponential', delay: 60_000 },
};

/**
 * Payment terminal events (features/payment-terminals.md): signed simulated
 * terminal events the API and the worker raise, applied by the worker as the
 * webhook route applies a provider's (signature check, dedupe on the event id).
 * The producer adds the job itself (jobQueue), so an event survives a stopped
 * worker (P8).
 */
export const PAYMENT_TERMINAL_EVENTS_QUEUE = 'payment-terminal-events';

/** Retrying is safe: each event is deduped on its id under its lock (webhook_events, P7). */
export const PAYMENT_TERMINAL_EVENTS_JOB_OPTIONS = {
  removeOnComplete: 200,
  removeOnFail: { count: 500 },
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
};

/**
 * Every queue label the worker writes to its job log, by name: the choices of the Queue filter of
 * the worker logs. `queues.test.ts` of the worker fails when a queue is missing here.
 */
export const WORKER_LOG_QUEUES = [
  'ai-insights',
  'ai-workers',
  'certificate-installs',
  'cron-jobs',
  'driver-ai',
  DRIVER_AVATAR_CLEANUP_QUEUE,
  FLEET_BILLING_FANOUT_QUEUE,
  'fleet-invoices',
  'guest-session-events',
  // The failed write of an allocation log entry (load-management-worker.ts).
  'load-allocation-log',
  LOAD_MANAGEMENT_QUEUE,
  MAINTENANCE_FANOUT_QUEUE,
  'member-invoices',
  'octt',
  PAYMENT_STOP_QUEUE,
  PAYMENT_TERMINAL_EVENTS_QUEUE,
  PAYMENT_WEBHOOK_QUEUE,
  'remote-start-timeouts',
  'reports',
  'reservations',
  STATION_MESSAGE_QUEUE,
  STATION_WATCH_QUEUE,
] as const;

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AUDIT_NOTES_LOST_METRIC } from './audit-metrics.js';
/**
 * The worker's own Prometheus endpoint: the BullMQ queue depth it reads with
 * its own Redis access. Shared by the worker, which serves the metric, and the
 * API's Grafana check, which needs the names the dashboards may query.
 */

/** Jobs per BullMQ queue and state, read on every scrape. */
export const WORKER_QUEUE_JOBS_METRIC = 'worker_queue_jobs';

/**
 * The states the metric reports. `waiting` holds the jobs ready to run
 * (BullMQ `waiting` and `prioritized`), `delayed` the jobs scheduled for
 * later, `active` the jobs running now, `failed` the failed jobs BullMQ keeps.
 */
export const WORKER_QUEUE_STATES = ['waiting', 'delayed', 'active', 'failed'] as const;

export type WorkerQueueState = (typeof WORKER_QUEUE_STATES)[number];

/** Every metric name the worker endpoint serves. */
export const WORKER_METRIC_NAMES: readonly string[] = [
  WORKER_QUEUE_JOBS_METRIC,
  AUDIT_NOTES_LOST_METRIC,
];

/** The port the worker serves `/metrics` on, inside the container network only. */
export const WORKER_METRICS_DEFAULT_PORT = 9092;

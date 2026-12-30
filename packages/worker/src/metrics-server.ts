// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The worker's Prometheus endpoint: the depth of every BullMQ queue it owns,
// read with its own Redis access at most once per cache window, however often
// it is asked (an unauthenticated scrape loop must not
// load Redis). It listens inside the container network only (Compose
// publishes no port for it), and only while WORKER_METRICS_PORT is set.

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { Counter, Gauge, Registry } from 'prom-client';
import type { Queue } from 'bullmq';
import type { ServiceLogger } from '@evtivity/lib';
import { AUDIT_NOTES_LOST_METRIC, lostAuditNotes } from '@evtivity/lib/audit-metrics';
import { WORKER_QUEUE_JOBS_METRIC, type WorkerQueueState } from '@evtivity/lib/worker-metrics';

/** What the metrics read from a queue: its name and its job counts. */
export type CountedQueue = Pick<Queue, 'name' | 'getJobCounts'>;

/** The counts of one queue by the reported state (`waiting` includes `prioritized`). */
export async function queueStateCounts(
  queue: CountedQueue,
): Promise<Record<WorkerQueueState, number>> {
  const counts = await queue.getJobCounts('waiting', 'prioritized', 'delayed', 'active', 'failed');
  const n = (key: string): number => counts[key] ?? 0;
  return {
    waiting: n('waiting') + n('prioritized'),
    delayed: n('delayed'),
    active: n('active'),
    failed: n('failed'),
  };
}

/** How long one read of the queue counts answers scrapes (below the 60 s scrape interval). */
export const WORKER_METRICS_CACHE_MS = 5_000;

/**
 * A registry with the queue depth gauge and the audit notes this worker could
 * not store. A scrape reads every queue at once,
 * and the counts answer every scrape for `cacheMs` (scrapes during a read
 * share it); a queue whose read fails is left out of that read (logged at
 * warn), so a missing series means "unknown", never 0.
 */
export function createWorkerMetricsRegistry(
  queues: readonly CountedQueue[],
  logger: ServiceLogger,
  options: { cacheMs?: number; now?: () => number } = {},
): Registry {
  const cacheMs = options.cacheMs ?? WORKER_METRICS_CACHE_MS;
  const now = options.now ?? Date.now;
  let cached: {
    at: number;
    read: Promise<PromiseSettledResult<Record<WorkerQueueState, number>>[]>;
  } | null = null;
  const readCounts = (): Promise<PromiseSettledResult<Record<WorkerQueueState, number>>[]> => {
    if (cached == null || now() - cached.at >= cacheMs) {
      cached = { at: now(), read: Promise.allSettled(queues.map((q) => queueStateCounts(q))) };
    }
    return cached.read;
  };
  const register = new Registry();
  new Gauge({
    name: WORKER_QUEUE_JOBS_METRIC,
    help: 'BullMQ jobs per queue and state: waiting (ready to run), delayed, active, failed (kept)',
    labelNames: ['queue', 'state'] as const,
    registers: [register],
    async collect() {
      this.reset();
      const results = await readCounts();
      results.forEach((result, i) => {
        const queue = queues[i]?.name ?? 'unknown';
        if (result.status === 'rejected') {
          logger.warn(
            { err: result.reason as unknown, queue },
            'Queue depth read failed, left out of the scrape',
          );
          return;
        }
        for (const [state, count] of Object.entries(result.value)) {
          this.set({ queue, state }, count);
        }
      });
    },
  });
  new Counter({
    name: AUDIT_NOTES_LOST_METRIC,
    help: 'Audit notes this worker process could not store, by audit table',
    labelNames: ['table'] as const,
    registers: [register],
    collect() {
      this.reset();
      for (const [table, count] of lostAuditNotes()) this.inc({ table }, count);
    },
  });
  return register;
}

/** Serves `GET /metrics` from the registry on the port; anything else is 404. */
export function startWorkerMetricsServer(
  port: number,
  register: Registry,
  logger: ServiceLogger,
): Server {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404);
      res.end();
      return;
    }
    register
      .metrics()
      .then((body) => {
        res.writeHead(200, { 'Content-Type': register.contentType });
        res.end(body);
      })
      .catch((err: unknown) => {
        logger.error({ err }, 'Worker metrics collection failed');
        res.writeHead(500);
        res.end();
      });
  });
  server.listen(port, '0.0.0.0', () => {
    logger.info({ port }, 'Worker metrics server listening');
  });
  return server;
}

/** Stops the server; resolves once it is closed. */
export async function stopWorkerMetricsServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

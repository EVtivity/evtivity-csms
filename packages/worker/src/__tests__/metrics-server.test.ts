// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { countLostAuditNotes } from '@evtivity/lib/audit-metrics';
import { WORKER_METRIC_NAMES } from '@evtivity/lib/worker-metrics';
import {
  createWorkerMetricsRegistry,
  queueStateCounts,
  startWorkerMetricsServer,
  stopWorkerMetricsServer,
  type CountedQueue,
} from '../metrics-server.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function queue(name: string, counts: Record<string, number> | Error): CountedQueue {
  return {
    name,
    getJobCounts: vi.fn(() =>
      counts instanceof Error ? Promise.reject(counts) : Promise.resolve(counts),
    ),
  };
}

describe('queueStateCounts', () => {
  it('reads the four states and counts prioritized jobs as waiting', async () => {
    const q = queue('reports', { waiting: 3, prioritized: 2, delayed: 4, active: 1, failed: 7 });
    expect(await queueStateCounts(q)).toEqual({ waiting: 5, delayed: 4, active: 1, failed: 7 });
    expect(q.getJobCounts).toHaveBeenCalledWith(
      'waiting',
      'prioritized',
      'delayed',
      'active',
      'failed',
    );
  });

  it('reads a missing count as 0', async () => {
    expect(await queueStateCounts(queue('reports', {}))).toEqual({
      waiting: 0,
      delayed: 0,
      active: 0,
      failed: 0,
    });
  });
});

describe('createWorkerMetricsRegistry', () => {
  it('exports every queue by state on each scrape and leaves out a queue it could not read', async () => {
    const register = createWorkerMetricsRegistry(
      [
        queue('load-management', { waiting: 12, delayed: 0, active: 3, failed: 1 }),
        queue('cron-jobs', new Error('NOPERM')),
      ],
      logger,
    );
    const text = await register.metrics();
    expect(text).toContain('worker_queue_jobs{queue="load-management",state="waiting"} 12');
    expect(text).toContain('worker_queue_jobs{queue="load-management",state="active"} 3');
    expect(text).toContain('worker_queue_jobs{queue="load-management",state="failed"} 1');
    expect(text).not.toContain('queue="cron-jobs"');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ queue: 'cron-jobs' }),
      'Queue depth read failed, left out of the scrape',
    );
  });

  it('drops a queue from the next scrape once its read fails, instead of keeping the old value', async () => {
    let fail = false;
    const flaky = {
      name: 'reports',
      getJobCounts: vi.fn(() =>
        fail ? Promise.reject(new Error('down')) : Promise.resolve({ waiting: 4 }),
      ),
    } as unknown as CountedQueue;
    let clock = 0;
    const register = createWorkerMetricsRegistry([flaky], logger, { now: () => clock });
    expect(await register.metrics()).toContain('state="waiting"} 4');
    fail = true;
    clock += 5_000;
    expect(await register.metrics()).not.toContain('queue="reports"');
  });

  it('reads each queue once for every scrape inside the cache window (PL-L4)', async () => {
    const q = queue('reports', { waiting: 2 });
    let clock = 1_000;
    const register = createWorkerMetricsRegistry([q], logger, { now: () => clock });
    await Promise.all([register.metrics(), register.metrics(), register.metrics()]);
    clock += 4_999;
    expect(await register.metrics()).toContain('state="waiting"} 2');
    expect(q.getJobCounts).toHaveBeenCalledTimes(1);
    clock += 1;
    await register.metrics();
    expect(q.getJobCounts).toHaveBeenCalledTimes(2);
  });
});

describe('lost audit notes', () => {
  it('start at 0 for every audit table, or Prometheus sees no increase with the first one', async () => {
    await import('@evtivity/database');
    const text = await createWorkerMetricsRegistry([], logger).metrics();
    for (const table of ['site_audit_log', 'payment_audit_log', 'vehicle_departure_audit_log']) {
      expect(text).toContain(`audit_notes_lost_total{table="${table}"} 0`);
    }
  });

  it('are exported by table, the same total on every scrape', async () => {
    const register = createWorkerMetricsRegistry([], logger);
    countLostAuditNotes('site_audit_log', 2);
    await register.metrics();
    expect(await register.metrics()).toContain('audit_notes_lost_total{table="site_audit_log"} 2');
  });
});

describe('worker metric names', () => {
  it('registers exactly the names the Grafana check reads from @evtivity/lib/worker-metrics', async () => {
    const register = createWorkerMetricsRegistry([], logger);
    const names = (await register.getMetricsAsJSON()).map((m) => m.name);
    expect(names).toEqual([...WORKER_METRIC_NAMES]);
  });
});

describe('startWorkerMetricsServer', () => {
  let server: Server | null = null;

  afterEach(async () => {
    if (server != null) await stopWorkerMetricsServer(server);
    server = null;
  });

  it('serves GET /metrics and answers 404 to anything else', async () => {
    const register = createWorkerMetricsRegistry(
      [queue('reports', { waiting: 2, delayed: 0, active: 0, failed: 0 })],
      logger,
    );
    server = startWorkerMetricsServer(0, register, logger);
    await new Promise<void>((resolve) => {
      server?.once('listening', () => {
        resolve();
      });
    });
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${String(port)}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toContain('worker_queue_jobs{queue="reports",state="waiting"} 2');
    expect((await fetch(`http://127.0.0.1:${String(port)}/`)).status).toBe(404);
    expect(
      (await fetch(`http://127.0.0.1:${String(port)}/metrics`, { method: 'POST' })).status,
    ).toBe(404);
  });
});

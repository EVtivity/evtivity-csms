// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard worker charts: the worker jobs of the last 24 hours by queue
// and by hour, their durations, and the cron jobs with their last run. Read
// from what the worker stores (worker_job_logs, cronjobs); the worker itself
// is never asked. Operator-wide, like the Worker Logs tab.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { db, toDateOrNull, toIsoOrNull, type RawTimestamp } from '@evtivity/database';
import { authorize } from '../middleware/rbac.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { DASHBOARD_RATE_LIMIT } from '../lib/dashboard-rate-limit.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import {
  WORKER_DASHBOARD_WINDOW_HOURS,
  WORKER_JOB_UNFINISHED_MINUTES,
  isCronOverdue,
} from '../lib/worker-health.js';

const queueItem = z
  .object({
    queue: z.string().describe('BullMQ queue name'),
    completed: z.number().int().describe('Jobs that completed'),
    failed: z.number().int().describe('Jobs that failed'),
    running: z
      .number()
      .int()
      .describe(
        `Jobs still running, started less than ${String(WORKER_JOB_UNFINISHED_MINUTES)} minutes ago`,
      ),
    unfinished: z
      .number()
      .int()
      .describe(
        `Jobs started ${String(WORKER_JOB_UNFINISHED_MINUTES)} minutes ago or more that never finished (the worker stopped mid-job, or the job still runs)`,
      ),
    avgMs: z.number().describe('Average duration of the finished jobs, milliseconds'),
    maxMs: z.number().int().describe('Longest finished job, milliseconds'),
  })
  .loose();

const totalsPart = z
  .object({
    jobs: z.number().int().describe('Jobs started in the window'),
    completed: z.number().int().describe('Of those, completed'),
    failed: z.number().int().describe('Of those, failed'),
    running: z.number().int().describe('Of those, still running'),
    unfinished: z.number().int().describe('Of those, unfinished'),
  })
  .describe('Every queue together');

const hourItem = z
  .object({
    start: z
      .string()
      .describe('Start of the hour (ISO 8601); hours run back from the request time'),
    completed: z.number().int().describe('Jobs started in the hour that completed'),
    failed: z.number().int().describe('Jobs started in the hour that failed'),
  })
  .loose();

const cronItem = z
  .object({
    name: z.string().describe('Cron job name'),
    schedule: z.string().describe('Cron schedule (cron syntax)'),
    status: z.string().describe('pending (never ran), running, completed or failed'),
    lastRunAt: z.string().nullable().describe('When its last run ended (ISO 8601)'),
    durationMs: z.number().int().nullable().describe('Duration of its last completed run'),
    error: z.string().nullable().describe('Error of its last failed run'),
    overdue: z
      .boolean()
      .describe('No run started since its last due time, counting a grace of 10 minutes'),
  })
  .loose();

const cronsPart = z
  .object({
    total: z.number().int().describe('Cron jobs, every page'),
    failed: z.number().int().describe('Cron jobs whose last run failed, every page'),
    overdue: z.number().int().describe('Cron jobs that missed their schedule, every page'),
    jobs: z
      .array(cronItem)
      .describe(
        'The cron jobs of the asked page (`cronPage`, `cronLimit`): failed first, then overdue, then by name',
      ),
  })
  .describe('The cron jobs and their last run');

const dashboardResponse = z
  .object({
    totals: totalsPart.optional(),
    queues: z.array(queueItem).optional().describe('Jobs by queue, the busiest first'),
    hours: z
      .array(hourItem)
      .optional()
      .describe(
        `One entry per hour of the window, oldest first, ${String(WORKER_DASHBOARD_WINDOW_HOURS)} in all`,
      ),
    crons: cronsPart.optional(),
    since: z.string().describe('Start of the window'),
    until: z.string().describe('End of the window (the request time)'),
  })
  .loose();

/** A site-restricted user gets the reply of a route that does not exist, as on the worker log. */
const WORKER_DASHBOARD_NOT_FOUND = { error: 'Not found', code: ERROR_CODES.NOT_FOUND } as const;

/** The parts of the reply a request may ask for; each is computed only when asked. */
export const WORKER_DASHBOARD_PARTS = ['queues', 'hours', 'crons'] as const;
export type WorkerDashboardPart = (typeof WORKER_DASHBOARD_PARTS)[number];

const PART = `(?:${WORKER_DASHBOARD_PARTS.join('|')})`;
const workerDashboardQuery = z.object({
  parts: z
    .string()
    .regex(new RegExp(`^${PART}(?:,${PART})*$`))
    .optional()
    .describe(
      'Comma-separated parts to compute: queues (with the totals), hours, crons. Default all. A part left out is absent from the reply.',
    ),
  cronPage: z.coerce
    .number()
    .int()
    .min(1)
    .default(1)
    .describe('Page of the cron jobs (1-based); a page past the last one has no jobs'),
  cronLimit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10)
    .describe('Cron jobs per page (max 100)'),
});

/** The page of the cron jobs a request asks for. */
export interface CronPaging {
  page: number;
  limit: number;
}

/** The asked parts: every part without `parts`, else the listed ones (the schema checked the names). */
export function workerDashboardParts(parts: string | undefined): ReadonlySet<WorkerDashboardPart> {
  if (parts == null) return new Set(WORKER_DASHBOARD_PARTS);
  return new Set(parts.split(',') as WorkerDashboardPart[]);
}

type QueueItem = z.infer<typeof queueItem>;
type Totals = z.infer<typeof totalsPart>;
type HourItem = z.infer<typeof hourItem>;
type CronsPart = z.infer<typeof cronsPart>;

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** The queue rows, busiest first (then by name), and their totals. */
export function workerQueueItems(rows: readonly Record<string, unknown>[]): {
  queues: QueueItem[];
  totals: Totals;
} {
  const queues = rows.map((row) => ({
    queue: String(row['queue']),
    completed: num(row['completed']),
    failed: num(row['failed']),
    running: num(row['running']),
    unfinished: num(row['unfinished']),
    avgMs: Math.round(num(row['avg_ms'])),
    maxMs: num(row['max_ms']),
  }));
  const jobs = (q: QueueItem): number => q.completed + q.failed + q.running + q.unfinished;
  queues.sort((a, b) => jobs(b) - jobs(a) || a.queue.localeCompare(b.queue));
  const totals: Totals = { jobs: 0, completed: 0, failed: 0, running: 0, unfinished: 0 };
  for (const q of queues) {
    totals.jobs += jobs(q);
    totals.completed += q.completed;
    totals.failed += q.failed;
    totals.running += q.running;
    totals.unfinished += q.unfinished;
  }
  return { queues, totals };
}

/** One entry per hour of the window, oldest first; an hour without jobs counts 0. */
export function workerHourItems(rows: readonly Record<string, unknown>[], since: Date): HourItem[] {
  const hours: HourItem[] = Array.from({ length: WORKER_DASHBOARD_WINDOW_HOURS }, (_, i) => ({
    start: new Date(since.getTime() + i * 3_600_000).toISOString(),
    completed: 0,
    failed: 0,
  }));
  for (const row of rows) {
    const hour = hours[num(row['bucket'])];
    if (hour == null) continue;
    hour.completed += num(row['completed']);
    hour.failed += num(row['failed']);
  }
  return hours;
}

/**
 * The cron rows with their overdue flag, ordered failed first, then overdue,
 * then by name, and cut to the asked page. The counts cover every cron. The
 * order needs the overdue flag, which comes from the schedule, so every row
 * is read and paged here (the cron table holds one row per registered cron).
 */
export function workerCronItems(
  rows: readonly Record<string, unknown>[],
  now: Date,
  paging: CronPaging,
): CronsPart {
  const jobs = rows.map((row) => ({
    name: String(row['name']),
    schedule: String(row['schedule']),
    status: String(row['status']),
    lastRunAt: toIsoOrNull(row['last_run_at'] as RawTimestamp),
    durationMs: row['duration_ms'] == null ? null : num(row['duration_ms']),
    error: typeof row['error'] === 'string' ? row['error'] : null,
    overdue: isCronOverdue(
      {
        schedule: String(row['schedule']),
        lastRunAt: toDateOrNull(row['last_run_at'] as RawTimestamp),
        updatedAt: toDateOrNull(row['updated_at'] as RawTimestamp),
        createdAt: toDateOrNull(row['created_at'] as RawTimestamp),
      },
      now,
    ),
  }));
  const rank = (j: (typeof jobs)[number]): number =>
    j.status === 'failed' ? 0 : j.overdue ? 1 : 2;
  jobs.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return {
    total: jobs.length,
    failed: jobs.filter((j) => j.status === 'failed').length,
    overdue: jobs.filter((j) => j.overdue).length,
    jobs: jobs.slice((paging.page - 1) * paging.limit, paging.page * paging.limit),
  };
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  return Array.isArray(result) ? (result as Record<string, unknown>[]) : [];
}

export function workerDashboardRoutes(app: FastifyInstance): void {
  app.get(
    '/worker-logs/dashboard',
    {
      onRequest: [authorize('logs:read')],
      schema: {
        tags: ['Access Logs'],
        summary: 'Worker job and cron figures for the Dashboard',
        description:
          'The worker jobs of the last 24 hours by queue (completed, failed, running, unfinished, average and longest duration) and by hour, and the cron jobs with their last run and whether they missed their schedule, one page at a time (`cronPage`, `cronLimit`, default the first 10; the counts cover every cron); `parts` limits the reply to the parts asked. Read from the worker job log and the cron job table, never from the worker. Needs logs:read and access to every site (else 404, like the worker log).',
        operationId: 'getWorkerDashboard',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(workerDashboardQuery),
        response: {
          200: itemResponse(dashboardResponse),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Not found (a user without access to every site)', [
            ERROR_CODES.NOT_FOUND,
          ]),
        },
      },
      config: DASHBOARD_RATE_LIMIT,
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, WORKER_DASHBOARD_NOT_FOUND))) return;
      const query = request.query as z.infer<typeof workerDashboardQuery>;
      const parts = workerDashboardParts(query.parts);
      const now = new Date();
      const since = new Date(now.getTime() - WORKER_DASHBOARD_WINDOW_HOURS * 3_600_000);
      const unfinishedBefore = new Date(now.getTime() - WORKER_JOB_UNFINISHED_MINUTES * 60_000);

      // idx_worker_job_logs_started_at serves both windows.
      const [queueRows, hourRows, cronRows] = await Promise.all([
        parts.has('queues')
          ? db.execute(sql`
              SELECT queue,
                count(*) FILTER (WHERE status = 'completed')::int AS completed,
                count(*) FILTER (WHERE status = 'failed')::int AS failed,
                count(*) FILTER (WHERE status = 'started'
                  AND started_at >= ${unfinishedBefore})::int AS running,
                count(*) FILTER (WHERE status = 'started'
                  AND started_at < ${unfinishedBefore})::int AS unfinished,
                COALESCE(AVG(duration_ms) FILTER (WHERE status <> 'started'), 0)::float AS avg_ms,
                COALESCE(MAX(duration_ms) FILTER (WHERE status <> 'started'), 0)::int AS max_ms
              FROM worker_job_logs
              WHERE started_at >= ${since}
              GROUP BY queue
            `)
          : null,
        parts.has('hours')
          ? db.execute(sql`
              SELECT floor(extract(epoch FROM (started_at - ${since}::timestamptz)) / 3600)::int AS bucket,
                count(*) FILTER (WHERE status = 'completed')::int AS completed,
                count(*) FILTER (WHERE status = 'failed')::int AS failed
              FROM worker_job_logs
              WHERE started_at >= ${since}
              GROUP BY 1
            `)
          : null,
        parts.has('crons')
          ? db.execute(sql`
              SELECT name, schedule, status::text AS status, last_run_at, updated_at,
                created_at, duration_ms, error
              FROM cronjobs
            `)
          : null,
      ]);

      const queues = queueRows == null ? null : workerQueueItems(rowsOf(queueRows));
      return {
        ...(queues == null ? {} : { totals: queues.totals, queues: queues.queues }),
        ...(hourRows == null ? {} : { hours: workerHourItems(rowsOf(hourRows), since) }),
        ...(cronRows == null
          ? {}
          : {
              crons: workerCronItems(rowsOf(cronRows), now, {
                page: query.cronPage,
                limit: query.cronLimit,
              }),
            }),
        since: since.toISOString(),
        until: now.toISOString(),
      };
    },
  );
}

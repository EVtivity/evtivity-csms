// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** One queue of `GET /v1/worker-logs/dashboard`: its jobs of the last 24 hours. */
export interface WorkerDashboardQueue {
  queue: string;
  completed: number;
  failed: number;
  running: number;
  unfinished: number;
  avgMs: number;
  maxMs: number;
}

/** One cron job of `GET /v1/worker-logs/dashboard`. */
export interface WorkerDashboardCron {
  name: string;
  schedule: string;
  status: string;
  lastRunAt: string | null;
  durationMs: number | null;
  error: string | null;
  overdue: boolean;
}

/**
 * `GET /v1/worker-logs/dashboard`: the worker jobs of the last 24 hours and
 * the cron jobs. Each part is present only when the request asked for it.
 */
export interface WorkerDashboardData {
  totals?: { jobs: number; completed: number; failed: number; running: number; unfinished: number };
  queues?: WorkerDashboardQueue[];
  hours?: Array<{ start: string; completed: number; failed: number }>;
  crons?: { total: number; failed: number; overdue: number; jobs: WorkerDashboardCron[] };
  since: string;
  until: string;
}

/** The query key prefix of every Dashboard worker request. */
export const WORKER_DASHBOARD_KEY = ['dashboard', 'worker'] as const;

/** The Worker Logs tab, where the worker items link to. */
export const WORKER_LOGS_PATH = '/logs?tab=workers';

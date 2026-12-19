// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// GET /v1/worker-logs/dashboard against a mocked database: permission, the
// all-site rule, the asked parts and the reply built from the stored rows.
// The all-site rule with a real database runs in the site isolation matrix.

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const state = vi.hoisted(() => ({
  permissions: new Set<string>(['logs:read']),
  allSites: true,
  queries: [] as string[],
  results: {
    queues: [] as unknown[],
    hours: [] as unknown[],
    crons: [] as unknown[],
  },
}));

/** The SQL text of a drizzle `sql` template, parameters as `?`. */
function sqlText(query: unknown): string {
  const chunks = (query as { queryChunks: unknown[] }).queryChunks;
  return chunks
    .map((c) => {
      const value = (c as { value?: unknown }).value;
      return Array.isArray(value) ? value.join('') : '?';
    })
    .join('');
}

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  return {
    ...actual,
    db: {
      execute: (query: unknown) => {
        const text = sqlText(query);
        state.queries.push(text);
        if (text.includes('AS unfinished')) return Promise.resolve(state.results.queues);
        if (text.includes('AS bucket')) return Promise.resolve(state.results.hours);
        if (text.includes('FROM cronjobs')) return Promise.resolve(state.results.crons);
        return Promise.resolve([]);
      },
    },
  };
});

vi.mock('../lib/site-access.js', () => ({
  requireAllSiteAccess: async (
    _request: unknown,
    reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    notFound: unknown,
  ) => {
    if (state.allSites) return true;
    await reply.status(404).send(notFound);
    return false;
  },
}));

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn(() => Promise.resolve(true)),
  authorize:
    (...required: string[]) =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
        return;
      }
      if (required.some((p) => !state.permissions.has(p))) {
        await reply.status(403).send({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
      }
    },
}));

import { registerAuth } from '../plugins/auth.js';
import {
  workerCronItems,
  workerDashboardParts,
  workerDashboardRoutes,
  workerHourItems,
  workerQueueItems,
} from '../routes/worker-dashboard.js';

describe('workerQueueItems', () => {
  it('orders the queues busiest first and sums the totals', () => {
    const { queues, totals } = workerQueueItems([
      {
        queue: 'reports',
        completed: 1,
        failed: 0,
        running: 0,
        unfinished: 1,
        avg_ms: 10.4,
        max_ms: 20,
      },
      {
        queue: 'load-management',
        completed: '90',
        failed: 3,
        running: 1,
        unfinished: 0,
        avg_ms: '41.6',
        max_ms: 900,
      },
      {
        queue: 'cron-jobs',
        completed: 2,
        failed: 0,
        running: 0,
        unfinished: 0,
        avg_ms: 0,
        max_ms: 0,
      },
    ]);
    expect(queues.map((q) => q.queue)).toEqual(['load-management', 'cron-jobs', 'reports']);
    expect(queues[0]).toEqual({
      queue: 'load-management',
      completed: 90,
      failed: 3,
      running: 1,
      unfinished: 0,
      avgMs: 42,
      maxMs: 900,
    });
    expect(totals).toEqual({ jobs: 98, completed: 93, failed: 3, running: 1, unfinished: 1 });
  });
});

describe('workerHourItems', () => {
  it('returns 24 hours oldest first, an hour without jobs at 0, and drops buckets outside', () => {
    const since = new Date('2026-12-16T12:30:00.000Z');
    const hours = workerHourItems(
      [
        { bucket: 0, completed: 5, failed: 1 },
        { bucket: 23, completed: '7', failed: 0 },
        { bucket: 24, completed: 99, failed: 99 },
      ],
      since,
    );
    expect(hours).toHaveLength(24);
    expect(hours[0]).toEqual({ start: '2026-12-16T12:30:00.000Z', completed: 5, failed: 1 });
    expect(hours[1]).toEqual({ start: '2026-12-16T13:30:00.000Z', completed: 0, failed: 0 });
    expect(hours[23]).toEqual({ start: '2026-12-17T11:30:00.000Z', completed: 7, failed: 0 });
  });
});

describe('workerCronItems', () => {
  const now = new Date('2026-12-17T12:02:00.000Z');
  it('flags overdue crons and lists failed first, then overdue, then by name', () => {
    const crons = workerCronItems(
      [
        {
          name: 'b-on-time',
          schedule: '*/5 * * * *',
          status: 'completed',
          last_run_at: '2026-12-17 11:55:01+00',
          updated_at: '2026-12-17 11:55:01+00',
          created_at: '2026-01-01 00:00:00+00',
          duration_ms: 120,
          error: null,
        },
        {
          name: 'a-overdue',
          schedule: '*/5 * * * *',
          status: 'completed',
          last_run_at: '2026-12-17 10:00:00+00',
          updated_at: '2026-12-17 10:00:00+00',
          created_at: '2026-01-01 00:00:00+00',
          duration_ms: 50,
          error: null,
        },
        {
          name: 'c-failed',
          schedule: '*/5 * * * *',
          status: 'failed',
          last_run_at: '2026-12-17 12:00:00+00',
          updated_at: '2026-12-17 12:00:00+00',
          created_at: '2026-01-01 00:00:00+00',
          duration_ms: null,
          error: 'boom',
        },
      ],
      now,
      { page: 1, limit: 10 },
    );
    expect(crons.jobs.map((j) => [j.name, j.overdue])).toEqual([
      ['c-failed', false],
      ['a-overdue', true],
      ['b-on-time', false],
    ]);
    expect(crons).toMatchObject({ total: 3, failed: 1, overdue: 1 });
    expect(crons.jobs[0]).toMatchObject({ error: 'boom', durationMs: null });
    expect(crons.jobs[2]?.lastRunAt).toBe('2026-12-17T11:55:01.000Z');
  });

  /** Crons named n01 to n25, every third failed and every fifth overdue (failed wins). */
  function manyCrons(): Record<string, unknown>[] {
    return Array.from({ length: 25 }, (_, i) => {
      const n = i + 1;
      const overdue = n % 5 === 0;
      const at = overdue ? '2026-12-17 10:00:00+00' : '2026-12-17 12:00:00+00';
      return {
        name: `n${String(n).padStart(2, '0')}`,
        schedule: '*/5 * * * *',
        status: n % 3 === 0 ? 'failed' : 'completed',
        last_run_at: at,
        updated_at: at,
        created_at: '2026-01-01 00:00:00+00',
        duration_ms: 10,
        error: n % 3 === 0 ? 'boom' : null,
      };
    });
  }

  it('pages the ordered list and counts every cron on each page', () => {
    const names = (page: number, limit: number): string[] =>
      workerCronItems(manyCrons(), now, { page, limit }).jobs.map((j) => j.name);
    const all = names(1, 100);
    // Failed (3, 6, ... 24), then overdue and not failed (5, 10, 20, 25), then the rest by name.
    expect(all.slice(0, 8)).toEqual(['n03', 'n06', 'n09', 'n12', 'n15', 'n18', 'n21', 'n24']);
    expect(all.slice(8, 12)).toEqual(['n05', 'n10', 'n20', 'n25']);
    expect(all.slice(12, 14)).toEqual(['n01', 'n02']);
    expect(all).toHaveLength(25);
    for (const limit of [5, 10, 7]) {
      const pages = Math.ceil(25 / limit);
      const joined = Array.from({ length: pages }, (_, i) => names(i + 1, limit)).flat();
      expect(joined).toEqual(all);
      expect(names(pages, limit)).toHaveLength(25 - (pages - 1) * limit);
    }
    expect(names(4, 10)).toEqual([]);
    for (const page of [1, 3, 4]) {
      expect(workerCronItems(manyCrons(), now, { page, limit: 10 })).toMatchObject({
        total: 25,
        failed: 8,
        overdue: 5,
      });
    }
  });
});

describe('workerDashboardParts', () => {
  it('asks every part without parts, else the listed ones', () => {
    expect([...workerDashboardParts(undefined)]).toEqual(['queues', 'hours', 'crons']);
    expect([...workerDashboardParts('crons')]).toEqual(['crons']);
  });
});

describe('GET /v1/worker-logs/dashboard', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(
      (v1, _opts, done) => {
        workerDashboardRoutes(v1);
        done();
      },
      { prefix: '/v1' },
    );
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    state.permissions = new Set(['logs:read']);
    state.allSites = true;
    state.queries = [];
    state.results = {
      queues: [
        {
          queue: 'cron-jobs',
          completed: 4,
          failed: 1,
          running: 0,
          unfinished: 1,
          avg_ms: 30,
          max_ms: 70,
        },
      ],
      hours: [{ bucket: 23, completed: 4, failed: 1 }],
      crons: [
        {
          name: 'payment-reconcile',
          schedule: '*/5 * * * *',
          status: 'failed',
          last_run_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          created_at: '2026-01-01T00:00:00.000Z',
          duration_ms: 12,
          error: 'Stripe down',
        },
      ],
    };
  });

  const get = (url: string) =>
    app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

  it('answers every part from the stored rows', async () => {
    const res = await get('/v1/worker-logs/dashboard');
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body['totals']).toEqual({ jobs: 6, completed: 4, failed: 1, running: 0, unfinished: 1 });
    expect(body['queues']).toEqual([
      {
        queue: 'cron-jobs',
        completed: 4,
        failed: 1,
        running: 0,
        unfinished: 1,
        avgMs: 30,
        maxMs: 70,
      },
    ]);
    const hours = body['hours'] as Array<{ completed: number; failed: number }>;
    expect(hours).toHaveLength(24);
    expect(hours[23]).toMatchObject({ completed: 4, failed: 1 });
    expect(body['crons']).toMatchObject({
      total: 1,
      failed: 1,
      overdue: 0,
      jobs: [{ name: 'payment-reconcile', status: 'failed', error: 'Stripe down', overdue: false }],
    });
    const since = Date.parse(String(body['since']));
    const until = Date.parse(String(body['until']));
    expect(until - since).toBe(24 * 3_600_000);
    expect(state.queries).toHaveLength(3);
  });

  it('reads only the asked parts', async () => {
    const res = await get('/v1/worker-logs/dashboard?parts=crons');
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(Object.keys(body).sort()).toEqual(['crons', 'since', 'until']);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0]).toContain('FROM cronjobs');
  });

  it('pages the crons with cronPage and cronLimit, the first 10 without them', async () => {
    state.results.crons = Array.from({ length: 12 }, (_, i) => ({
      name: `cron-${String(i + 1).padStart(2, '0')}`,
      schedule: '*/5 * * * *',
      status: 'completed',
      last_run_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      created_at: '2026-01-01T00:00:00.000Z',
      duration_ms: 5,
      error: null,
    }));
    type Crons = { total: number; jobs: Array<{ name: string }> };
    const crons = async (query: string): Promise<Crons> => {
      const res = await get(`/v1/worker-logs/dashboard?parts=crons${query}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ crons: Crons }>().crons;
    };
    const first = await crons('');
    expect(first.total).toBe(12);
    expect(first.jobs.map((j) => j.name)).toEqual(
      Array.from({ length: 10 }, (_, i) => `cron-${String(i + 1).padStart(2, '0')}`),
    );
    const second = await crons('&cronPage=2&cronLimit=5');
    expect(second.total).toBe(12);
    expect(second.jobs.map((j) => j.name)).toEqual([
      'cron-06',
      'cron-07',
      'cron-08',
      'cron-09',
      'cron-10',
    ]);
    expect((await crons('&cronPage=3&cronLimit=10')).jobs).toEqual([]);
  });

  it.each(['cronLimit=0', 'cronLimit=101', 'cronPage=0', 'cronPage=x', 'cronLimit=2.5'])(
    'refuses %s before any read',
    async (param) => {
      const res = await get(`/v1/worker-logs/dashboard?parts=crons&${param}`);
      expect(res.statusCode).toBe(400);
      expect(state.queries).toHaveLength(0);
    },
  );

  it('refuses an unknown part', async () => {
    const res = await get('/v1/worker-logs/dashboard?parts=queues,secrets');
    expect(res.statusCode).toBe(400);
    expect(state.queries).toHaveLength(0);
  });

  it('refuses a user without logs:read before any read', async () => {
    state.permissions = new Set(['dashboard:read']);
    const res = await get('/v1/worker-logs/dashboard');
    expect(res.statusCode).toBe(403);
    expect(state.queries).toHaveLength(0);
  });

  it('answers not found to a site-restricted user before any read', async () => {
    state.allSites = false;
    const res = await get('/v1/worker-logs/dashboard');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Not found', code: 'NOT_FOUND' });
    expect(state.queries).toHaveLength(0);
  });

  it('refuses a request without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/worker-logs/dashboard' });
    expect(res.statusCode).toBe(401);
  });
});

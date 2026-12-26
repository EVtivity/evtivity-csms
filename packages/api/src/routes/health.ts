// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '@evtivity/database';
import { sql } from 'drizzle-orm';
import { zodSchema } from '../lib/zod-schema.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { APP_VERSION } from '../lib/app-version.js';

const healthResponse = z
  .object({
    status: z.string(),
    timestamp: z.string(),
    database: z.string(),
    redis: z.string(),
  })
  .loose();

/**
 * How long one check may take. Kubernetes gives a probe 1 second by default and
 * restarts the API when it gets no answer. A database or Redis that hangs is
 * reported as degraded in time instead: a restart of the API does not help it.
 */
export const HEALTH_CHECK_LIMIT_MS = 800;

/**
 * A check of one dependency that answers within the limit. A check that still
 * hangs is waited for again by the next probe, never started a second time, so
 * probes cannot fill the connection pool.
 */
function limitedCheck(
  run: () => Promise<unknown>,
): (onError: (err: unknown) => void) => Promise<'ok' | 'error'> {
  let running: Promise<unknown> | null = null;
  return async (onError) => {
    running ??= Promise.resolve()
      .then(run)
      .finally(() => {
        running = null;
      });
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`No answer within ${String(HEALTH_CHECK_LIMIT_MS)} ms`));
      }, HEALTH_CHECK_LIMIT_MS);
    });
    try {
      await Promise.race([running, limit]);
      return 'ok';
    } catch (err) {
      onError(err);
      return 'error';
    } finally {
      clearTimeout(timer);
    }
  };
}

const checkDatabase = limitedCheck(() => db.execute(sql`SELECT 1`));

const checkRedis = limitedCheck(async () => {
  const pubsub = getPubSub();
  if ('ping' in pubsub && typeof pubsub.ping === 'function') {
    const ok = await (pubsub.ping as () => Promise<boolean>)();
    if (!ok) throw new Error('Redis ping failed');
  }
});

const versionResponse = z.object({ version: z.string() }).loose();

export function healthRoutes(app: FastifyInstance): void {
  app.get(
    '/v1/health',
    {
      schema: {
        tags: ['Health'],
        summary: 'Check API, database, and Redis health',
        operationId: 'getHealth',
        security: [],
        response: { 200: zodSchema(healthResponse) },
      },
    },
    async () => {
      const [dbStatus, redisStatus] = await Promise.all([
        checkDatabase((err) => {
          app.log.warn({ err }, 'Health check database query failed, reporting degraded');
        }),
        checkRedis((err) => {
          app.log.warn({ err }, 'Health check Redis ping failed, reporting degraded');
        }),
      ]);

      const status = dbStatus === 'ok' && redisStatus === 'ok' ? 'ok' : 'degraded';
      return {
        status,
        timestamp: new Date().toISOString(),
        database: dbStatus,
        redis: redisStatus,
      };
    },
  );

  app.get(
    '/v1/version',
    {
      schema: {
        tags: ['Health'],
        summary: 'Get the CSMS backend version',
        operationId: 'getVersion',
        security: [],
        response: { 200: zodSchema(versionResponse) },
      },
    },
    () => ({ version: APP_VERSION }),
  );
}

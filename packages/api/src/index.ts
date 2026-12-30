// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyServerOptions } from 'fastify';
import {
  RedisPubSubClient,
  createLogger,
  createRedisClient,
  initSentry,
  logFormatOptions,
} from '@evtivity/lib';
import { client, getSentryConfig, guardPgConnectionRejections } from '@evtivity/database';
import { noticesSent } from './lib/notices-after-reply.js';
import { closeSimKeyStore } from './lib/sim-keys.js';
import { createShutdownHandler } from './lib/process-shutdown.js';
import { closeJobQueues, initJobQueues } from '@evtivity/lib/job-queues';
import { buildApp } from './app.js';
import { config } from './lib/config.js';
import { setPubSub } from '@evtivity/lib/pubsub-instance';
import { startMetricsServer, stopMetricsServer, registerHttpMetrics } from './plugins/metrics.js';
import {
  startMetricsCollector,
  stopMetricsCollector,
} from './services/metrics-collector.service.js';
import { stopSiteBatches } from './services/site-web-payment.service.js';
import { startCacheInvalidateListener } from './services/cache-invalidate-listener.js';
import { warnRecaptchaDisabled } from './lib/recaptcha-check.js';
import { reportPricingGroupsWithoutDefault } from './lib/pricing-default-report.js';
import { serializeRequestForLog } from '@evtivity/lib/request-log';
import { attachVdv463Server } from './vdv463/server.js';
import { redisFailureStore } from './vdv463/auth-failures.js';
import { readDepotSnapshot } from './services/depot-system-information.js';
import { applyChargingRequests } from './services/depot-system-requests.js';

async function start(): Promise<void> {
  // A backend terminated while postgres.js fetches its array types must not end
  // the process (pg-connection-rejections.ts).
  guardPgConnectionRejections(createLogger('api'));
  const sentryConfig = await getSentryConfig();
  initSentry('evtivity-api', sentryConfig);

  const opts: FastifyServerOptions = {
    trustProxy: config.TRUST_PROXY,
    logger: {
      level: config.LOG_LEVEL,
      ...logFormatOptions,
      serializers: {
        ...logFormatOptions.serializers,
        req: serializeRequestForLog,
      },
    },
  };

  if (config.NODE_ENV !== 'production') {
    (opts.logger as Record<string, unknown>)['transport'] = {
      target: 'pino-pretty',
    };
  }

  // Requests that must reach the worker even while it is stopped add their
  // BullMQ jobs to its queues directly (the api Redis user may write only
  // those queues), so the queues are ready before the first request.
  initJobQueues(config.REDIS_URL);

  // Rate limit counters shared by every API replica. A short connect
  // timeout and one retry keep a Redis outage from holding requests: the limit
  // is skipped then (registerRateLimit).
  const rateLimitRedis = createRedisClient(config.REDIS_URL, 'rate-limit', {
    connectTimeout: 500,
    maxRetriesPerRequest: 1,
  });
  const app = await buildApp({ ...opts, rateLimitRedis });

  registerHttpMetrics(app);
  startMetricsServer(config.METRICS_PORT);
  startMetricsCollector();

  const pubsub = new RedisPubSubClient(config.REDIS_URL);
  setPubSub(pubsub);

  // Guest session linking + payment finalization is intentionally NOT
  // wired here. It runs in the worker package via startGuestSessionBridge
  // (BullMQ jobId dedup) so multiple API replicas don't all process the
  // same TransactionStarted event and create duplicate payment_records.
  // dev:worker is required for guest charging in dev mode.

  // Station screen renders run in the worker through the station-messages
  // queue, once per event across replicas (station-message-worker.ts), not in
  // every API pod.
  const cacheInvalidateSubscription = await startCacheInvalidateListener(app.log);

  app.addHook('onClose', async () => {
    // Before pub/sub and the database close: running stations still need both.
    await stopSiteBatches();
    // The notices of a large import: they need the database and pub/sub too.
    await noticesSent();
    stopMetricsCollector();
    await stopMetricsServer();
    await cacheInvalidateSubscription.unsubscribe();
    await closeJobQueues();
    await closeSimKeyStore();
    await pubsub.close();
    await rateLimitRedis.quit();
  });

  // Without handlers SIGTERM kills the process at once: in-flight requests
  // are cut and the onClose hooks above never run.
  const shutdown = createShutdownHandler({
    closeApp: () => app.close(),
    closeDatabase: () => client.end({ timeout: 5 }),
    exit: (code) => process.exit(code),
    logger: app.log,
  });
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  // The bus depot interface (VDV 463) shares the API port: /vdv463 upgrades.
  // Attached before listen: Fastify takes no hook once it listens.
  const vdv463 = attachVdv463Server(app.server, {
    log: app.log,
    pubsub,
    trustProxy: config.TRUST_PROXY,
    allowPlain: config.NODE_ENV === 'development' || config.NODE_ENV === 'test',
    failures: redisFailureStore(rateLimitRedis, app.log),
    readSnapshot: readDepotSnapshot,
    applyRequests: (system, list) => applyChargingRequests(system, list, { log: app.log }),
  });
  app.addHook('preClose', async () => {
    await vdv463.close();
  });
  await app.listen({ port: config.API_PORT, host: config.API_HOST });
  warnRecaptchaDisabled(app.log);
  app.log.info(`API server listening on ${config.API_HOST}:${String(config.API_PORT)}`);
  await reportPricingGroupsWithoutDefault(client, app.log);
}

start().catch((err: unknown) => {
  console.error('Failed to start API server:', err);
  process.exit(1);
});

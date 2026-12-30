// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { Redis } from 'ioredis';
import { OcppServer } from './server/ocpp-server.js';
import { CommandListener } from './server/command-listener.js';
import {
  PgEventPersistence,
  client,
  getSentryConfig,
  guardPgConnectionRejections,
} from '@evtivity/database';
import {
  RedisPubSubClient,
  RedisConnectionRegistry,
  initSentry,
  createRedisClient,
} from '@evtivity/lib';
import { registerProjections } from './server/event-projections.js';
import { subscribeOcppEventSettingsInvalidation } from './server/notification-dispatcher.js';
import { subscribePncCommands } from './services/pki/root-certificate-refresh.js';
import { startSessionEndSweep, subscribeSessionEndRequests } from './server/csms-session-end.js';
import { setAuthorizeLogPubSub } from './authorization/authorize-log.js';
import { setCsmsEventPublisher } from '@evtivity/lib/csms-event-announcer';
import { setSimulatedEventSink } from './lib/payments.js';
import { queueSimulatedSink } from '@evtivity/payments';
import { closeJobQueues, initJobQueues } from '@evtivity/lib/job-queues';
import { config } from './lib/config.js';
import { buildOcppProcessConfig } from './lib/process-config.js';
import {
  createRedisKnownGoodStore,
  createRedisStationAttemptStore,
} from './server/middleware/station-auth-known-good.js';
import { knownGoodKeyFrom } from './server/middleware/station-password-verifier.js';
import { connectionAuthLimitsFromConfig } from './server/connection-auth-limiter.js';
import { warnWithoutMessageConnections } from './server/site-row-queue.js';

const OCPP_PORT = config.OCPP_PORT;
const OCPP_HOST = config.OCPP_HOST;
const OCPP_HEALTH_PORT = config.OCPP_HEALTH_PORT;
const REDIS_URL = config.REDIS_URL;

const OCPP_TLS_PORT = config.OCPP_TLS_PORT ?? 8443;

// Resolve the instance ID that RedisConnectionRegistry uses to route station
// commands to the pod that owns each WebSocket. Helm sets OCPP_INSTANCE_ID
// from the pod name via the Downward API; ECS Fargate has no such API, so
// we read the task ID from the metadata endpoint at startup. Local dev
// falls back to hostname().
async function deriveInstanceId(): Promise<string> {
  if (config.OCPP_INSTANCE_ID != null && config.OCPP_INSTANCE_ID !== '') {
    return config.OCPP_INSTANCE_ID;
  }
  const metadataUri = process.env['ECS_CONTAINER_METADATA_URI_V4'];
  if (metadataUri != null && metadataUri !== '') {
    try {
      const res = await fetch(`${metadataUri}/task`);
      const data = (await res.json()) as { TaskARN?: string };
      const taskId = (data.TaskARN ?? '').split('/').pop();
      if (taskId != null && taskId !== '') return `ocpp-${taskId}`;
    } catch (err) {
      server
        .getLogger()
        .warn({ err }, 'ECS task metadata lookup failed; using the hostname as instance ID');
    }
  }
  return hostname();
}

// Resolve TLS material from either env var (ECS / Secrets Manager) or file
// path (Helm / Kubernetes Secret volume). The *_PEM forms take precedence
// because the CDK injects them directly; the path forms are read from disk.
function resolvePem(pem: string | undefined, path: string | undefined): string | undefined {
  if (pem != null && pem !== '') return pem;
  if (path != null && path !== '') return readFileSync(path, 'utf-8');
  return undefined;
}
const OCPP_TLS_CERT = resolvePem(config.OCPP_TLS_CERT_PEM, config.OCPP_TLS_CERT);
const OCPP_TLS_KEY = resolvePem(config.OCPP_TLS_KEY_PEM, config.OCPP_TLS_KEY);
const OCPP_TLS_CA = resolvePem(config.OCPP_TLS_CA_PEM, config.OCPP_TLS_CA);

const eventPersistence = new PgEventPersistence();
const server = new OcppServer({
  eventPersistence,
  sql: client,
  trustedProxyCidrs: config.OCPP_TRUSTED_PROXY_CIDRS,
  connectionAuthLimits: connectionAuthLimitsFromConfig(config),
  wsCompression: config.OCPP_WS_COMPRESSION,
});
let commandListener: CommandListener | null = null;
let cacheInvalidateSub: { unsubscribe: () => Promise<void> } | null = null;
let stationAuthInvalidateSub: { unsubscribe: () => Promise<void> } | null = null;
let pncCommandsSub: { unsubscribe: () => Promise<void> } | null = null;
let sessionEndSub: { unsubscribe: () => Promise<void> } | null = null;
let stopSessionEndSweep: (() => void) | null = null;
let healthServer: Server | null = null;
let pubsub: RedisPubSubClient | null = null;
let registryRedis: Redis | null = null;
let shuttingDown = false;

async function start(): Promise<void> {
  // A backend terminated while postgres.js fetches its array types must not end
  // the process (pg-connection-rejections.ts).
  guardPgConnectionRejections(server.getLogger());
  const sentryConfig = await getSentryConfig();
  initSentry('evtivity-ocpp', sentryConfig);

  warnWithoutMessageConnections(
    server.getLogger(),
    client.options.max,
    config.OCPP_AUTH_MAX_CONCURRENT,
  );

  const instanceId = await deriveInstanceId();

  // Station events add worker jobs (maintenance re-assert, station screens,
  // station-watch alerts, simulated payment events) to the worker's queues
  // directly, so the queues are ready before the first station connects.
  initJobQueues(REDIS_URL);
  setSimulatedEventSink(queueSimulatedSink());

  const tls =
    OCPP_TLS_CERT != null && OCPP_TLS_KEY != null
      ? { cert: OCPP_TLS_CERT, key: OCPP_TLS_KEY, ca: OCPP_TLS_CA, port: OCPP_TLS_PORT }
      : undefined;
  const processConfig = buildOcppProcessConfig(config, {
    enabled: tls != null,
    port: tls != null ? OCPP_TLS_PORT : null,
    clientCaConfigured: OCPP_TLS_CA != null,
  });
  pubsub = new RedisPubSubClient(REDIS_URL);
  setAuthorizeLogPubSub(pubsub);
  // List refresh notices of the services and writers this process calls (csms_events).
  setCsmsEventPublisher(pubsub);

  // Create a separate Redis client for the connection registry (not the pub/sub client)
  registryRedis = createRedisClient(REDIS_URL, 'connection-registry');
  const registry = new RedisConnectionRegistry(registryRedis);

  // Known-good station credentials shared by every OCPP pod, so a
  // station that holds its password is accepted after a restart or on another
  // pod without argon2 and whatever its address's lockout.
  server.useKnownGoodStore(
    createRedisKnownGoodStore(registryRedis, server.getLogger()),
    knownGoodKeyFrom(config.SETTINGS_ENCRYPTION_KEY),
  );
  // The station check budget and slow check, shared by every OCPP pod, so the
  // guess rate for one station id does not grow with the number of pods.
  server.useStationAttemptStore(createRedisStationAttemptStore(registryRedis));

  // Pass registry to connection manager for station ownership tracking
  server.getConnectionManager().setRegistry(registry, instanceId);

  registerProjections(server.getEventBus(), pubsub, {
    registry,
    instanceId,
  });

  commandListener = new CommandListener(
    pubsub,
    server.getDispatcher(),
    server.getLogger(),
    server.getEventBus(),
    {
      registry,
      instanceId,
      databaseNow: async () => {
        const [row] = await client<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
        return row.now;
      },
    },
  );
  await commandListener.start();

  // Cross-process cache invalidation: the API publishes here after an
  // operator updates OCPP event settings. The subscription keeps each pod&#39;s
  // in-memory dispatcher cache fresh without waiting for the 60s TTL.
  cacheInvalidateSub = await subscribeOcppEventSettingsInvalidation(pubsub);
  // The API publishes a station auth invalidation after a station's password
  // or security profile changes; every pod evicts its cached password check.
  stationAuthInvalidateSub = await server.subscribeStationAuthInvalidation(pubsub);
  pncCommandsSub = await subscribePncCommands(pubsub);

  // The API ends a ghost session (TxNotFound) here, through the normal
  // session end: final cost, settlement, receipt.
  sessionEndSub = await subscribeSessionEndRequests(
    pubsub,
    client,
    server.getEventBus(),
    server.getLogger(),
  );
  // The backstop: ends sessions whose end request message was lost.
  stopSessionEndSweep = startSessionEndSweep(
    client,
    server.getEventBus(),
    server.getLogger(),
    undefined,
    pubsub,
  );

  // Last: a station connects and sends within milliseconds after a restart,
  // and a message that arrives before the projections listen is answered and
  // then lost (finding F10).
  await server.start({ port: OCPP_PORT, host: OCPP_HOST, tls, instanceId, processConfig });

  // Health check HTTP server
  // Returns 503 during shutdown so Kubernetes stops routing traffic before
  // connections are drained (readiness probe fails, pod is removed from Service).
  healthServer = createServer((_req, res) => {
    if (shuttingDown) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'shutting_down',
          timestamp: new Date().toISOString(),
          connectedStations: server.getConnectionManager().count(),
        }),
      );
      return;
    }

    const connectedStations = server.getConnectionManager().count();
    // Running, queued, and refused station connection authentications.
    const connectionAuth = server.getConnectionAuthStats();

    if (pubsub == null) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'degraded',
          timestamp: new Date().toISOString(),
          connectedStations,
          connectionAuth,
          redis: 'error',
        }),
      );
      return;
    }

    pubsub
      .ping()
      .then((redisOk) => {
        const status = redisOk ? 'ok' : 'degraded';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status,
            timestamp: new Date().toISOString(),
            connectedStations,
            connectionAuth,
            redis: redisOk ? 'ok' : 'error',
          }),
        );
      })
      .catch(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'degraded',
            timestamp: new Date().toISOString(),
            connectedStations,
            connectionAuth,
            redis: 'error',
          }),
        );
      });
  });
  healthServer.listen(OCPP_HEALTH_PORT, OCPP_HOST);
}

async function shutdown(): Promise<void> {
  // SIGINT and SIGTERM can both arrive; run the sequence once.
  if (shuttingDown) return;
  server.getLogger().info('Shutting down OCPP server');
  shuttingDown = true;
  if (healthServer != null) {
    healthServer.close();
  }
  if (commandListener != null) {
    await commandListener.stop();
  }
  if (cacheInvalidateSub != null) {
    await cacheInvalidateSub.unsubscribe();
  }
  if (stationAuthInvalidateSub != null) {
    await stationAuthInvalidateSub.unsubscribe();
  }
  if (pncCommandsSub != null) {
    await pncCommandsSub.unsubscribe();
  }
  if (sessionEndSub != null) {
    await sessionEndSub.unsubscribe();
  }
  if (stopSessionEndSweep != null) {
    stopSessionEndSweep();
  }
  // Stops accepting connections, closes the station sockets, and waits for
  // the station.Disconnected projections and other event handlers to finish.
  // Those handlers use pub/sub, the connection registry and the database, so
  // the clients close only after it returns.
  await server.stop();
  setSimulatedEventSink(null);
  await closeJobQueues();
  if (pubsub != null) {
    await pubsub.close();
  }
  if (registryRedis != null) {
    registryRedis.disconnect();
  }
  await client.end();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});

start().catch((err: unknown) => {
  server.getLogger().error({ err }, 'OCPP server failed to start');
  process.exit(1);
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { Redis } from 'ioredis';
import { createInFlightTracker, createLogger, tryParseJson, withLock } from '@evtivity/lib';
import type { PubSubClient, Subscription } from '@evtivity/lib';
import { drainListener, trackListenerWork } from '../lib/listener-drain.js';
import { db, ocpiSyncLog } from '@evtivity/database';
import { announceSyncLogChange } from '../lib/pubsub.js';
import { REGISTRATION_NOT_STORED, initiateRegistration } from './credentials.service.js';
import type { OcpiVersion } from '../types/ocpi.js';

const logger = createLogger('ocpi-register-listener');
const CHANNEL = 'ocpi_register';

interface RegisterNotification {
  partnerId: string;
  /** Names the operator's request: every OCPI server gets the message, one runs it. */
  requestId?: string;
  versionUrl?: string;
  preferredVersion?: OcpiVersion;
}

function isRegisterNotification(payload: unknown): payload is RegisterNotification {
  if (payload == null || typeof payload !== 'object') return false;
  const obj = payload as Record<string, unknown>;
  return typeof obj['partnerId'] === 'string';
}

/** The result for the partner page, which waits for it. Fail-open: the handshake is over. */
async function recordResult(partnerId: string, error: string | null): Promise<void> {
  try {
    await db.insert(ocpiSyncLog).values({
      partnerId,
      module: 'credentials',
      direction: 'push',
      action: 'register',
      status: error == null ? 'completed' : 'failed',
      errorMessage: error,
    });
    announceSyncLogChange();
  } catch (err) {
    logger.warn({ partnerId, err }, 'Registration result not recorded');
  }
}

/** The reason of a request refused since another one runs; the partner page words it. */
const REGISTRATION_RUNNING = 'PARTNER_REGISTRATION_RUNNING';

/** How long a request stays claimed: longer than a message can be late. */
const REQUEST_CLAIM_MS = 10 * 60_000;

/**
 * Runs a registration on one OCPI server only: the first one claims the
 * request, and two requests for one partner never run at once. Two handshakes
 * side by side left the partner with a token of ours we had retired. Without a
 * Redis client (unit tests) it runs directly.
 */
async function runOnce(
  lockRedis: Redis | undefined,
  { partnerId, requestId }: RegisterNotification,
  run: () => Promise<void>,
): Promise<void> {
  if (lockRedis == null) {
    await run();
    return;
  }
  if (requestId != null) {
    const key = `opl:register-request:${requestId}`;
    if ((await lockRedis.set(key, '1', 'PX', REQUEST_CLAIM_MS, 'NX')) == null) return;
  }
  const { acquired } = await withLock(lockRedis, `opl:${partnerId}:register`, run, {
    acquireTimeoutMs: 0,
    ttlMs: REQUEST_CLAIM_MS,
    renewMs: 60_000,
  });
  if (acquired) return;
  logger.info({ partnerId }, 'OCPI registration already in progress; skipping');
  // The operator's second request waits for its result. Without a request id
  // (an older API) this may be the same request on another server.
  if (requestId != null) await recordResult(partnerId, REGISTRATION_RUNNING);
}

async function handleRegisterNotification(
  payload: string,
  lockRedis: Redis | undefined,
): Promise<void> {
  const parsed = tryParseJson(payload);
  if (parsed === undefined) {
    logger.warn({ payload }, 'Invalid JSON on ocpi_register channel');
    return;
  }

  if (!isRegisterNotification(parsed)) {
    logger.warn({ payload }, 'Malformed ocpi_register notification (missing partnerId)');
    return;
  }

  await runOnce(lockRedis, parsed, () => register(parsed));
}

/** Why a registration failed, for the partner page: a database error never shows its statement. */
function failureReason(err: unknown): string {
  if (err instanceof DrizzleQueryError) return REGISTRATION_NOT_STORED;
  if (!(err instanceof Error) || err.name === 'PostgresError') return REGISTRATION_NOT_STORED;
  return err.message;
}

async function register({ partnerId, preferredVersion }: RegisterNotification): Promise<void> {
  try {
    logger.info({ partnerId, preferredVersion }, 'Starting outbound OCPI registration');
    await initiateRegistration(partnerId, preferredVersion ?? '2.2.1');
    logger.info({ partnerId }, 'Outbound OCPI registration completed');
    await recordResult(partnerId, null);
  } catch (err) {
    // Registration failure is logged but not rethrown — the worker channel
    // is fire-and-forget and the partner keeps the status it had, so the
    // operator can retry from the UI after fixing the underlying problem.
    logger.error({ partnerId, err }, 'Outbound OCPI registration failed');
    await recordResult(partnerId, failureReason(err));
  }
}

export class OcpiRegisterListener {
  private readonly pubsub: PubSubClient;
  private subscription: Subscription | null = null;
  private readonly inFlight = createInFlightTracker();
  private readonly lockRedis: Redis | undefined;

  constructor(pubsub: PubSubClient, lockRedis?: Redis) {
    this.pubsub = pubsub;
    this.lockRedis = lockRedis;
  }

  async start(): Promise<void> {
    this.subscription = await this.pubsub.subscribe(CHANNEL, (payload: string) => {
      trackListenerWork(this.inFlight, logger, () =>
        handleRegisterNotification(payload, this.lockRedis),
      );
    });
    logger.info({ channel: CHANNEL }, 'Listening for OCPI register notifications');
  }

  async stop(): Promise<void> {
    if (this.subscription != null) {
      await this.subscription.unsubscribe();
      this.subscription = null;
    }
    await drainListener(this.inFlight, logger);
    logger.info('OCPI register listener stopped');
  }
}

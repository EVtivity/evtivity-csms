// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PubSubClient } from './pubsub.js';

/**
 * Cross-process cache invalidation channel. The API publishes here; every
 * OCPP process subscribes and clears the named in-memory cache.
 */
export const CACHE_INVALIDATE_CHANNEL = 'cache_invalidate';

/**
 * Message kind that evicts one station's cached connection authentication in
 * every OCPP process, after its password or security profile changed.
 */
export const STATION_AUTH_INVALIDATION_KIND = 'station_auth';

export function stationAuthInvalidationPayload(stationDbId: string): string {
  return JSON.stringify({ kind: STATION_AUTH_INVALIDATION_KIND, stationId: stationDbId });
}

/** The station database id of a station auth invalidation, or null for any other message. */
export function parseStationAuthInvalidation(msg: unknown): string | null {
  if (typeof msg !== 'object' || msg == null) return null;
  const { kind, stationId } = msg as { kind?: unknown; stationId?: unknown };
  if (kind !== STATION_AUTH_INVALIDATION_KIND) return null;
  return typeof stationId === 'string' && stationId !== '' ? stationId : null;
}

interface WarnLogger {
  warn: (obj: unknown, msg?: string) => void;
}

/**
 * Fail-open: the OCPP auth cache keys every entry on the stored password hash,
 * which it reads from the database on each connection, so a changed password
 * never matches an old entry even when this message is lost. The message
 * evicts the entry at once as a second layer.
 */
export async function publishStationAuthInvalidation(
  pubsub: PubSubClient,
  stationDbId: string,
  log: WarnLogger,
): Promise<void> {
  try {
    await pubsub.publish(CACHE_INVALIDATE_CHANNEL, stationAuthInvalidationPayload(stationDbId));
  } catch (err: unknown) {
    log.warn({ err, stationDbId }, 'Failed to publish station auth cache invalidation');
  }
}

/**
 * Message kind that closes a station's live connection in the OCPP process
 * that holds it, after the station was blocked (rejected or deleted). The
 * connection authentication refuses a blocked station, so it cannot
 * reconnect. Carries the OCPP identity, the key of the connection registry.
 */
export const STATION_DISCONNECT_KIND = 'station_disconnect';

export function stationDisconnectPayload(stationOcppId: string): string {
  return JSON.stringify({ kind: STATION_DISCONNECT_KIND, stationId: stationOcppId });
}

/** The OCPP identity of a station disconnect message, or null for any other message. */
export function parseStationDisconnect(msg: unknown): string | null {
  if (typeof msg !== 'object' || msg == null) return null;
  const { kind, stationId } = msg as { kind?: unknown; stationId?: unknown };
  if (kind !== STATION_DISCONNECT_KIND) return null;
  return typeof stationId === 'string' && stationId !== '' ? stationId : null;
}

/**
 * Fail-open: the station is already blocked, deleted or no member of its Local
 * Controller in the database, so its next connection is refused even when this
 * message is lost; the message only ends
 * the connection it holds now.
 */
export async function publishStationDisconnect(
  pubsub: PubSubClient,
  stationOcppId: string,
  log: WarnLogger,
): Promise<void> {
  try {
    await pubsub.publish(CACHE_INVALIDATE_CHANNEL, stationDisconnectPayload(stationOcppId));
  } catch (err: unknown) {
    log.warn({ err, stationOcppId }, 'Failed to publish the station disconnect');
  }
}

/**
 * Message kind after the charger certificate authorities changed (created, imported, replaced or
 * no longer trusted): every OCPP process reads them again.
 */
export const CHARGER_TRUST_KIND = 'charger_trust';

export function chargerTrustPayload(): string {
  return JSON.stringify({ kind: CHARGER_TRUST_KIND });
}

export function isChargerTrustMessage(msg: unknown): boolean {
  return (
    typeof msg === 'object' &&
    msg != null &&
    (msg as { kind?: unknown }).kind === CHARGER_TRUST_KIND
  );
}

/** Fail-open: every OCPP process also reads the authorities each minute. */
export async function publishChargerTrustChanged(
  pubsub: PubSubClient,
  log: WarnLogger,
): Promise<void> {
  try {
    await pubsub.publish(CACHE_INVALIDATE_CHANNEL, chargerTrustPayload());
  } catch (err: unknown) {
    log.warn({ err }, 'Failed to publish the charger certificate authority change');
  }
}

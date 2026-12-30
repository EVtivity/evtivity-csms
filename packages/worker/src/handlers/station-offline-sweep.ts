// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import type postgres from 'postgres';
import type { Redis } from 'ioredis';
import {
  client,
  findStaleOnlineStations,
  getDataPlanValues,
  isRoamingEnabled,
  markStationOfflineIfStale,
  stationAuditLog,
  writeAudit,
} from '@evtivity/database';
import {
  createRedisClient,
  offlineSweepThresholdMs,
  RedisConnectionRegistry,
  shouldMarkStationOffline,
} from '@evtivity/lib';
import type { ConnectionRegistry, DataPlan, PubSubClient } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { cancelHoldsForStationOutage } from '@evtivity/services/reservation-expiry';
import type { StationOutageInput } from '@evtivity/services/reservation-expiry';
import { notifyReservationDriver } from '@evtivity/services/reservation-notify';
import type { ReservationNoticeTarget } from '@evtivity/services/reservation-notify';
import { dropStalePasswords } from '@evtivity/services/station-security-state';
import { paymentContext } from '../lib/payments.js';

let redis: Redis | null = null;

function registryStore(): Redis {
  if (redis == null) {
    redis = createRedisClient(
      process.env['REDIS_URL'] ?? 'redis://localhost:6379',
      'station-offline-sweep',
      { maxRetriesPerRequest: 2 },
    );
  }
  return redis;
}

export interface OfflineSweepDeps {
  sql: postgres.Sql;
  registry: ConnectionRegistry;
  pubsub: PubSubClient;
  /** The heartbeat interval of each data plan; a station's plan picks its threshold. */
  heartbeatSeconds: Readonly<Record<DataPlan, number>>;
  roamingEnabled: () => Promise<boolean>;
  /** Cancels the station's active holds (G16), returns how many. */
  cancelHolds: (input: StationOutageInput) => Promise<number>;
  /** Tells the driver of a hold in use that the station went away. */
  notifyStationFaulted: (target: ReservationNoticeTarget) => Promise<void>;
}

export interface OfflineSweepResult {
  candidates: number;
  markedOffline: number;
}

/**
 * Marks offline the stations an OCPP process left online when it died
 * without publishing station.Disconnected. A station is offline only when
 * no OCPP pod holds its connection registry key AND nothing arrived from it
 * within the heartbeat timeout plus slack. A registry lookup failure stops
 * the run: the sweep never marks a station offline it could not check.
 */
export async function runStationOfflineSweep(
  deps: OfflineSweepDeps,
  log: Logger,
): Promise<OfflineSweepResult> {
  const thresholds = {
    wifi_or_wired: offlineSweepThresholdMs(deps.heartbeatSeconds.wifi_or_wired),
    cellular: offlineSweepThresholdMs(deps.heartbeatSeconds.cellular),
  };
  const candidates = await findStaleOnlineStations(deps.sql, thresholds);
  let markedOffline = 0;

  for (const station of candidates) {
    let registryOwner: string | null;
    try {
      registryOwner = await deps.registry.getInstanceId(station.stationId);
    } catch (err) {
      log.warn(
        { err, stationId: station.stationId },
        'Connection registry lookup failed; offline sweep stopped until the next run',
      );
      break;
    }
    if (
      !shouldMarkStationOffline({
        registryOwner,
        lastActivityAt: station.lastActivityAt,
        staleBefore: station.staleBefore,
      })
    ) {
      continue;
    }

    let marked;
    try {
      marked = await markStationOfflineIfStale(deps.sql, station.id, station.thresholdMs);
    } catch (err) {
      log.warn({ err, stationId: station.stationId }, 'Offline sweep failed for a station');
      continue;
    }
    if (marked == null) continue;
    markedOffline++;
    log.info(
      { stationId: station.stationId, lastActivityAt: station.lastActivityAt },
      'Station marked offline: no OCPP connection and no recent activity',
    );
    await publishStationOffline(deps, station.id, station.stationId, marked.siteId, log);
  }

  return { candidates: candidates.length, markedOffline };
}

// The effects the station.Disconnected projection has after its database
// writes: SSE, OCPI location push, the active holds cancelled as system with
// no fee (G16, decision E12), and the fault notice for holds in use. All
// fail-open: the station is already stored offline.
async function publishStationOffline(
  deps: OfflineSweepDeps,
  stationUuid: string,
  stationOcppId: string,
  siteId: string | null,
  log: Logger,
): Promise<void> {
  try {
    await deps.pubsub.publish(
      'csms_events',
      JSON.stringify({
        eventType: 'station.status',
        stationId: stationUuid,
        siteId,
        sessionId: null,
      }),
    );
  } catch (err) {
    log.warn({ err, stationId: stationOcppId }, 'station.status publish failed');
  }
  if (siteId != null) {
    try {
      if (await deps.roamingEnabled()) {
        await deps.pubsub.publish('ocpi_push', JSON.stringify({ type: 'location', siteId }));
      }
    } catch (err) {
      log.warn({ err, stationId: stationOcppId }, 'OCPI location push publish failed');
    }
  }
  try {
    await deps.cancelHolds({ stationUuid, stationOcppId, siteId, cause: 'offline' });
  } catch (err) {
    log.warn(
      { err, stationId: stationOcppId },
      'Cancelling the holds of the offline station failed',
    );
  }
  try {
    const reservations = await deps.sql<
      { id: string; reservation_id: number; driver_id: string | null }[]
    >`
      SELECT id, reservation_id, driver_id FROM reservations
      WHERE station_id = ${stationUuid} AND status = 'in_use'
    `;
    for (const r of reservations) {
      if (r.driver_id == null) continue;
      try {
        await deps.notifyStationFaulted({
          reservationDbId: r.id,
          reservationOcppId: r.reservation_id,
          stationOcppId,
          driverId: r.driver_id,
        });
      } catch (err) {
        log.warn({ err, reservationId: r.id }, 'reservation.StationFaulted notification failed');
      }
    }
  } catch (err) {
    log.warn(
      { err, stationId: stationOcppId },
      'Reservation lookup for the offline station failed',
    );
  }
}

/**
 * Ends the passwords that were sent to a station and that it does not use a day later, with an audit
 * row. Runs after the sweep, which has just told who is offline: those keep both.
 */
export async function endStalePasswords(sql: postgres.Sql, log: Logger): Promise<void> {
  for (const id of await dropStalePasswords(sql)) {
    await writeAudit(
      { table: stationAuditLog, idColumn: 'station_id' },
      {
        entityId: id,
        entityIdSnapshot: id,
        action: 'updated',
        actor: 'system',
        actorLabel: 'station-offline-sweep',
        notes:
          'The new password the station did not confirm is not accepted any more: the station restarted and used the old one for 24 hours',
      },
      undefined,
      log,
    );
    log.info({ stationId: id }, 'Unconfirmed station password ended');
  }
}

export async function stationOfflineSweepHandler(log: Logger): Promise<void> {
  const pubsub = getPubSub();
  const expiryDeps = {
    pubsub,
    payments: paymentContext(log, 'station-offline-sweep'),
    logger: log,
  };
  const result = await runStationOfflineSweep(
    {
      sql: client,
      registry: new RedisConnectionRegistry(registryStore()),
      pubsub,
      heartbeatSeconds: {
        wifi_or_wired: (await getDataPlanValues('wifi_or_wired')).heartbeatInterval,
        cellular: (await getDataPlanValues('cellular')).heartbeatInterval,
      },
      roamingEnabled: isRoamingEnabled,
      cancelHolds: (input) => cancelHoldsForStationOutage(expiryDeps, input),
      notifyStationFaulted: (target) =>
        notifyReservationDriver('reservation.StationFaulted', target, {}, { pubsub, logger: log }),
    },
    log,
  );
  if (result.markedOffline > 0) {
    log.info(result, 'Offline sweep marked stations offline');
  }
  await endStalePasswords(client, log);
}

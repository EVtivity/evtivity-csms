// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { isLocalControllerEnabled } from '@evtivity/database';
import type { DomainEvent, Logger } from '@evtivity/lib';
import { LOCAL_CONTROLLER_OFFLINE_GROUP_WINDOW_MS } from '@evtivity/lib/local-controller';
import {
  LOCAL_CONTROLLER_OFFLINE_EVENT,
  LOCAL_CONTROLLER_ONLINE_EVENT,
  notifyLocalControllerOperators,
} from '@evtivity/services/local-controller-alerts';
import { SERVER_SHUTDOWN_DISCONNECT_REASON } from './graceful-shutdown.js';

/**
 * Grouped offline alerts of Local Controllers (plan 2026-12-12, 8.5). A
 * member's CSMS connection runs through its controller, so when the
 * controller's own connection drops (a WAN cut, a controller restart) its
 * members drop at about the same time, in either order: each socket is
 * closed on its own missed pings, possibly on another OCPP instance. A
 * member's disconnect belongs to its controller when the controller's own
 * connection is offline and dropped within the window of the member's
 * disconnect. Such a member sends no station.Disconnected notification; the
 * controller sends one localController.Offline alert instead. When that alert
 * went out, the controller's next connection sends one localController.Online
 * alert (`local_controllers.offline_alert_at`, claimed once, so a recovery
 * alerts once on whichever OCPP instance the controller reconnects to).
 */

/**
 * At most one localController.Offline alert, and one localController.Online
 * alert, per controller and process in this time.
 */
export const LOCAL_CONTROLLER_OFFLINE_ALERT_COOLDOWN_MS = 15 * 60_000;

function disconnectReason(event: DomainEvent): string | null {
  const reason = event.payload['reason'];
  return typeof reason === 'string' ? reason : null;
}

/**
 * The controller a member's disconnect at `at` belongs to: the member's
 * controller has its own connection offline, recorded its disconnect (not a
 * CSMS shutdown) within `windowMs` of `at`, and its offline alert went out
 * for that outage. Null otherwise: the member's own notice goes out.
 */
export async function offlineControllerOf(
  sql: postgres.Sql,
  memberUuid: string,
  at: Date,
  windowMs: number,
): Promise<string | null> {
  const from = new Date(at.getTime() - windowMs);
  const to = new Date(at.getTime() + windowMs);
  const rows = await sql<{ id: string }[]>`
    SELECT lc.id
    FROM charging_stations m
    JOIN charging_stations lc ON lc.id = m.local_controller_id AND lc.kind = 'local_controller'
    JOIN local_controllers lcx ON lcx.station_id = lc.id
    WHERE m.id = ${memberUuid}
      AND lc.is_online = false
      -- Grouped only into an alert sent for this outage (CSMS review L5): an
      -- outage inside the alert cooldown sends the member notices instead.
      AND lcx.offline_alert_at IS NOT NULL AND lcx.offline_alert_at >= ${from}
      AND EXISTS (
        SELECT 1 FROM connection_logs l
        WHERE l.station_id = lc.id AND l.event = 'disconnected'
          AND l.created_at >= ${from} AND l.created_at <= ${to}
          AND (l.metadata ->> 'reason') IS DISTINCT FROM ${SERVER_SHUTDOWN_DISCONNECT_REASON}
      )
  `;
  return rows[0]?.id ?? null;
}

export interface LocalControllerOfflineDeps {
  sql: postgres.Sql;
  logger: Logger;
  templatesDirs: readonly string[];
  windowMs?: number | undefined;
}

export class LocalControllerOfflineGrouping {
  private readonly windowMs: number;
  private readonly lastAlertAt = new Map<string, number>();
  private readonly lastOnlineAlertAt = new Map<string, number>();

  constructor(private readonly deps: LocalControllerOfflineDeps) {
    this.windowMs = deps.windowMs ?? LOCAL_CONTROLLER_OFFLINE_GROUP_WINDOW_MS;
  }

  /**
   * The station.Disconnected notification of a station: sent at once unless
   * the station is a member of a controller. A member whose controller is
   * already offline sends nothing; otherwise the decision waits one window
   * for the controller's own disconnect. A failed read sends the ordinary
   * notification (fail-open toward telling the operator).
   */
  async stationDisconnected(
    event: DomainEvent,
    resolveStationUuid: () => Promise<string | null>,
    send: (deferred: boolean) => Promise<void>,
  ): Promise<void> {
    if (disconnectReason(event) === SERVER_SHUTDOWN_DISCONNECT_REASON) {
      await send(false);
      return;
    }
    const at = event.occurredAt ?? new Date();
    let stationUuid: string | null;
    try {
      stationUuid = (await isLocalControllerEnabled()) ? await resolveStationUuid() : null;
      if (stationUuid == null || !(await this.isMember(stationUuid))) {
        await send(false);
        return;
      }
      if (await this.grouped(event, stationUuid, at)) return;
    } catch (err: unknown) {
      this.deps.logger.warn(
        { err, stationId: event.aggregateId },
        'Local controller offline check failed; sending the station offline notification',
      );
      await send(false);
      return;
    }
    const member = stationUuid;
    const timer = setTimeout(() => {
      void this.decideLater(event, member, at, send);
    }, this.windowMs);
    timer.unref();
  }

  private async decideLater(
    event: DomainEvent,
    stationUuid: string,
    at: Date,
    send: (deferred: boolean) => Promise<void>,
  ): Promise<void> {
    try {
      if (await this.grouped(event, stationUuid, at)) return;
    } catch (err: unknown) {
      this.deps.logger.warn(
        { err, stationId: event.aggregateId },
        'Local controller offline check failed; sending the station offline notification',
      );
    }
    try {
      await send(true);
    } catch (err: unknown) {
      this.deps.logger.warn(
        { err, stationId: event.aggregateId },
        'Deferred station offline notification failed',
      );
    }
  }

  private async isMember(stationUuid: string): Promise<boolean> {
    const rows = await this.deps.sql`
      SELECT 1 FROM charging_stations WHERE id = ${stationUuid} AND local_controller_id IS NOT NULL
    `;
    return rows.length > 0;
  }

  private async grouped(event: DomainEvent, stationUuid: string, at: Date): Promise<boolean> {
    const controllerUuid = await offlineControllerOf(this.deps.sql, stationUuid, at, this.windowMs);
    if (controllerUuid == null) return false;
    this.deps.logger.info(
      { stationId: event.aggregateId, localControllerId: controllerUuid },
      'Member offline through its offline local controller; grouped into the controller alert',
    );
    return true;
  }

  /**
   * The grouped alert: a controller's own connection dropped (not a CSMS
   * shutdown). Emails the operators of its site once per cooldown, with the
   * number of members that go offline with it. Fail-open.
   */
  async controllerDisconnected(event: DomainEvent, stationUuid: string): Promise<void> {
    if (disconnectReason(event) === SERVER_SHUTDOWN_DISCONNECT_REASON) return;
    try {
      if (!(await isLocalControllerEnabled())) return;
      const [row] = await this.deps.sql<{ dns_name: string; member_count: number }[]>`
        SELECT lc.dns_name,
          (SELECT count(*)::int FROM charging_stations m WHERE m.local_controller_id = cs.id) AS member_count
        FROM charging_stations cs
        JOIN local_controllers lc ON lc.station_id = cs.id
        WHERE cs.id = ${stationUuid} AND cs.kind = 'local_controller'
      `;
      if (row == null) return;
      const now = Date.now();
      const last = this.lastAlertAt.get(stationUuid);
      if (last != null && now - last < LOCAL_CONTROLLER_OFFLINE_ALERT_COOLDOWN_MS) return;
      this.lastAlertAt.set(stationUuid, now);
      this.deps.logger.warn(
        { stationId: event.aggregateId, memberCount: row.member_count },
        'Local controller went offline with its members',
      );
      const offlineSince = event.occurredAt ?? new Date();
      // Recorded before the send: the recovery alert pairs with this one.
      await this.deps.sql`
        UPDATE local_controllers SET offline_alert_at = ${offlineSince}, updated_at = now()
        WHERE station_id = ${stationUuid}
      `;
      await notifyLocalControllerOperators(
        LOCAL_CONTROLLER_OFFLINE_EVENT,
        stationUuid,
        {
          dnsName: row.dns_name,
          memberCount: row.member_count,
          offlineSince: offlineSince.toISOString(),
        },
        this.deps.logger,
        this.deps.templatesDirs,
      );
    } catch (err: unknown) {
      this.deps.logger.warn(
        { err, stationId: event.aggregateId },
        'Local controller offline alert not sent',
      );
    }
  }

  /**
   * The recovery alert: a controller's own connection is back after an
   * offline alert went out for it. The stored alert time is claimed in one
   * statement, so each recovery alerts once (P7) whichever instance handles
   * it; a connection with no offline alert (a CSMS restart, an outage inside
   * the offline cooldown) sends nothing. At most one per controller and
   * process per cooldown, like the offline alert. Fail-open.
   */
  async controllerConnected(event: DomainEvent, stationUuid: string): Promise<void> {
    try {
      if (!(await isLocalControllerEnabled())) return;
      const [row] = await this.deps.sql<
        { dns_name: string; member_count: number; offline_since: Date }[]
      >`
        WITH claimed AS (
          UPDATE local_controllers lc SET offline_alert_at = NULL, updated_at = now()
          FROM local_controllers old
          WHERE lc.station_id = ${stationUuid} AND old.station_id = lc.station_id
            AND lc.offline_alert_at IS NOT NULL
          RETURNING lc.station_id, lc.dns_name, old.offline_alert_at AS offline_since
        )
        SELECT c.dns_name, c.offline_since,
          (SELECT count(*)::int FROM charging_stations m
            WHERE m.local_controller_id = c.station_id) AS member_count
        FROM claimed c
      `;
      if (row == null) return;
      const now = Date.now();
      const last = this.lastOnlineAlertAt.get(stationUuid);
      if (last != null && now - last < LOCAL_CONTROLLER_OFFLINE_ALERT_COOLDOWN_MS) return;
      this.lastOnlineAlertAt.set(stationUuid, now);
      this.deps.logger.info(
        { stationId: event.aggregateId, memberCount: row.member_count },
        'Local controller back online',
      );
      await notifyLocalControllerOperators(
        LOCAL_CONTROLLER_ONLINE_EVENT,
        stationUuid,
        {
          dnsName: row.dns_name,
          memberCount: row.member_count,
          offlineSince: new Date(row.offline_since).toISOString(),
          onlineSince: (event.occurredAt ?? new Date()).toISOString(),
        },
        this.deps.logger,
        this.deps.templatesDirs,
      );
    } catch (err: unknown) {
      this.deps.logger.warn(
        { err, stationId: event.aggregateId },
        'Local controller online alert not sent',
      );
    }
  }
}

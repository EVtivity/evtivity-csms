// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from '@evtivity/lib';
import type { ConnectionManager } from './connection-manager.js';

/** How often a Local Controller connection and each member connection it carries is pinged. */
export const LINK_WATCH_INTERVAL_MS = 20_000;
/** Pings in a row with no frame after them before the socket is dropped. */
export const LINK_WATCH_MISSED_PINGS = 2;

/**
 * Pings the connections flagged `linkWatch` (a Local Controller and its members) every
 * interval, whatever their traffic, and drops a socket that sent no frame after
 * `LINK_WATCH_MISSED_PINGS` pings in a row. A silently dropped controller link then goes
 * offline within (missed pings + 1) intervals, 60 s by default. The socket is terminated, not
 * closed: a close handshake on a dead link waits for the ws close timeout first.
 */
export class LinkWatch {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly connectionManager: ConnectionManager,
    private readonly logger: Logger,
    private readonly intervalMs: number = LINK_WATCH_INTERVAL_MS,
  ) {}

  start(): void {
    if (this.timer != null) return;
    this.timer = setInterval(() => {
      this.tick();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer != null) clearInterval(this.timer);
    this.timer = null;
  }

  tick(): void {
    for (const stationId of this.connectionManager.allStationIds()) {
      const conn = this.connectionManager.get(stationId);
      if (conn?.session.linkWatch !== true) continue;
      const session = conn.session;
      const lastPingAt = session.lastPingAt?.getTime();
      // Any frame since the last ping (pong, message or ping) proves the link.
      const answered = lastPingAt == null || session.lastInboundAt.getTime() >= lastPingAt;
      session.missedLinkPings = answered ? 0 : (session.missedLinkPings ?? 0) + 1;
      if (session.missedLinkPings >= LINK_WATCH_MISSED_PINGS) {
        this.logger.warn(
          { stationId, missedPings: session.missedLinkPings, intervalMs: this.intervalMs },
          'No frame after link watch pings, dropping connection',
        );
        conn.ws.terminate();
        continue;
      }
      session.lastPingAt = new Date();
      try {
        conn.ws.ping();
      } catch (err) {
        this.logger.debug({ err, stationId }, 'Link watch ping failed; counted as missed');
      }
    }
  }
}

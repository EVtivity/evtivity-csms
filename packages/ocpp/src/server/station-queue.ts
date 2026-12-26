// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Whether a transaction message happened when it arrived, or may come from the
// queue a station fills while it is offline, and how old it can be.
// The only writer of charging_stations.queue_empty_at.

import type postgres from 'postgres';
import type { Logger } from '@evtivity/lib';
import {
  DEFAULT_RETRY_WINDOW_MS,
  UNKNOWN_QUEUE_WINDOW_MS,
  watchQueue,
} from '@evtivity/lib/session-judge';
import type { Arrival, QueueWatch } from '@evtivity/lib/session-judge';
import { client } from '@evtivity/database';
import type { HandlerContext } from './middleware/pipeline.js';

/** The message ids a Local Controller gives the messages it held for a member. */
const HELD_MESSAGE_ID = /^lc-[0-9a-f]{32}$/;
/**
 * The longest retry time that counts, whatever the station reports: an outage of the server
 * with stations connected for longer is not expected. A start is believed this much further
 * back, so a wrong clock costs a driver no more than this and the time without a connection.
 */
const MAX_RETRY_WINDOW_MS = 6 * 60 * 60_000;
/** An empty queue is stored at most this often. */
const WRITE_INTERVAL_MS = 10 * 60_000;

/** The queue of the station a connection belongs to. */
export interface StationQueue {
  watch: QueueWatch;
  /** The last moment nothing was waiting; null when never known. */
  emptyAt: Date | null;
  addedAt: Date;
  /** A Local Controller relays the station and may hold older messages. */
  relayed: boolean;
  /** How long the station repeats a refused message. */
  retryWindowMs: number;
  writtenAt: number;
}

const date = (v: unknown): Date | null => (v == null ? null : new Date(v as string | Date));

/**
 * The attempts and the seconds between them a station reported (1.6
 * TransactionMessageAttempts and TransactionMessageRetryInterval, 2.x
 * OCPPCommCtrlr.MessageAttempts and MessageAttemptInterval): each wait is one
 * interval longer than the one before.
 */
export function retryWindowMs(attempts: number, intervalSeconds: number): number {
  const waits = (Math.max(0, attempts - 1) * Math.max(0, attempts)) / 2;
  const ms = waits * intervalSeconds * 1000;
  return Number.isFinite(ms)
    ? Math.min(Math.max(ms, DEFAULT_RETRY_WINDOW_MS), MAX_RETRY_WINDOW_MS)
    : DEFAULT_RETRY_WINDOW_MS;
}

/**
 * What is known about the queue of a station at a new connection. Null when the
 * read fails (every time of the station is then believed as before, warn).
 */
export async function openStationQueue(
  sql: postgres.Sql,
  stationDbId: string,
  logger: Logger,
): Promise<StationQueue | null> {
  try {
    const [row] = await sql`
      SELECT cs.queue_empty_at, cs.created_at, cs.local_controller_id IS NOT NULL AS relayed,
        (SELECT max(sc.value::numeric) FROM station_configurations sc
          WHERE sc.station_id = cs.id AND sc.attribute_type = 'Actual' AND sc.value ~ '^[0-9]{1,9}$'
            AND (sc.variable = 'TransactionMessageAttempts'
              OR (sc.variable = 'MessageAttempts' AND sc.variable_instance = 'TransactionEvent'))
        ) AS attempts,
        (SELECT max(sc.value::numeric) FROM station_configurations sc
          WHERE sc.station_id = cs.id AND sc.attribute_type = 'Actual' AND sc.value ~ '^[0-9]{1,9}$'
            AND (sc.variable = 'TransactionMessageRetryInterval'
              OR (sc.variable = 'MessageAttemptInterval' AND sc.variable_instance = 'TransactionEvent'))
        ) AS interval_seconds
      FROM charging_stations cs
      WHERE cs.id = ${stationDbId}
    `;
    if (row == null) return null;
    return {
      watch: { empty: false, lagMs: null, since: new Date() },
      emptyAt: date(row.queue_empty_at),
      addedAt: date(row.created_at) ?? new Date(),
      relayed: row.relayed === true,
      retryWindowMs: retryWindowMs(Number(row.attempts ?? 0), Number(row.interval_seconds ?? 0)),
      writtenAt: 0,
    };
  } catch (err) {
    logger.warn({ err, stationDbId }, 'Station message queue not read at connection');
    return null;
  }
}

/** The newest time of the readings of a message, the time it was made. */
export function newestTimestamp(meterValue: readonly { timestamp: string }[]): string | undefined {
  return meterValue.reduce<string | undefined>(
    (newest, { timestamp }) =>
      newest == null || Date.parse(timestamp) >= Date.parse(newest) ? timestamp : newest,
    undefined,
  );
}

/** An `Arrival` as an event payload carries it. */
export interface ArrivalPayload {
  receivedAt: string;
  queued: boolean;
  floorAt: string;
  /** The message that showed the empty queue of its connection. */
  first?: true;
  /** It says that it waited: the 2.x offline mark, or held by a Local Controller. */
  waited?: true;
}

/**
 * The `arrival` of a message about a transaction for its event payload, once per
 * message: it moves the queue watch. `stationAt` is the time the station gave it,
 * `offline` the 2.x mark of a queued event, `ordered` a start, stop or event.
 */
export function transactionArrival(
  ctx: HandlerContext,
  message: {
    stationAt: string | undefined;
    offline?: boolean | undefined;
    ordered?: boolean | undefined;
  },
): { arrival?: ArrivalPayload } {
  const receivedAt = new Date();
  const queue = ctx.session.queue;
  // Not known (no database at connect): the station is believed (arrivalOfEvent).
  if (queue == null) return {};
  const marked = message.offline === true || HELD_MESSAGE_ID.test(ctx.messageId);
  const stationAt = new Date(message.stationAt ?? Number.NaN);
  const known = queue.watch.empty;
  let queued = marked || !known;
  if (!marked && !Number.isNaN(stationAt.getTime())) {
    const judged = watchQueue(
      queue.watch,
      { stationAt, receivedAt, ordered: message.ordered === true },
      queue.retryWindowMs,
    );
    queue.watch = judged.watch;
    queued = judged.queued;
  }
  const result = arrival(queue, receivedAt, queued, marked);
  if (!queued && queue.watch.empty) {
    queue.emptyAt = receivedAt;
    if (receivedAt.getTime() - queue.writtenAt >= WRITE_INTERVAL_MS) {
      queue.writtenAt = receivedAt.getTime();
      storeEmptyAt(ctx, receivedAt);
    }
  }
  return {
    arrival: {
      ...result,
      ...(!queued && !known ? { first: true } : {}),
      ...(marked ? { waited: true } : {}),
    },
  };
}

/** The arrival of a message that never waits in the queue for long (a status report). */
export function plainArrival(ctx: HandlerContext): { arrival?: ArrivalPayload } {
  const queue = ctx.session.queue;
  if (queue == null) return {};
  return { arrival: arrival(queue, new Date(), !queue.watch.empty, false) };
}

function arrival(
  queue: StationQueue,
  receivedAt: Date,
  queued: boolean,
  marked: boolean,
): ArrivalPayload {
  // What a Local Controller held can be older than a message that came by itself.
  const emptyAt = marked && queue.relayed ? null : queue.emptyAt;
  const floorMs = !queued
    ? receivedAt.getTime() - queue.retryWindowMs
    : emptyAt != null
      ? emptyAt.getTime() - queue.retryWindowMs
      : queue.addedAt.getTime() - UNKNOWN_QUEUE_WINDOW_MS;
  return {
    receivedAt: receivedAt.toISOString(),
    queued,
    floorAt: new Date(floorMs).toISOString(),
  };
}

/** The arrival an event carries, or one that believes the station (an event of the CSMS). */
export function arrivalOfEvent(value: unknown, occurredAt: Date | undefined): Arrival {
  const carried = value as ArrivalPayload | null | undefined;
  if (carried == null) {
    return { receivedAt: occurredAt ?? new Date(), queued: true, floorAt: new Date(0) };
  }
  return {
    receivedAt: new Date(carried.receivedAt),
    queued: carried.queued,
    floorAt: new Date(carried.floorAt),
    ...(carried.first === true ? { first: true } : {}),
    ...(carried.waited === true ? { waited: true } : {}),
  };
}

/** A judged time as text: the station's own text while it is the same moment. */
export function judgedText(at: Date | undefined, stationText: string): string {
  return at == null || at.getTime() === Date.parse(stationText) ? stationText : at.toISOString();
}

function storeEmptyAt(ctx: HandlerContext, at: Date): void {
  if (ctx.stationDbId == null) return;
  client`
    UPDATE charging_stations SET queue_empty_at = ${at.toISOString()} WHERE id = ${ctx.stationDbId}
  `.catch((err: unknown) => {
    // fail-open: a start is believed further back.
    ctx.logger.warn({ err, stationId: ctx.stationId }, 'Empty station queue not recorded');
  });
}

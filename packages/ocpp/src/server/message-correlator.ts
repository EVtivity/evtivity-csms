// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomUUID } from 'node:crypto';
import type WebSocket from 'ws';
import { OCPP_COMMAND_TIMEOUT_MS, type Logger } from '@evtivity/lib';
import {
  createCall,
  isCallResult,
  isCallError,
} from '@evtivity/ocpp-protocol/protocol/message-types';
import type { CallResult, CallError } from '@evtivity/ocpp-protocol/protocol/message-types';
import type { SessionState } from './session-state.js';
import { actionSchemaEntry } from './ocpp-registry.js';

const DEFAULT_TIMEOUT_MS = OCPP_COMMAND_TIMEOUT_MS;

/** Charging profile messages: never queued ahead of a queued keyed limit (D7). */
const PROFILE_ACTIONS: ReadonlySet<string> = new Set([
  'SetChargingProfile',
  'ClearChargingProfile',
]);

/**
 * The station did not answer a CALL within the correlator timeout. Callers
 * tell a station non-answer apart from a failure by this type, never by the
 * message text.
 */
export class CommandTimeoutError extends Error {
  constructor(action: string, messageId: string) {
    super(`Timeout waiting for response to ${action} (${messageId})`);
    this.name = 'CommandTimeoutError';
  }
}

/** The station answered a CALL with a CALLERROR. The server logged that message as it arrived. */
export class StationCallError extends Error {
  constructor(
    readonly errorCode: string,
    errorDescription: string,
  ) {
    super(`CALLERROR ${errorCode}: ${errorDescription}`);
    this.name = 'StationCallError';
  }
}

/**
 * A CALL waited behind the station's outstanding CALL for the whole
 * correlator timeout and was never sent. Unlike CommandTimeoutError, the
 * station never saw it, so nothing it asked for can still happen.
 */
export class CommandQueueTimeoutError extends Error {
  constructor(action: string) {
    super(`Timeout waiting to send ${action}: the station did not answer the previous CALL`);
    this.name = 'CommandQueueTimeoutError';
  }
}

/** The session closed while the CALL was still waiting: the station never saw it. */
export class CommandNotSentError extends Error {
  constructor() {
    super('Connection closed');
    this.name = 'CommandNotSentError';
  }
}

/**
 * A CALL went out to the station and its reply was lost: the session closed
 * before the reply came, or the reply failed the response schema. Unlike a
 * queued CALL that never left (CommandNotSentError), the station may
 * have received and acted on it, so callers treat it like a timeout where the
 * outcome matters (firmware updates).
 */
export class CommandReplyLostError extends Error {
  readonly reason: 'connection_closed' | 'invalid_reply';

  constructor(message: string, reason: 'connection_closed' | 'invalid_reply') {
    super(message);
    this.name = 'CommandReplyLostError';
    this.reason = reason;
  }
}

/**
 * A queued CALL was replaced, before it was sent, by a newer CALL with the same
 * replace key (`SendCallOptions.replaceKey`). The station never saw it; the
 * newer CALL goes out in its place.
 */
export class CommandReplacedError extends Error {
  constructor(action: string, replaceKey: string) {
    super(`${action} not sent: replaced by a newer ${action} for ${replaceKey} before it was sent`);
    this.name = 'CommandReplacedError';
  }
}

/** Options of one outgoing CALL. */
export interface SendCallOptions {
  /**
   * Runs when the CALL goes out to the station: right before the frame is
   * written, after any wait behind the station's outstanding CALL. A CALL
   * that is never sent (queue timeout, closed connection) never runs it.
   * `messageId` is the one on the wire, which the reply of the station carries;
   * `action` and `payload` are what the station gets, in its OCPP version.
   * A throw is logged and the CALL is still sent.
   */
  onSend?: (messageId: string, action: string, payload: Record<string, unknown>) => void;
  /**
   * Marks the CALL as replaceable while it waits (load management limits only):
   * a newer CALL with the same key takes its place (or queues at the end when
   * another sender's charging profile message waits behind it) and this one is
   * rejected with CommandReplacedError. A keyed CALL has no queue age
   * limit, waits behind every queued unkeyed CALL, and is rejected with
   * CommandQueueTimeoutError when a sent CALL of the lane times out.
   */
  replaceKey?: string;
}

interface QueuedCall {
  action: string;
  /** Null for an unkeyed CALL. */
  key: string | null;
  payload: Record<string, unknown>;
  options: SendCallOptions | undefined;
  /** The queue age limit of an unkeyed CALL; null for a keyed one. */
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

/**
 * Outgoing CALL lane of one station connection. OCPP-J (1.6 section 4.1.1,
 * 2.x part 4 section 4.1.1) allows one outstanding CALL per direction: the
 * next CALL is sent only after the previous one got its CALLRESULT or
 * CALLERROR or timed out.
 */
interface CallLane {
  busy: boolean;
  closed: boolean;
  queue: QueuedCall[];
}

function validateCallResultPayload(
  protocolVersion: string,
  action: string,
  payload: unknown,
): { ok: true } | { ok: false; errors: unknown[] } {
  const entry = actionSchemaEntry(protocolVersion, action);
  if (entry == null) return { ok: true };
  if (entry.validateResponse(payload)) return { ok: true };
  return { ok: false, errors: entry.validateResponse.errors ?? [] };
}

export class MessageCorrelator {
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly lanes = new WeakMap<SessionState, CallLane>();

  constructor(logger: Logger, timeoutMs: number = DEFAULT_TIMEOUT_MS) {
    this.logger = logger;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Sends a CALL and resolves with the CALLRESULT payload. CALLs to one
   * station go out one at a time in FIFO order: a CALL made while another is
   * outstanding waits for it to settle (result, error, timeout or send
   * failure). The response timeout runs from the actual send. A CALL still
   * waiting after the timeout is rejected with CommandQueueTimeoutError and
   * never sent, so a station that stopped answering cannot receive a stale
   * command long after its caller gave up. Closing the session rejects every
   * waiting CALL with CommandNotSentError. `options.onSend` runs when the
   * CALL is actually sent, so a caller records CALLs in wire order.
   */
  async sendCall(
    ws: WebSocket,
    session: SessionState,
    action: string,
    payload: Record<string, unknown>,
    options?: SendCallOptions,
  ): Promise<Record<string, unknown>> {
    const lane = this.laneFor(session);
    if (lane.closed) {
      throw new CommandNotSentError();
    }
    if (!lane.busy) {
      lane.busy = true;
      return this.sendAndRelease(ws, session, lane, action, payload, options);
    }

    const key = options?.replaceKey ?? null;
    if (key != null) {
      const index = lane.queue.findIndex((q) => q.key === key);
      const queued = lane.queue[index];
      if (queued != null) {
        // The older caller learns it was never sent. The newer value keeps the
        // queue place unless another sender's charging profile message waits
        // behind it: profile messages reach the station in the order made, so
        // a clear made after the older value never lands after the newer one.
        queued.reject(new CommandReplacedError(queued.action, key));
        const profileBehind = lane.queue
          .slice(index + 1)
          .some((q) => q.key == null && PROFILE_ACTIONS.has(q.action));
        this.logger.debug(
          { stationId: session.stationId, action, replaceKey: key, movedToEnd: profileBehind },
          'Replaced a queued CALL with a newer one for the same target',
        );
        if (!profileBehind) {
          return new Promise<Record<string, unknown>>((resolve, reject) => {
            queued.action = action;
            queued.payload = payload;
            queued.options = options;
            queued.resolve = resolve;
            queued.reject = reject;
          });
        }
        lane.queue.splice(index, 1);
      }
    }
    this.logger.debug(
      { stationId: session.stationId, action, queued: lane.queue.length + 1 },
      'Queued CALL behind the outstanding CALL to the station',
    );
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const entry: QueuedCall = {
        action,
        key,
        payload,
        options,
        timer: null,
        resolve,
        reject,
      };
      if (key == null) {
        entry.timer = setTimeout(() => {
          const index = lane.queue.indexOf(entry);
          if (index >= 0) lane.queue.splice(index, 1);
          this.logger.warn(
            { stationId: session.stationId, action },
            'CALL not sent: the station did not answer the previous CALL in time',
          );
          entry.reject(new CommandQueueTimeoutError(action));
        }, this.timeoutMs);
        // Other commands go ahead of queued limits, in their own order. Charging
        // profile messages never do: they reach the station in the order made (D7).
        const firstKeyed = PROFILE_ACTIONS.has(action)
          ? -1
          : lane.queue.findIndex((q) => q.key != null);
        if (firstKeyed < 0) lane.queue.push(entry);
        else lane.queue.splice(firstKeyed, 0, entry);
      } else {
        lane.queue.push(entry);
      }
    });
  }

  private startQueued(
    ws: WebSocket,
    session: SessionState,
    lane: CallLane,
    entry: QueuedCall,
  ): void {
    if (entry.timer != null) clearTimeout(entry.timer);
    this.sendAndRelease(ws, session, lane, entry.action, entry.payload, entry.options).then(
      entry.resolve,
      entry.reject,
    );
  }

  private laneFor(session: SessionState): CallLane {
    let lane = this.lanes.get(session);
    if (lane == null) {
      lane = { busy: false, closed: false, queue: [] };
      this.lanes.set(session, lane);
    }
    return lane;
  }

  // Sends now and hands the lane to the next waiting CALL once this one
  // settles, whatever the outcome.
  private sendAndRelease(
    ws: WebSocket,
    session: SessionState,
    lane: CallLane,
    action: string,
    payload: Record<string, unknown>,
    options: SendCallOptions | undefined,
  ): Promise<Record<string, unknown>> {
    const sent = this.sendNow(ws, session, action, payload, options);
    const release = (): void => {
      const next = lane.queue.shift();
      if (next == null) {
        lane.busy = false;
        return;
      }
      this.startQueued(ws, session, lane, next);
    };
    const failed = (err: unknown): void => {
      // A station that stopped answering gets no queued limit (they would be
      // stale): every queued keyed CALL ends as a queue drop. Unkeyed ones keep
      // their own age limit.
      if (err instanceof CommandTimeoutError) this.dropKeyed(session, lane);
      release();
    };
    sent.then(release, failed);
    return sent;
  }

  private dropKeyed(session: SessionState, lane: CallLane): void {
    const keyed = lane.queue.filter((q) => q.key != null);
    if (keyed.length === 0) return;
    lane.queue = lane.queue.filter((q) => q.key == null);
    this.logger.warn(
      { stationId: session.stationId, count: keyed.length },
      'Queued limits not sent: the station did not answer the CALL in flight',
    );
    for (const q of keyed) q.reject(new CommandQueueTimeoutError(q.action));
  }

  private sendNow(
    ws: WebSocket,
    session: SessionState,
    action: string,
    payload: Record<string, unknown>,
    options: SendCallOptions | undefined,
  ): Promise<Record<string, unknown>> {
    const messageId = randomUUID();
    const call = createCall(messageId, action, payload);

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        session.pendingMessages.delete(messageId);
        this.logger.warn(
          { stationId: session.stationId, messageId, action },
          'Timeout waiting for CALLRESULT from station',
        );
        reject(new CommandTimeoutError(action, messageId));
      }, this.timeoutMs);

      session.pendingMessages.set(messageId, {
        messageId,
        action,
        sentAt: new Date(),
        resolve,
        reject,
        timeout,
      });

      if (options?.onSend != null) {
        try {
          options.onSend(messageId, action, payload);
        } catch (err) {
          // fail-open: the record of the CALL must not stop the CALL itself.
          this.logger.warn(
            { stationId: session.stationId, messageId, action, err },
            'CALL send hook failed',
          );
        }
      }

      ws.send(JSON.stringify(call), (err) => {
        if (err != null) {
          clearTimeout(timeout);
          session.pendingMessages.delete(messageId);
          this.logger.error(
            { stationId: session.stationId, messageId, action, err: err.message },
            'Failed to send CALL to station',
          );
          reject(err);
        }
      });

      this.logger.debug(
        { stationId: session.stationId, messageId, action },
        'Sent CALL to station',
      );
    });
  }

  handleResponse(session: SessionState, message: CallResult | CallError): boolean {
    const messageId = message[1];
    const pending = session.pendingMessages.get(messageId);

    if (pending == null) {
      this.logger.warn(
        { stationId: session.stationId, messageId },
        'Received response for unknown or already-timed-out messageId',
      );
      return false;
    }

    clearTimeout(pending.timeout);
    session.pendingMessages.delete(messageId);

    if (isCallResult(message)) {
      const validation = validateCallResultPayload(
        session.ocppProtocol,
        pending.action,
        message[2],
      );
      if (!validation.ok) {
        this.logger.error(
          {
            stationId: session.stationId,
            messageId,
            action: pending.action,
            errors: validation.errors,
          },
          'Station sent a CALLRESULT that does not match the response schema',
        );
        pending.reject(
          new CommandReplyLostError(
            `Invalid CALLRESULT for ${pending.action}: response payload failed schema validation`,
            'invalid_reply',
          ),
        );
        return true;
      }
      pending.resolve(message[2]);
    } else if (isCallError(message)) {
      pending.reject(new StationCallError(message[2], message[3]));
    }

    return true;
  }

  clearPending(session: SessionState): void {
    const lane = this.laneFor(session);
    lane.closed = true;
    const waiting = lane.queue.splice(0);
    if (waiting.length > 0) {
      this.logger.warn(
        {
          stationId: session.stationId,
          count: waiting.length,
          actions: waiting.map((q) => q.action),
        },
        'Dropping queued CALLs because the station session closed',
      );
    }
    for (const queued of waiting) {
      if (queued.timer != null) clearTimeout(queued.timer);
      queued.reject(new CommandNotSentError());
    }

    if (session.pendingMessages.size > 0) {
      const aborted = Array.from(session.pendingMessages.values()).map((p) => ({
        action: p.action,
        messageId: p.messageId,
        pendingMs: Date.now() - p.sentAt.getTime(),
      }));
      this.logger.warn(
        { stationId: session.stationId, count: aborted.length, aborted },
        'Aborting pending CALLs because the station session closed',
      );
    }
    for (const pending of session.pendingMessages.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new CommandReplyLostError('Connection closed', 'connection_closed'));
    }
    session.pendingMessages.clear();
  }
}

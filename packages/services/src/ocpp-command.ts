// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import {
  awaitPubSubReply,
  createLogger,
  OCPP_COMMAND_RESULTS_CHANNEL,
  type OCPP_VERSION_MISMATCH,
  type PubSubClient,
  publishOcppCommand,
} from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { OCPP_COMMAND_RESPONSE_TIMEOUT_MS } from '@evtivity/load-rules/load-limit-records';

const logger = createLogger('ocpp-command');

const RESPONSE_TIMEOUT_MS = OCPP_COMMAND_RESPONSE_TIMEOUT_MS;

export interface CommandResult {
  commandId: string;
  response?: Record<string, unknown>;
  error?: string;
  /**
   * True when the station was not connected and the OCPP server held the
   * command in the offline command queue (sent on reconnect). `error` then
   * holds the queue note, not a failure.
   */
  queued?: boolean;
  /**
   * True when the station did not answer: the OCPP server's own wait for the
   * CALLRESULT ran out, or no result arrived on the results channel within
   * 35 s. `error` then holds the timeout text. Tell a station non-answer
   * apart from a failure by this flag, never by the error text.
   */
  timedOut?: boolean;
  /**
   * `OCPP_VERSION_MISMATCH` when the OCPP server refused the command before
   * sending it because the station's OCPP version cannot express it (a 2.1-only
   * action or value for an OCPP 2.0.1 station). `error` then holds the reason.
   */
  code?: typeof OCPP_VERSION_MISMATCH;
  /**
   * True when the station was not connected and the OCPP server neither sent
   * nor queued the command: it was sent with `noQueue`, or it holds a station
   * credential, which is never queued.
   */
  offline?: boolean;
  /**
   * True when the OCPP server is sure that the station never got the command: no connection
   * anywhere, the connection closed or the wait ran out while it was still behind another command,
   * or the OCPP version cannot express it. Without it an error leaves open whether it arrived, also
   * together with `offline`.
   */
  notSent?: boolean;
  /**
   * True when the command went out and its reply was lost (the connection closed
   * first, or the reply failed the schema): the station may have acted on it.
   * Unlike `timedOut` the wait did not run out.
   */
  replyLost?: boolean;
  /** True when the station answered the command with a CALLERROR: it refused it. */
  callError?: boolean;
}

/**
 * Sends an OCPP command to a station and waits for its response.
 *
 * Without `version` the OCPP server translates an OCPP 2.1 command and payload
 * to the protocol of the connected station (e.g. RequestStopTransaction to
 * RemoteStopTransaction with an integer transactionId for OCPP 1.6). Pass
 * `version` only when `action` and `payload` are already in that version's
 * native format; the command is then sent unchanged. `timeoutMs` shortens the
 * wait (default 35 s) for a caller that must not hold on a slow station; the
 * result is then `timedOut` after that time. `noQueue` never holds the command
 * for a station that is not connected (result `offline`), for a command that
 * means nothing on a later reconnect. `callerSettles` (ReserveNow): a refusal is
 * the caller's to handle, so it cancels no reservation. `waitForHolder`: once a process has sent the
 * command, the "offline" of another one that is not sure of it counts no more. `pubsub` sends through that client instead
 * of the process-wide one (the OCPP server, which sets none).
 */
export async function sendOcppCommandAndWait(
  stationOcppId: string,
  action: string,
  payload: Record<string, unknown>,
  version?: string,
  options: {
    timeoutMs?: number;
    noQueue?: boolean;
    callerSettles?: boolean;
    waitForHolder?: boolean;
    pubsub?: PubSubClient;
  } = {},
): Promise<CommandResult> {
  const timeoutMs = options.timeoutMs ?? RESPONSE_TIMEOUT_MS;
  const commandId = crypto.randomUUID();
  const pubsub = options.pubsub ?? getPubSub();

  const { noQueue, callerSettles, waitForHolder = false } = options;

  try {
    const result = await awaitPubSubReply<CommandResult>(pubsub, {
      replyChannel: OCPP_COMMAND_RESULTS_CHANNEL,
      commandId,
      timeoutMs,
      ...(waitForHolder ? { overruledBySent: (reply) => reply['offline'] === true } : {}),
      send: () =>
        publishOcppCommand(pubsub, {
          commandId,
          stationId: stationOcppId,
          action,
          payload,
          version,
          noQueue,
          callerSettles,
          ...(waitForHolder ? { notifySent: true } : {}),
        }),
    });
    return (
      result ?? {
        commandId,
        error: `No response within ${String(Math.round(timeoutMs / 1000))}s`,
        timedOut: true,
      }
    );
  } catch (err) {
    logger.warn(
      { err, stationId: stationOcppId, action, commandId },
      'OCPP command send failed, returning an error result',
    );
    return { commandId, error: 'Internal error sending command' };
  }
}

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PubSubClient, Subscription } from './pubsub.js';
import { tryParseJson } from './safe-json.js';

export interface AwaitReplyOptions {
  /** Channel the other process publishes its reply on. */
  replyChannel: string;
  /** Id carried by the request and echoed in the reply. */
  commandId: string;
  /** The longest wait from the send, also when a sent marker arrived. */
  timeoutMs: number;
  /** Publishes the request. Runs once the reply subscription is live, so no reply is missed. */
  send: () => Promise<unknown>;
  /**
   * Wait for the reply this long from the sent marker (`{ commandId, sent: true }`,
   * published when the request actually goes out), within `timeoutMs`.
   */
  replyAfterSentMs?: number;
  /** Give up when no sent marker arrived this long after the send (a request still queued). */
  sentWithinMs?: number;
  /**
   * A reply that counts no more once the sent marker came: one of a process that does not know
   * whether another one has sent the request.
   */
  overruledBySent?: (reply: Record<string, unknown>) => boolean;
}

/**
 * A progress marker on a reply channel: the request with this id went out to
 * its receiver now. Never a reply.
 */
export interface SentMarker {
  commandId: string;
  sent: true;
}

/**
 * True for a sent marker: exactly `{ commandId, sent: true }`, which no waiter
 * takes as its reply. A reply with other fields beside `sent: true` is a reply.
 */
export function isSentMarker(value: unknown): value is SentMarker {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length === 2 && record['sent'] === true && typeof record['commandId'] === 'string';
}

/**
 * Request/reply over pub/sub between processes: subscribes to the reply
 * channel, sends the request, and resolves with the first reply whose
 * `commandId` matches, or null when none arrives within `timeoutMs`. A sent
 * marker is never a reply; with `replyAfterSentMs` it starts that wait, so a
 * request that waits in a queue before it goes out is measured from its send.
 * Subscribe and send errors reject. The subscription is always released.
 */
export async function awaitPubSubReply<T extends { commandId: string }>(
  pubsub: PubSubClient,
  options: AwaitReplyOptions,
): Promise<T | null> {
  let subscription: Subscription | null = null;
  let settled = false;
  let wasSent = false;

  const release = (): void => {
    const current = subscription;
    subscription = null;
    if (current != null) {
      void current.unsubscribe().catch(() => {});
    }
  };

  try {
    return await new Promise<T | null>((resolve, reject) => {
      let afterSent: ReturnType<typeof setTimeout> | null = null;
      const giveUp = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearNotSent();
        if (afterSent != null) clearTimeout(afterSent);
        release();
        resolve(null);
      };
      const timeout = setTimeout(giveUp, options.timeoutMs);
      let notSent: ReturnType<typeof setTimeout> | null =
        options.sentWithinMs != null ? setTimeout(giveUp, options.sentWithinMs) : null;
      const clearNotSent = (): void => {
        if (notSent != null) clearTimeout(notSent);
        notSent = null;
      };

      pubsub
        .subscribe(options.replyChannel, (raw: string) => {
          // Every waiter sees every reply of the channel: parse only its own.
          if (!raw.includes(options.commandId)) return;
          const parsed = tryParseJson(raw) as T | null | undefined;
          if (parsed == null || typeof parsed !== 'object') return;
          if (settled || parsed.commandId !== options.commandId) return;
          if (isSentMarker(parsed)) {
            clearNotSent();
            if (options.replyAfterSentMs != null && afterSent == null) {
              afterSent = setTimeout(giveUp, options.replyAfterSentMs);
            }
            wasSent = true;
            return;
          }
          if (wasSent && options.overruledBySent?.({ ...parsed }) === true) return;
          settled = true;
          clearTimeout(timeout);
          clearNotSent();
          if (afterSent != null) clearTimeout(afterSent);
          release();
          resolve(parsed);
        })
        .then(async (sub) => {
          subscription = sub;
          // Timed out while subscribing: drop the subscription, send nothing.
          if (settled) {
            release();
            return;
          }
          await options.send();
        })
        .catch((err: unknown) => {
          settled = true;
          clearTimeout(timeout);
          clearNotSent();
          if (afterSent != null) clearTimeout(afterSent);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  } catch (err) {
    release();
    throw err;
  }
}

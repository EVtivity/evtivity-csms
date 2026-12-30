// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef } from 'react';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { tryParseJson } from '@evtivity/lib/safe-json';
import { API_BASE_URL } from '../lib/config';
import { useAuth } from '../lib/auth';
import { getQueryKeysForEvent, IMMEDIATE_EVENT_TYPES, type CsmsEvent } from './event-query-keys';
import { useAiUsageNotices } from '../components/ai/usage/usage-notices';

const BASE_URL = API_BASE_URL;

/** Minimum seconds between SSE-triggered refetches of the same query key. */
const THROTTLE_MS = 5_000;

/**
 * An event this close to the end of a running delay gets a refetch of its own: the API clears
 * its response cache up to 2 s after an event (`EVENT_BUMP_INTERVAL_MS`), so the refetch of the
 * running delay may still read the state from before it.
 */
const LATE_EVENT_MS = 2_500;

/** A type that refreshes at once does so at most this often: one job can change many records. */
const IMMEDIATE_GAP_MS = 1_000;

/**
 * Per-key throttle for SSE-triggered query invalidation.
 *
 * Each unique query key gets its own independent timer. The first event
 * for a key starts a {@link THROTTLE_MS} window. All subsequent events
 * for that same key within the window are absorbed. When the timer fires,
 * one invalidation is sent for that key. An event in the last
 * {@link LATE_EVENT_MS} of the window starts one more window after it.
 *
 * This prevents request floods when many stations emit events in quick
 * succession while still giving each query its own refresh cadence.
 */
export class InvalidationBatcher {
  private timers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; endsAt: number; late: boolean }
  >();
  private gaps = new Map<string, { timer: ReturnType<typeof setTimeout>; again: boolean }>();
  private queryClient: QueryClient;

  constructor(queryClient: QueryClient) {
    this.queryClient = queryClient;
  }

  add(keys: string[][]): void {
    for (const key of keys) {
      const running = this.timers.get(JSON.stringify(key));
      if (running == null) this.start(key);
      else if (running.endsAt - Date.now() < LATE_EVENT_MS) running.late = true;
    }
  }

  /** Refreshes at once. More events of the same key within {@link IMMEDIATE_GAP_MS} share one. */
  addNow(keys: string[][]): void {
    for (const key of keys) {
      const running = this.gaps.get(JSON.stringify(key));
      if (running == null) this.refreshNow(key);
      else running.again = true;
    }
  }

  private refreshNow(key: string[]): void {
    const serialized = JSON.stringify(key);
    void this.queryClient.invalidateQueries({ queryKey: key });
    const timer = setTimeout(() => {
      const again = this.gaps.get(serialized)?.again === true;
      this.gaps.delete(serialized);
      if (again) this.refreshNow(key);
    }, IMMEDIATE_GAP_MS);
    this.gaps.set(serialized, { timer, again: false });
  }

  private start(key: string[]): void {
    const serialized = JSON.stringify(key);
    const timer = setTimeout(() => {
      const late = this.timers.get(serialized)?.late === true;
      this.timers.delete(serialized);
      void this.queryClient.invalidateQueries({ queryKey: key });
      if (late) this.start(key);
    }, THROTTLE_MS);
    this.timers.set(serialized, { timer, endsAt: Date.now() + THROTTLE_MS, late: false });
  }

  destroy(): void {
    for (const { timer } of [...this.timers.values(), ...this.gaps.values()]) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.gaps.clear();
  }
}

/** Initial reconnection delay in milliseconds. */
const INITIAL_BACKOFF_MS = 1_000;

/** Maximum reconnection delay in milliseconds. */
const MAX_BACKOFF_MS = 30_000;

/** If no message is received within this window, reconnect. */
const HEARTBEAT_TIMEOUT_MS = 60_000;

export function useEventStream(): void {
  const queryClient = useQueryClient();
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const backoffDelayRef = useRef(INITIAL_BACKOFF_MS);
  const lastMessageAtRef = useRef(Date.now());
  const batcherRef = useRef<InvalidationBatcher | null>(null);

  useEffect(() => {
    const { isAuthenticated } = useAuth.getState();
    if (!isAuthenticated) return;

    const batcher = new InvalidationBatcher(queryClient);
    batcherRef.current = batcher;

    function clearReconnectTimer(): void {
      if (reconnectTimerRef.current != null) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    }

    function clearHeartbeatInterval(): void {
      if (heartbeatIntervalRef.current != null) {
        clearInterval(heartbeatIntervalRef.current);
        heartbeatIntervalRef.current = null;
      }
    }

    function connect(): void {
      clearReconnectTimer();

      const url = `${BASE_URL}/v1/events/stream`;
      const es = new EventSource(url, { withCredentials: true });
      eventSourceRef.current = es;

      es.onopen = () => {
        backoffDelayRef.current = INITIAL_BACKOFF_MS;
        lastMessageAtRef.current = Date.now();
      };

      es.onmessage = (messageEvent: MessageEvent<string>) => {
        lastMessageAtRef.current = Date.now();

        const parsed = tryParseJson(messageEvent.data);
        if (parsed == null || typeof parsed !== 'object') {
          console.warn('Ignored a CSMS event that is not a JSON object', messageEvent.data);
          return;
        }
        const event = parsed as CsmsEvent;
        // Budget threshold banners need the event itself, not only a refetch.
        if (event.eventType === 'ai.usage.threshold') useAiUsageNotices.getState().record(parsed);

        const keys = getQueryKeysForEvent(event);
        if (keys.length === 0) return;
        // Chat-like events refresh now; high-frequency station events batch.
        if (IMMEDIATE_EVENT_TYPES.has(event.eventType)) {
          batcher.addNow(keys);
        } else {
          batcher.add(keys);
        }
      };

      es.onerror = () => {
        es.close();
        eventSourceRef.current = null;
        scheduleReconnect();
      };
    }

    function scheduleReconnect(): void {
      clearReconnectTimer();
      const delay = backoffDelayRef.current;
      backoffDelayRef.current = Math.min(delay * 2, MAX_BACKOFF_MS);
      reconnectTimerRef.current = setTimeout(connect, delay);
    }

    connect();

    heartbeatIntervalRef.current = setInterval(() => {
      const elapsed = Date.now() - lastMessageAtRef.current;
      if (elapsed >= HEARTBEAT_TIMEOUT_MS && eventSourceRef.current != null) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
        scheduleReconnect();
      }
    }, HEARTBEAT_TIMEOUT_MS / 2);

    return () => {
      clearReconnectTimer();
      clearHeartbeatInterval();
      if (eventSourceRef.current != null) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      batcher.destroy();
      batcherRef.current = null;
    };
  }, [queryClient]);
}

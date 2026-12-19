// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AsyncLocalStorage } from 'node:async_hooks';
import { createLogger } from './logger.js';
import type { PubSubClient } from './pubsub.js';
import { getPubSub } from './pubsub-instance.js';

/** The operator UI refresh channel (`GET /v1/events/stream`). */
export const CSMS_EVENTS_CHANNEL = 'csms_events';

/** A key publishes at once, then at most once more at the end of this window. */
export const ANNOUNCE_WINDOW_MS = 5_000;

const logger = createLogger('csms-event-announcer');

interface Slot {
  /** The payload to publish when the window ends, null when nothing came in it. */
  trailing: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const slots = new Map<string, Slot>();

let publisher: PubSubClient | null = null;

/**
 * The client the announcer publishes with in a process that does not set the
 * shared one (`setPubSub`): the OCPP server sets only this, so services it
 * calls keep their own pub/sub wiring unchanged. Else `getPubSub()`.
 */
export function setCsmsEventPublisher(client: PubSubClient | null): void {
  publisher = client;
}

function send(key: string, payload: string): void {
  try {
    (publisher ?? getPubSub()).publish(CSMS_EVENTS_CHANNEL, payload).catch((err: unknown) => {
      logger.warn({ err, key }, 'CSMS event publish failed; the list refreshes on its next event');
    });
  } catch (err) {
    logger.warn({ err, key }, 'CSMS event publish failed; the list refreshes on its next event');
  }
}

function openWindow(key: string): void {
  const slot: Slot = { trailing: null, timer: null };
  slots.set(key, slot);
  slot.timer = setTimeout(() => {
    slots.delete(key);
    if (slot.trailing != null) {
      send(key, slot.trailing);
      openWindow(key);
    }
  }, ANNOUNCE_WINDOW_MS);
  // A pending trailing notice never holds the process open at shutdown.
  slot.timer.unref();
}

/**
 * The notices of one database transaction, sent when it commits. `pending` is
 * null once the transaction has ended: a notice of a callback still running
 * after the end publishes at once.
 */
interface CommitScope {
  pending: Array<() => void> | null;
}

const commitScope = new AsyncLocalStorage<CommitScope>();

/**
 * Runs a database transaction so the refresh notices announced inside it are
 * published only after it commits, and dropped when it rolls back. The
 * database client's `begin` runs through it (`@evtivity/database` config), so
 * every transaction, drizzle's included, holds its notices until the commit.
 * A transaction begun inside another one joins the outer scope.
 */
export async function runAfterCommit<T>(transaction: () => Promise<T>): Promise<T> {
  if (commitScope.getStore()?.pending != null) return transaction();
  const scope: CommitScope = { pending: [] };
  let result: T;
  try {
    result = await commitScope.run(scope, transaction);
  } catch (err) {
    // Rolled back: none of its writes happened, so nothing is announced.
    scope.pending = null;
    throw err;
  }
  const due = scope.pending ?? [];
  scope.pending = null;
  for (const notice of due) notice();
  return result;
}

function announceNow(key: string, payload: string): void {
  const slot = slots.get(key);
  if (slot != null) {
    slot.trailing = payload;
    return;
  }
  send(key, payload);
  openWindow(key);
}

/**
 * Publishes a `csms_events` refresh notice for the operator dashboard, at most
 * once per key per window: the first call publishes at once, later calls in
 * the window publish one trailing notice (the last payload) when it ends.
 * Called inside a database transaction, the notice waits for its commit and is
 * dropped on a rollback (`runAfterCommit`). Fail-open: it never throws and
 * never waits on Redis, so a write never fails or slows for it.
 */
export function announceCsmsEvent(key: string, event: Record<string, unknown>): void {
  const payload = JSON.stringify(event);
  const scope = commitScope.getStore();
  if (scope?.pending != null) {
    scope.pending.push(() => {
      announceNow(key, payload);
    });
    return;
  }
  announceNow(key, payload);
}

/** Drops every open window (tests). */
export function resetCsmsEventAnnouncer(): void {
  for (const slot of slots.values()) {
    if (slot.timer != null) clearTimeout(slot.timer);
  }
  slots.clear();
}

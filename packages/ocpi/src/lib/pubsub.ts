// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PubSubClient } from '@evtivity/lib';
import { announceCsmsEvent, setCsmsEventPublisher } from '@evtivity/lib/csms-event-announcer';

let instance: PubSubClient | null = null;

export function setPubSub(client: PubSubClient): void {
  instance = client;
  // The list refresh notices of this process (announceCsmsEvent) use it too.
  setCsmsEventPublisher(client);
}

export function getPubSub(): PubSubClient {
  if (instance == null) {
    // No-op stub when PubSub is not initialized (e.g., tests without Redis).
    return {
      publish: async () => {},
      subscribe: () => {},
      ping: () => Promise.resolve(false),
    } as unknown as PubSubClient;
  }
  return instance;
}

// Tell the CSMS so the Roaming Sessions / CDRs pages reload themselves. The
// reload is page-wide, so the payload carries no ids. Best-effort.
export function notifyRoamingSessionChanged(): void {
  void getPubSub()
    .publish('csms_events', JSON.stringify({ eventType: 'roaming.session.changed' }))
    .catch(() => {
      /* best-effort */
    });
}

/**
 * Refreshes the partner sync log (`roaming.syncLog`, roaming:read, all-site
 * users only), after a sync log row was written. Push and pull write one per
 * exchange, so the announcer coalesces them.
 */
export function announceSyncLogChange(): void {
  announceCsmsEvent('roaming.syncLog', { eventType: 'roaming.syncLog' });
}

export function notifyRoamingCdrChanged(): void {
  void getPubSub()
    .publish('csms_events', JSON.stringify({ eventType: 'roaming.cdr.changed' }))
    .catch(() => {
      /* best-effort */
    });
}

/** A partner registered, changed its credentials or left: the open partner pages reload. */
export function notifyRoamingPartnerChanged(): void {
  void getPubSub()
    .publish('csms_events', JSON.stringify({ eventType: 'roaming.partner.changed' }))
    .catch(() => {
      /* best-effort */
    });
}

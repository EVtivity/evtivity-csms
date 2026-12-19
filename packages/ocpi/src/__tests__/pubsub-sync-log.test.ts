// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PubSubClient } from '@evtivity/lib';
import { resetCsmsEventAnnouncer } from '@evtivity/lib/csms-event-announcer';
import { announceSyncLogChange, setPubSub } from '../lib/pubsub.js';

afterEach(() => resetCsmsEventAnnouncer());

describe('announceSyncLogChange', () => {
  it('publishes the partner sync log refresh with the OCPI process client, type only', () => {
    const publish = vi.fn(() => Promise.resolve());
    setPubSub({ publish } as unknown as PubSubClient);
    announceSyncLogChange();
    expect(publish).toHaveBeenCalledWith('csms_events', '{"eventType":"roaming.syncLog"}');
  });
});

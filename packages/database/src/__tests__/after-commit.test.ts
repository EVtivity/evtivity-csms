// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PubSubClient } from '@evtivity/lib';
import {
  announceCsmsEvent,
  resetCsmsEventAnnouncer,
  setCsmsEventPublisher,
} from '@evtivity/lib/csms-event-announcer';
import { holdNoticesUntilCommit } from '../lib/after-commit.js';

const publish = vi.fn(() => Promise.resolve());
setCsmsEventPublisher({ publish } as unknown as PubSubClient);

afterEach(() => {
  resetCsmsEventAnnouncer();
  publish.mockClear();
});

/** A client whose begin runs the callback, then commits when told to. */
function fakeClient(): {
  client: { begin: (cb: () => Promise<unknown>) => Promise<unknown> };
  commit: () => void;
  rollback: () => void;
} {
  let commit: () => void = () => undefined;
  let rollback: () => void = () => undefined;
  const client = {
    begin: async (cb: () => Promise<unknown>) => {
      const result = await cb();
      await new Promise<void>((resolve, reject) => {
        commit = resolve;
        rollback = () => reject(new Error('rolled back'));
      });
      return result;
    },
  };
  return { client, commit: () => commit(), rollback: () => rollback() };
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('holdNoticesUntilCommit', () => {
  it('publishes a notice of a long transaction only after its commit', async () => {
    const fake = fakeClient();
    holdNoticesUntilCommit(fake.client);
    const running = fake.client.begin(async () => {
      announceCsmsEvent('audit.changed', { eventType: 'audit.changed' });
      return 'ok';
    });
    await flush();
    expect(publish).not.toHaveBeenCalled();
    fake.commit();
    await expect(running).resolves.toBe('ok');
    expect(publish).toHaveBeenCalledWith('csms_events', '{"eventType":"audit.changed"}');
  });

  it('publishes nothing for a rolled back transaction', async () => {
    const fake = fakeClient();
    holdNoticesUntilCommit(fake.client);
    const running = fake.client.begin(async () => {
      announceCsmsEvent('audit.changed', { eventType: 'audit.changed' });
    });
    await flush();
    fake.rollback();
    await expect(running).rejects.toThrow('rolled back');
    expect(publish).not.toHaveBeenCalled();
  });
});

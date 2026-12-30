// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSubClient } from '@evtivity/lib';
import {
  ANNOUNCE_WINDOW_MS,
  resetCsmsEventAnnouncer,
  setCsmsEventPublisher,
} from '@evtivity/lib/csms-event-announcer';
import { announceSiteChanged, announceSitesCreated } from '../lib/site-events.js';
import { isEventPermitted, isEventVisible } from '../routes/events.js';

const publish = vi.fn((_channel: string, _payload: string) => Promise.resolve());
const sent = (): unknown[] => publish.mock.calls.map(([, payload]) => JSON.parse(payload));

beforeEach(() => {
  vi.useFakeTimers();
  publish.mockClear();
  setCsmsEventPublisher({ publish } as unknown as PubSubClient);
});
afterEach(() => {
  resetCsmsEventAnnouncer();
  setCsmsEventPublisher(null);
  vi.useRealTimers();
});

describe('site.changed', () => {
  it('names the site and nothing else of it', () => {
    announceSiteChanged('sit_a');
    expect(publish.mock.calls[0]?.[0]).toBe('csms_events');
    expect(sent()).toEqual([
      { eventType: 'site.changed', siteId: 'sit_a', stationId: null, sessionId: null },
    ]);
  });

  it('reaches only people who may read sites and reach this one', () => {
    announceSiteChanged('sit_a');
    const [event] = sent();
    expect(isEventVisible(null, event)).toBe(true);
    expect(isEventVisible(['sit_a'], event)).toBe(true);
    expect(isEventVisible(['sit_b'], event)).toBe(false);
    expect(isEventPermitted(['sites:read'], event)).toBe(true);
    expect(isEventPermitted(['stations:read'], event)).toBe(false);
  });

  it('is sent once more at the end of the window for a burst at one site', () => {
    for (let i = 0; i < 20; i += 1) announceSiteChanged('sit_a');
    expect(publish).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS * 3);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('is one notice for all new sites, for users with access to every site only', () => {
    announceSitesCreated();
    const [event] = sent();
    expect(event).toMatchObject({ eventType: 'site.changed', siteId: null });
    expect(isEventVisible(null, event)).toBe(true);
    expect(isEventVisible(['sit_a'], event)).toBe(false);
  });

  it('is announced by every API file that writes a site', () => {
    const src = fileURLToPath(new URL('../', import.meta.url));
    const writers = ['routes', 'services', 'lib'].flatMap((dir) =>
      readdirSync(join(src, dir), { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts') && !name.includes('__'))
        .map((name) => ({ name, source: readFileSync(join(src, dir, name), 'utf8') }))
        .filter(({ source }) =>
          /\.(insert|update|delete)\(sites\)|await setSiteType\(/.test(source),
        ),
    );
    expect(writers.length).toBeGreaterThanOrEqual(6);
    expect(
      writers.filter(({ source }) => !source.includes('announceSiteChanged(')).map((w) => w.name),
    ).toEqual([]);
  });
});

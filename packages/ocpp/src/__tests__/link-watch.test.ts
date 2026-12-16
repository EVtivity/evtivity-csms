// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import pino from 'pino';
import { ConnectionManager } from '../server/connection-manager.js';
import {
  LINK_WATCH_INTERVAL_MS,
  LINK_WATCH_MISSED_PINGS,
  LinkWatch,
} from '../server/link-watch.js';
import { createSessionState } from '../server/session-state.js';
import type { SessionState } from '../server/session-state.js';

const logger = pino({ level: 'silent' });

function mockWs() {
  return {
    close: vi.fn(),
    terminate: vi.fn(),
    send: vi.fn(),
    on: vi.fn(),
    ping: vi.fn(),
  } as unknown as import('ws').default & {
    terminate: ReturnType<typeof vi.fn>;
    ping: ReturnType<typeof vi.fn>;
  };
}

function watchedSession(id: string): SessionState {
  const session = createSessionState(id);
  session.linkWatch = true;
  return session;
}

describe('LinkWatch', () => {
  let cm: ConnectionManager;
  let watch: LinkWatch;

  beforeEach(() => {
    vi.useFakeTimers();
    cm = new ConnectionManager(logger);
    watch = new LinkWatch(cm, logger);
  });

  afterEach(() => {
    watch.stop();
    vi.useRealTimers();
  });

  it('pings 20 s apart and drops after 2 missed pings', () => {
    expect(LINK_WATCH_INTERVAL_MS).toBe(20_000);
    expect(LINK_WATCH_MISSED_PINGS).toBe(2);
  });

  it('pings a watched connection every interval even while it sends frames', () => {
    const ws = mockWs();
    const session = watchedSession('LC-1');
    cm.add('LC-1', ws, session);
    watch.start();

    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS);
    expect(ws.ping).toHaveBeenCalledTimes(1);
    session.lastInboundAt = new Date();
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS);
    expect(ws.ping).toHaveBeenCalledTimes(2);
    expect(ws.terminate).not.toHaveBeenCalled();
  });

  it('never pings a connection without the link watch flag', () => {
    const ws = mockWs();
    cm.add('CS-1', ws, createSessionState('CS-1'));
    watch.start();
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS * 5);
    expect(ws.ping).not.toHaveBeenCalled();
    expect(ws.terminate).not.toHaveBeenCalled();
  });

  it('terminates a silent link within three intervals of its last frame', () => {
    const ws = mockWs();
    cm.add('LC-1', ws, watchedSession('LC-1'));
    watch.start();

    // Ping 1, then ping 2 with one missed, then the drop at the third tick.
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS * 2);
    expect(ws.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS);
    expect(ws.terminate).toHaveBeenCalledTimes(1);
    expect(ws.ping).toHaveBeenCalledTimes(2);
  });

  it('a pong resets the missed count', () => {
    const ws = mockWs();
    const session = watchedSession('M-1');
    cm.add('M-1', ws, session);
    watch.start();

    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS * 2);
    expect(session.missedLinkPings).toBe(1);
    session.lastInboundAt = new Date();
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS);
    expect(session.missedLinkPings).toBe(0);
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS);
    expect(ws.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS);
    expect(ws.terminate).toHaveBeenCalledTimes(1);
  });

  it('counts a ping that throws as missed', () => {
    const ws = mockWs();
    ws.ping.mockImplementation(() => {
      throw new Error('not open');
    });
    cm.add('LC-1', ws, watchedSession('LC-1'));
    watch.start();
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS * 3);
    expect(ws.terminate).toHaveBeenCalledTimes(1);
  });

  it('stops pinging after stop()', () => {
    const ws = mockWs();
    cm.add('LC-1', ws, watchedSession('LC-1'));
    watch.start();
    watch.stop();
    vi.advanceTimersByTime(LINK_WATCH_INTERVAL_MS * 5);
    expect(ws.ping).not.toHaveBeenCalled();
  });
});

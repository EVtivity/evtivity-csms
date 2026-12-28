// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, afterEach, vi } from 'vitest';
import WebSocket from 'ws';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EVENT_DRAIN_TIMEOUT_MS, OcppServer } from '../server/ocpp-server.js';
import type { HandlerContext } from '../server/middleware/pipeline.js';
import { DATA_PLAN_DEFAULTS } from '@evtivity/lib';

// The data plan reads go to the shipped values: without a database (CI) a real
// read waits on the connection.
vi.mock('@evtivity/database', async (importOriginal) => {
  const lib = await import('@evtivity/lib');
  return {
    ...(await importOriginal<typeof import('@evtivity/database')>()),
    getDataPlanValues: (plan: keyof typeof lib.DATA_PLAN_DEFAULTS) =>
      Promise.resolve(lib.DATA_PLAN_DEFAULTS[plan]),
    readStationDataPlans: () => Promise.resolve(new Map()),
  };
});

let testPort = 19080;
let server: OcppServer | null = null;

function getNextPort(): number {
  return testPort++;
}

afterEach(async () => {
  if (server != null) {
    await server.stop();
    server = null;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
});

async function startServer(port: number): Promise<OcppServer> {
  const srv = new OcppServer();
  server = srv;
  await srv.start({ port, host: '127.0.0.1' });
  return srv;
}

function connectStation(port: number, stationId: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/${stationId}`, ['ocpp2.1'], {
      headers: {
        authorization: 'Basic ' + Buffer.from(`${stationId}:password`).toString('base64'),
      },
    });
    ws.on('open', () => {
      resolve(ws);
    });
    ws.on('error', reject);
  });
}

function connectStation16(port: number, stationId: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/${stationId}`, ['ocpp1.6'], {
      headers: {
        authorization: 'Basic ' + Buffer.from(`${stationId}:password`).toString('base64'),
      },
    });
    ws.on('open', () => {
      resolve(ws);
    });
    ws.on('error', reject);
  });
}

function sendCall(
  ws: WebSocket,
  messageId: string,
  action: string,
  payload: Record<string, unknown>,
): void {
  ws.send(JSON.stringify([2, messageId, action, payload]));
}

// Drive the station through a successful BootNotification so the boot
// guard middleware lets the test message through. Tests for non-boot
// actions must call this first; the boot guard rejects all other CALLs
// with SecurityError until the session reaches Accepted.
async function bootStation(ws: WebSocket): Promise<void> {
  const bootResponse = waitForMessage(ws);
  sendCall(ws, 'boot-' + Math.random().toString(36).slice(2, 8), 'BootNotification', {
    chargingStation: { vendorName: 'TestVendor', model: 'TestModel' },
    reason: 'PowerUp',
  });
  await bootResponse;
}

function waitForMessage(ws: WebSocket): Promise<unknown[]> {
  return new Promise((resolve) => {
    ws.once('message', (data: Buffer) => {
      resolve(JSON.parse(data.toString('utf-8')) as unknown[]);
    });
  });
}

describe('OcppServer integration', () => {
  it('accepts WebSocket connection with correct subprotocol', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-001');
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('responds to BootNotification with Accepted', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-002');

    const responsePromise = waitForMessage(ws);
    sendCall(ws, 'msg-1', 'BootNotification', {
      chargingStation: {
        vendorName: 'TestVendor',
        model: 'TestModel',
      },
      reason: 'PowerUp',
    });

    const response = await responsePromise;
    expect(response[0]).toBe(3);
    expect(response[1]).toBe('msg-1');
    const payload = response[2] as Record<string, unknown>;
    expect(payload['status']).toBe('Accepted');
    expect(payload['interval']).toBe(DATA_PLAN_DEFAULTS.wifi_or_wired.heartbeatInterval);
    expect(payload['currentTime']).toBeDefined();
    ws.close();
  });

  it('responds to Heartbeat with currentTime', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-003');
    await bootStation(ws);

    const responsePromise = waitForMessage(ws);
    sendCall(ws, 'msg-2', 'Heartbeat', {});

    const response = await responsePromise;
    expect(response[0]).toBe(3);
    const payload = response[2] as Record<string, unknown>;
    expect(payload['currentTime']).toBeDefined();
    ws.close();
  });

  it('treats any inbound CALL as a liveness signal, not just Heartbeat', async () => {
    // Per OCPP 2.1 B07.FR.04, a station sending other messages within the
    // heartbeat interval does not need to send a Heartbeat. The CSMS must
    // accept any inbound CALL as proof of life or it will kill connections
    // on stations that only send MeterValues.
    const port = getNextPort();
    const srv = await startServer(port);
    const ws = await connectStation(port, 'TEST-LIVENESS');
    await bootStation(ws);

    const conn = srv.getConnectionManager().get('TEST-LIVENESS');
    expect(conn).toBeDefined();
    const baseline = conn!.session.lastHeartbeat.getTime();

    await new Promise((resolve) => setTimeout(resolve, 20));

    const responsePromise = waitForMessage(ws);
    sendCall(ws, 'msg-liveness', 'DataTransfer', {
      vendorId: 'com.test',
      messageId: 'liveness-check',
      data: 'ping',
    });
    await responsePromise;

    expect(conn!.session.lastHeartbeat.getTime()).toBeGreaterThan(baseline);
    ws.close();
  });

  it('returns CALLERROR for unknown action', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-004');
    await bootStation(ws);

    const responsePromise = waitForMessage(ws);
    sendCall(ws, 'msg-3', 'NonExistentAction', {});

    const response = await responsePromise;
    expect(response[0]).toBe(4);
    expect(response[1]).toBe('msg-3');
    expect(response[2]).toBe('NotImplemented');
    ws.close();
  });

  it('answers a large unknown CALL with NotImplemented and logs it truncated', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const logged: Record<string, unknown>[] = [];
    srv.getEventBus().subscribe('ocpp.MessageLog', (event) => {
      if (event.payload['direction'] === 'inbound') logged.push(event.payload);
      return Promise.resolve();
    });
    const ws = await connectStation(port, 'TEST-BIGCALL');
    await bootStation(ws);

    const responsePromise = waitForMessage(ws);
    sendCall(ws, 'big-1', 'NoSuchAction', { blob: 'y'.repeat(900 * 1024) });
    const response = await responsePromise;
    expect(response[2]).toBe('NotImplemented');
    const entry = logged.find((p) => p['messageId'] === 'big-1');
    expect(JSON.stringify(entry?.['payload']).length).toBeLessThanOrEqual(64 * 1024);
    expect(entry?.['payload']).toMatchObject({ truncated: true, keys: ['blob'] });
    ws.close();
  });

  it('refuses frames past the per-station byte budget like the rate limit', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const ws = await connectStation(port, 'TEST-BYTES');
    await bootStation(ws);
    const replies: unknown[][] = [];
    ws.on('message', (data: Buffer) => {
      replies.push(JSON.parse(data.toString('utf-8')) as unknown[]);
    });
    for (const id of ['b-1', 'b-2', 'b-3']) {
      sendCall(ws, id, 'NoSuchAction', { blob: 'z'.repeat(900 * 1024) });
    }
    await vi.waitFor(() => {
      expect(replies).toHaveLength(3);
    });
    const third = replies.find((r) => r[1] === 'b-3');
    expect(third?.[2]).toBe('GenericError');
    expect(third?.[3]).toBe('Rate limit exceeded');
    expect(srv.getInboundFrameStats()['rate_limited']).toBeGreaterThanOrEqual(1);
    ws.close();
  });

  it('handles DataTransfer with UnknownVendorId', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-005');
    await bootStation(ws);

    const responsePromise = waitForMessage(ws);
    sendCall(ws, 'msg-4', 'DataTransfer', {
      vendorId: 'com.test',
      messageId: 'test-message',
      data: 'hello',
    });

    const response = await responsePromise;
    expect(response[0]).toBe(3);
    const payload = response[2] as Record<string, unknown>;
    expect(payload['status']).toBe('UnknownVendorId');
    ws.close();
  });

  it('publishes station.Connected with ocppProtocol in payload', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const eventBus = srv.getEventBus();

    const connected = new Promise<{
      stationId: string;
      ocppProtocol: string;
      endpointUrl: string | null;
    }>((resolve) => {
      eventBus.subscribe('station.Connected', (event) => {
        resolve(
          event.payload as { stationId: string; ocppProtocol: string; endpointUrl: string | null },
        );
        return Promise.resolve();
      });
    });

    const ws = await connectStation(port, 'TEST-PROTO');
    const payload = await connected;

    expect(payload.stationId).toBe('TEST-PROTO');
    expect(payload.ocppProtocol).toBe('ocpp2.1');
    // The URL the station connected on, without its identity path.
    expect(payload.endpointUrl).toBe(`ws://127.0.0.1:${String(port)}`);
    ws.close();
  });

  describe('station.Ready', () => {
    const afterBootOf = new Map<string, unknown>();
    function collectReady(srv: OcppServer): string[] {
      const ready: string[] = [];
      srv.getEventBus().subscribe('station.Ready', (event) => {
        ready.push(event.aggregateId);
        afterBootOf.set(event.aggregateId, event.payload['afterBoot']);
        return Promise.resolve();
      });
      return ready;
    }

    it('is not published when the WebSocket opens, only after BootNotification Accepted', async () => {
      const port = getNextPort();
      const srv = await startServer(port);
      const ready = collectReady(srv);

      const ws = await connectStation(port, 'TEST-READY-BOOT');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ready).toEqual([]);

      await bootStation(ws);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ready).toEqual(['TEST-READY-BOOT']);
      // A boot: the station message pipeline sends every display slot again.
      expect(afterBootOf.get('TEST-READY-BOOT')).toBe(true);
      ws.close();
    });

    it('leaves every accepted boot to station.BootAccepted, also one after other messages', async () => {
      const port = getNextPort();
      const srv = await startServer(port);
      const ready = collectReady(srv);
      const boots: unknown[] = [];
      srv.getEventBus().subscribe('station.BootAccepted', (event) => {
        boots.push(event.payload['connectedAt']);
        return Promise.resolve();
      });

      const ws = await connectStation(port, 'TEST-BOOT-LATE');
      const first = waitForMessage(ws);
      sendCall(ws, 'hb-1', 'Heartbeat', {});
      await first;
      expect(boots).toEqual([]);
      await bootStation(ws);
      await bootStation(ws);
      await vi.waitFor(() => {
        expect(boots).toEqual([expect.any(String), expect.any(String)]);
      });
      expect(ready).toEqual(['TEST-BOOT-LATE']);
      ws.close();
    });

    it('is published once, on the first message of a station that reconnects without a boot', async () => {
      const port = getNextPort();
      const srv = await startServer(port);
      const ready = collectReady(srv);

      const ws = await connectStation(port, 'TEST-READY-RECONNECT');
      const first = waitForMessage(ws);
      sendCall(ws, 'hb-1', 'Heartbeat', {});
      await first;
      const second = waitForMessage(ws);
      sendCall(ws, 'hb-2', 'Heartbeat', {});
      await second;
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(ready).toEqual(['TEST-READY-RECONNECT']);
      expect(afterBootOf.get('TEST-READY-RECONNECT')).toBe(false);
      ws.close();
    });

    // A station may reconnect and say nothing until its next heartbeat, 15 minutes later:
    // the commands queued while it was offline waited that long.
    it('is published for a station that reconnects and stays silent', async () => {
      const port = getNextPort();
      const srv = new OcppServer({ silentReconnectReadyMs: 60 });
      server = srv;
      await srv.start({ port, host: '127.0.0.1' });
      const ready = collectReady(srv);

      const ws = await connectStation(port, 'TEST-READY-SILENT');
      await vi.waitFor(() => {
        expect(ready).toEqual(['TEST-READY-SILENT']);
      });
      expect(afterBootOf.get('TEST-READY-SILENT')).toBe(false);

      // Its first message later does not announce it again.
      const reply = waitForMessage(ws);
      sendCall(ws, 'hb-1', 'Heartbeat', {});
      await reply;
      expect(ready).toEqual(['TEST-READY-SILENT']);
      ws.close();
    });

    it('is not published for a silent station that left again', async () => {
      const port = getNextPort();
      const srv = new OcppServer({ silentReconnectReadyMs: 80 });
      server = srv;
      await srv.start({ port, host: '127.0.0.1' });
      const ready = collectReady(srv);

      const ws = await connectStation(port, 'TEST-READY-GONE');
      ws.close();
      await vi.waitFor(() => {
        expect(srv.getConnectionManager().get('TEST-READY-GONE')).toBeUndefined();
      });
      await new Promise((resolve) => setTimeout(resolve, 160));
      expect(ready).toEqual([]);
    });
  });

  it('tracks connections in ConnectionManager', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const ws = await connectStation(port, 'TEST-006');

    const conn = srv.getConnectionManager().get('TEST-006');
    expect(conn).toBeDefined();
    expect(conn?.session.stationId).toBe('TEST-006');

    ws.close();
    // Poll for the disconnect to be reflected rather than guessing a fixed
    // delay; under parallel test load a 100ms wait can race the close handler.
    const deadline = Date.now() + 5000;
    while (srv.getConnectionManager().get('TEST-006') != null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(srv.getConnectionManager().get('TEST-006')).toBeUndefined();
  });

  it('silently ignores invalid JSON messages', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-JSON');

    ws.send('not valid json {{{');
    // Should not crash. Wait a bit and verify connection is still open.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('silently ignores messages that are not arrays', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-NOARR');

    ws.send(JSON.stringify({ foo: 'bar' }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('answers RpcFrameworkError to a CALL with fewer than 3 elements', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-SHORT');

    const answer = waitForMessage(ws);
    ws.send(JSON.stringify([2, 'msg-x']));
    expect((await answer).slice(0, 3)).toEqual([4, 'msg-x', 'RpcFrameworkError']);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('logs warning for unsupported message type', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-BADTYPE');

    // Send a message with an invalid message type (5 is not valid OCPP)
    ws.send(JSON.stringify([5, 'msg-x', 'SomeAction', {}]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Connection should still be open; server logged a warning but didn't crash
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('handles OcppError from pipeline as CALLERROR', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-ERR');
    await bootStation(ws);

    const responsePromise = waitForMessage(ws);
    // Send a call with action that does not exist (triggers NotImplemented OcppError from router)
    sendCall(ws, 'msg-err', 'InvalidActionThatDoesNotExist', {});

    const response = await responsePromise;
    expect(response[0]).toBe(4); // CALLERROR
    expect(response[1]).toBe('msg-err');
    expect(response[2]).toBe('NotImplemented');
    ws.close();
  });

  it('handles CALLRESULT from station gracefully when no pending', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-NOPEND');

    // Send a CALLRESULT with unknown messageId - server should not crash
    ws.send(JSON.stringify([3, 'unknown-msg-id', { status: 'Accepted' }]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('handles CALLERROR from station gracefully when no pending', async () => {
    const port = getNextPort();
    await startServer(port);
    const ws = await connectStation(port, 'TEST-NOCALL');

    // Send a CALLERROR with unknown messageId
    ws.send(JSON.stringify([4, 'unknown-msg-id', 'InternalError', 'test', {}]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('publishes station.Disconnected on close', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const eventBus = srv.getEventBus();

    const disconnected = new Promise<{ stationId: string }>((resolve) => {
      eventBus.subscribe('station.Disconnected', (event) => {
        resolve(event.payload as { stationId: string });
        return Promise.resolve();
      });
    });

    const ws = await connectStation(port, 'TEST-DISC');
    ws.close();

    const payload = await disconnected;
    expect(payload.stationId).toBe('TEST-DISC');
  });

  it('exposes accessor methods', async () => {
    const port = getNextPort();
    const srv = await startServer(port);

    expect(srv.getEventBus()).toBeDefined();
    expect(srv.getConnectionManager()).toBeDefined();
    expect(srv.getCorrelator()).toBeDefined();
    expect(srv.getRouter()).toBeDefined();
    expect(srv.getDispatcher()).toBeDefined();
    expect(srv.getLifecycle()).toBeDefined();
    expect(srv.getPingMonitor()).toBeDefined();
    expect(srv.getLogger()).toBeDefined();
  });

  it('rejects connection without correct subprotocol', async () => {
    const port = getNextPort();
    await startServer(port);

    const connected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/TESTXX`, ['invalid-protocol'], {
        headers: {
          authorization: 'Basic ' + Buffer.from('TESTXX:password').toString('base64'),
        },
      });
      ws.on('open', () => {
        ws.close();
        resolve(true);
      });
      ws.on('error', () => {
        resolve(false);
      });
      ws.on('close', () => {
        resolve(false);
      });
    });

    expect(connected).toBe(false);
  });

  it('records a pong when the station replies to a server ping', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const ws = await connectStation(port, 'TEST-PONG');

    const conn = srv.getConnectionManager().get('TEST-PONG');
    expect(conn).toBeDefined();

    // Observe the server-side socket receiving the auto-pong, which drives the
    // `ws.on('pong')` handler that calls pingMonitor.recordPong.
    const serverPongSeen = new Promise<void>((resolve) => {
      conn!.ws.on('pong', () => {
        resolve();
      });
    });
    // Server pings the client; the ws client auto-replies with a pong frame.
    conn!.ws.ping();
    await serverPongSeen;

    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('handles a server-side WebSocket error by closing the connection', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const ws = await connectStation(port, 'TEST-WSERR');

    const conn = srv.getConnectionManager().get('TEST-WSERR');
    expect(conn).toBeDefined();

    const closed = new Promise<void>((resolve) => {
      ws.on('close', () => {
        resolve();
      });
    });

    // Emitting an error on the server-side socket exercises the `ws.on('error')`
    // handler, which logs and closes the connection with code 1011.
    conn!.ws.emit('error', new Error('simulated socket failure'));
    await closed;

    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });

  it('negotiates the ocpp1.6 subprotocol when only 1.6 is offered', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const ws = await connectStation16(port, 'TEST-16');

    expect(ws.protocol).toBe('ocpp1.6');
    const conn = srv.getConnectionManager().get('TEST-16');
    expect(conn?.session.ocppProtocol).toBe('ocpp1.6');
    ws.close();
  });

  it('does not log a CALLRESULT or CALLERROR for an unknown message id, and counts it', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const inbound: unknown[] = [];
    srv.getEventBus().subscribe('ocpp.MessageLog', (event) => {
      if (event.payload['direction'] === 'inbound') inbound.push(event.payload);
      return Promise.resolve();
    });

    const ws = await connectStation(port, 'TEST-RESLOG');
    ws.send(JSON.stringify([3, 'orphan-msg', { status: 'Accepted' }]));
    ws.send(JSON.stringify([4, 'orphan-err', 'InternalError', 'boom', { extra: true }]));

    const deadline = Date.now() + 2000;
    while ((srv.getInboundFrameStats()['unknown_response'] ?? 0) < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(srv.getInboundFrameStats()['unknown_response']).toBe(2);
    expect(inbound).toEqual([]);
    ws.close();
  });

  it('logs the CALLRESULT answering a pending CSMS call and resolves the call', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const logged = new Promise<Record<string, unknown>>((resolve) => {
      srv.getEventBus().subscribe('ocpp.MessageLog', (event) => {
        const p = event.payload;
        if (p['messageType'] === 3 && p['direction'] === 'inbound') resolve(p);
        return Promise.resolve();
      });
    });

    const ws = await connectStation(port, 'TEST-RESPLOG');
    ws.on('message', (data: Buffer) => {
      const msg = JSON.parse(data.toString('utf-8')) as unknown[];
      if (msg[0] === 2) ws.send(JSON.stringify([3, msg[1], { status: 'Accepted' }]));
    });
    await vi.waitFor(() => {
      expect(srv.getConnectionManager().get('TEST-RESPLOG')).toBeDefined();
    });
    const conn = srv.getConnectionManager().get('TEST-RESPLOG');
    const reply = await srv
      .getCorrelator()
      .sendCall(conn!.ws, conn!.session, 'Reset', { type: 'Immediate' });

    expect(reply).toEqual({ status: 'Accepted' });
    const payload = await logged;
    expect(payload['payload']).toEqual({ status: 'Accepted' });
    ws.close();
  });

  describe('inbound frame checks', () => {
    // JSON text of `depth` nested arrays around an empty object, built as a
    // string so the test itself never recurses that deep.
    function nested(depth: number): string {
      return '['.repeat(depth) + '{}' + ']'.repeat(depth);
    }

    // The first `count` messages the station receives, in order.
    function collectMessages(ws: WebSocket, count: number): Promise<unknown[][]> {
      return new Promise((resolve) => {
        const received: unknown[][] = [];
        const onMessage = (data: Buffer): void => {
          received.push(JSON.parse(data.toString('utf-8')) as unknown[]);
          if (received.length === count) {
            ws.off('message', onMessage);
            resolve(received);
          }
        };
        ws.on('message', onMessage);
      });
    }

    // Sends a frame, then a Heartbeat, and returns the first answer: the
    // Heartbeat's own answer shows the frame was dropped without one.
    async function firstAnswerAfter(ws: WebSocket, frame: string): Promise<unknown[]> {
      const answers = collectMessages(ws, 1);
      ws.send(frame);
      sendCall(ws, 'hb-after', 'Heartbeat', {});
      const [first] = await answers;
      return first ?? [];
    }

    it('refuses a deeply nested CALL with FormatViolation and stays up', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation(port, 'TEST-DEEP');
      await bootStation(ws);

      const answers = collectMessages(ws, 2);
      ws.send(`[2,"deep-1","DataTransfer",{"vendorId":"x","data":${nested(5000)}}]`);
      sendCall(ws, 'hb-after', 'Heartbeat', {});
      const [first, second] = await answers;
      expect(first?.slice(0, 3)).toEqual([4, 'deep-1', 'FormatViolation']);
      expect(second?.slice(0, 2)).toEqual([3, 'hb-after']);
      ws.close();
    });

    it('answers FormationViolation to a deeply nested CALL on OCPP 1.6', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation16(port, 'TEST-DEEP16');

      const answer = waitForMessage(ws);
      ws.send(`[2,"deep-16","DataTransfer",{"vendorId":"x","data":${nested(100)}}]`);
      expect((await answer).slice(0, 3)).toEqual([4, 'deep-16', 'FormationViolation']);
      ws.close();
    });

    it('drops a deeply nested response to an unknown id without crashing', async () => {
      const port = getNextPort();
      const srv = await startServer(port);
      const ws = await connectStation(port, 'TEST-DEEPRES');
      await bootStation(ws);

      const answer = await firstAnswerAfter(ws, `[3,"x",${nested(5000)}]`);
      expect(answer.slice(0, 2)).toEqual([3, 'hb-after']);
      expect(srv.getInboundFrameStats()['too_deep']).toBe(1);
      ws.close();
    });

    it('answers a CALL whose message id is longer than 36 characters with id "-1"', async () => {
      const port = getNextPort();
      const srv = await startServer(port);
      const ws = await connectStation(port, 'TEST-LONGID');
      await bootStation(ws);

      const answer = waitForMessage(ws);
      ws.send(JSON.stringify([2, 'x'.repeat(37), 'Heartbeat', {}]));
      expect((await answer).slice(0, 3)).toEqual([4, '-1', 'RpcFrameworkError']);
      expect(srv.getInboundFrameStats()['invalid_message_id']).toBe(1);
      ws.close();
    });

    it('refuses an action longer than 100 characters with RpcFrameworkError', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation(port, 'TEST-LONGACT');

      const answer = waitForMessage(ws);
      ws.send(JSON.stringify([2, 'act-1', 'A'.repeat(101), {}]));
      expect((await answer).slice(0, 3)).toEqual([4, 'act-1', 'RpcFrameworkError']);
      ws.close();
    });

    it('answers ProtocolError on OCPP 1.6 for an action that is not a string', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation16(port, 'TEST-ACT16');

      const answer = waitForMessage(ws);
      ws.send(JSON.stringify([2, 'act-16', 42, {}]));
      expect((await answer).slice(0, 3)).toEqual([4, 'act-16', 'ProtocolError']);
      ws.close();
    });

    it('refuses a CALL without a payload element with RpcFrameworkError', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation(port, 'TEST-NOPAYLOAD');

      const answer = waitForMessage(ws);
      ws.send(JSON.stringify([2, 'short-1', 'Heartbeat']));
      expect((await answer).slice(0, 3)).toEqual([4, 'short-1', 'RpcFrameworkError']);
      ws.close();
    });

    it('answers MessageTypeNotSupported to an unknown message type', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation(port, 'TEST-TYPE7');

      const answer = waitForMessage(ws);
      ws.send(JSON.stringify([7, 'type-7', {}]));
      expect((await answer).slice(0, 3)).toEqual([4, 'type-7', 'MessageTypeNotSupported']);
      ws.close();
    });

    it('answers GenericError to an unknown message type on OCPP 1.6', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation16(port, 'TEST-TYPE7-16');

      const answer = waitForMessage(ws);
      ws.send(JSON.stringify([7, 'type-7', {}]));
      expect((await answer).slice(0, 3)).toEqual([4, 'type-7', 'GenericError']);
      ws.close();
    });

    it('never answers an OCPP 2.1 SEND or CALLRESULTERROR', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation(port, 'TEST-SEND');
      await bootStation(ws);

      ws.send(JSON.stringify([6, 'send-1', 'NotifyPeriodicEventStream', {}]));
      const answer = await firstAnswerAfter(
        ws,
        JSON.stringify([5, 'cre-1', 'InternalError', 'x', {}]),
      );
      expect(answer.slice(0, 2)).toEqual([3, 'hb-after']);
      ws.close();
    });

    it('answers OccurenceConstraintViolation (1.6 spelling) to a 1.6 payload missing a field', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation16(port, 'TEST-OCC16');

      const answer = waitForMessage(ws);
      sendCall(ws, 'boot-16', 'BootNotification', {});
      expect((await answer).slice(0, 3)).toEqual([4, 'boot-16', 'OccurenceConstraintViolation']);
      ws.close();
    });

    it('answers NotImplemented to an action named after an Object.prototype member', async () => {
      const port = getNextPort();
      await startServer(port);
      const ws = await connectStation(port, 'TEST-PROTO');
      await bootStation(ws);

      const answer = waitForMessage(ws);
      sendCall(ws, 'proto-1', 'constructor', {});
      expect((await answer).slice(0, 3)).toEqual([4, 'proto-1', 'NotImplemented']);
      ws.close();
    });
  });

  it('publishes an outbound CALLRESULT message log on a successful handler', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const eventBus = srv.getEventBus();

    const logged = new Promise<Record<string, unknown>>((resolve) => {
      eventBus.subscribe('ocpp.MessageLog', (event) => {
        const p = event.payload;
        if (
          p['messageType'] === 3 &&
          p['direction'] === 'outbound' &&
          p['action'] === 'Heartbeat'
        ) {
          resolve(p);
        }
        return Promise.resolve();
      });
    });

    const ws = await connectStation(port, 'TEST-OUTLOG');
    await bootStation(ws);
    sendCall(ws, 'hb-1', 'Heartbeat', {});

    const payload = await logged;
    expect(payload['messageId']).toBe('hb-1');
    expect(payload['payload']).toHaveProperty('currentTime');
    ws.close();
  });

  it('returns an InternalError CALLERROR when a handler throws a plain Error', async () => {
    const port = getNextPort();
    const srv = await startServer(port);

    // Replace the Heartbeat handler with one that throws a non-OcppError. The
    // server must translate it into an InternalError CALLERROR rather than
    // leaking the stack to the station. Each test builds a fresh OcppServer,
    // so this override is isolated.
    srv.getRouter().register('ocpp2.1', 'Heartbeat', (_ctx: HandlerContext) => {
      throw new Error('handler exploded');
    });

    const ws = await connectStation(port, 'TEST-INTERR');
    await bootStation(ws);

    const responsePromise = waitForMessage(ws);
    sendCall(ws, 'msg-internal', 'Heartbeat', {});

    const response = await responsePromise;
    expect(response[0]).toBe(4);
    expect(response[1]).toBe('msg-internal');
    expect(response[2]).toBe('InternalError');
    expect(response[3]).toBe('Internal server error');
    ws.close();
  });

  it('uses an injected shared sql pool and leaves it open on stop', async () => {
    // The pool belongs to the caller (the process-wide client), so stop() must not end it.
    const port = getNextPort();
    const end = vi.fn();
    const sharedSql = { end, options: { max: 20 } } as unknown as import('postgres').Sql;
    const srv = new OcppServer({ sql: sharedSql });
    await srv.start({ port, host: '127.0.0.1' });
    await expect(srv.stop()).resolves.toBeUndefined();
    expect(end).not.toHaveBeenCalled();
    server = null;
  });

  it('uses an injected eventBus instead of constructing one', async () => {
    const port = getNextPort();
    const injected = new OcppServer();
    const sharedBus = injected.getEventBus();
    const srv = new OcppServer({ eventBus: sharedBus });
    server = srv;
    await srv.start({ port, host: '127.0.0.1' });

    expect(srv.getEventBus()).toBe(sharedBus);
    await injected.stop();
  });

  it('starts a TLS (wss://) listener and accepts secure connections', async () => {
    const certDir = mkdtempSync(join(tmpdir(), 'ocpp-tls-'));
    try {
      const keyPath = join(certDir, 'key.pem');
      const certPath = join(certDir, 'cert.pem');
      // Generate a throwaway self-signed cert for the TLS server. Skip the
      // test gracefully if openssl is unavailable in the environment.
      try {
        execFileSync('openssl', [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '1',
          '-subj',
          '/CN=127.0.0.1',
          '-addext',
          'subjectAltName=IP:127.0.0.1',
        ]);
      } catch {
        return;
      }

      const wsPort = getNextPort();
      const tlsPort = getNextPort();
      const srv = new OcppServer();
      server = srv;
      await srv.start({
        port: wsPort,
        host: '127.0.0.1',
        tls: {
          cert: readFileSync(certPath, 'utf-8'),
          key: readFileSync(keyPath, 'utf-8'),
          port: tlsPort,
        },
      });

      const secureOpened = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`wss://127.0.0.1:${String(tlsPort)}/TEST-TLS`, ['ocpp2.1'], {
          ca: readFileSync(certPath),
          headers: {
            authorization: 'Basic ' + Buffer.from('TEST-TLS:password').toString('base64'),
          },
        });
        ws.on('open', () => {
          ws.close();
          resolve(true);
        });
        ws.on('error', () => {
          resolve(false);
        });
      });

      expect(secureOpened).toBe(true);
      expect(srv.getConnectionManager().count()).toBeGreaterThanOrEqual(0);
    } finally {
      rmSync(certDir, { recursive: true, force: true });
    }
  });
});

describe('OcppServer stop drains event handlers', () => {
  it('returns only after the station.Disconnected handlers of the sockets it closed finish', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const order: string[] = [];
    srv.getEventBus().subscribe('station.Disconnected', async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      order.push(`disconnected:${event.aggregateId}`);
    });
    const ws = await connectStation(port, 'DRAIN-001');
    ws.on('error', () => undefined);

    await srv.stop();
    order.push('stopped');
    server = null;

    expect(order).toEqual(['disconnected:DRAIN-001', 'stopped']);
  });

  it('marks sockets it closes while stopping with the server_shutdown reason', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const payloads: Record<string, unknown>[] = [];
    srv.getEventBus().subscribe('station.Disconnected', (event) => {
      payloads.push(event.payload);
      return Promise.resolve();
    });
    const own = await connectStation(port, 'REASON-001');
    own.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const ws = await connectStation(port, 'REASON-002');
    ws.on('error', () => undefined);

    await srv.stop();
    server = null;

    expect(payloads).toEqual([
      { stationId: 'REASON-001', remoteAddress: '127.0.0.1' },
      { stationId: 'REASON-002', remoteAddress: '127.0.0.1', reason: 'server_shutdown' },
    ]);
  });

  it('drains after the sockets close, with the drain timeout', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    const ws = await connectStation(port, 'DRAIN-002');
    ws.on('error', () => undefined);
    let openAtDrain = -1;
    const drain = vi.spyOn(srv.getEventBus(), 'drain').mockImplementation(() => {
      openAtDrain = srv.getConnectionManager().count();
      return Promise.resolve(true);
    });

    await srv.stop();
    server = null;

    expect(drain).toHaveBeenCalledWith(EVENT_DRAIN_TIMEOUT_MS);
    expect(openAtDrain).toBe(0);
  });

  it('closes a connected TLS station and returns (the wss:// close waits for its clients)', async () => {
    const certDir = mkdtempSync(join(tmpdir(), 'ocpp-tls-stop-'));
    try {
      const keyPath = join(certDir, 'key.pem');
      const certPath = join(certDir, 'cert.pem');
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '1',
          '-subj',
          '/CN=127.0.0.1',
          '-addext',
          'subjectAltName=IP:127.0.0.1',
        ],
        { stdio: 'ignore' },
      );
      const tlsPort = getNextPort();
      const srv = new OcppServer();
      server = srv;
      await srv.start({
        port: getNextPort(),
        host: '127.0.0.1',
        tls: {
          cert: readFileSync(certPath, 'utf-8'),
          key: readFileSync(keyPath, 'utf-8'),
          port: tlsPort,
        },
      });
      const order: string[] = [];
      srv.getEventBus().subscribe('station.Disconnected', (event) => {
        order.push(`disconnected:${event.aggregateId}`);
        return Promise.resolve();
      });
      const ws = await new Promise<WebSocket>((resolve, reject) => {
        const sock = new WebSocket(`wss://127.0.0.1:${String(tlsPort)}/TLS-STOP-001`, ['ocpp2.1'], {
          ca: readFileSync(certPath),
          headers: {
            authorization: 'Basic ' + Buffer.from('TLS-STOP-001:password').toString('base64'),
          },
        });
        sock.on('open', () => {
          resolve(sock);
        });
        sock.on('error', reject);
      });
      const closeCode = new Promise<number>((resolve) => {
        ws.on('close', (code) => {
          resolve(code);
        });
      });

      await srv.stop();
      order.push('stopped');
      server = null;

      expect(await closeCode).toBe(1001);
      expect(order).toEqual(['disconnected:TLS-STOP-001', 'stopped']);
      const refused = await new Promise<boolean>((resolve) => {
        const late = new WebSocket(`wss://127.0.0.1:${String(tlsPort)}/TLS-STOP-002`, ['ocpp2.1'], {
          ca: readFileSync(certPath),
        });
        late.on('open', () => {
          late.close();
          resolve(false);
        });
        late.on('error', () => {
          resolve(true);
        });
      });
      expect(refused).toBe(true);
    } finally {
      rmSync(certDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('logs a warning and still returns when handlers outlive the timeout', async () => {
    const port = getNextPort();
    const srv = await startServer(port);
    vi.spyOn(srv.getEventBus(), 'drain').mockResolvedValue(false);
    const warn = vi.spyOn(srv.getLogger(), 'warn');

    await expect(srv.stop()).resolves.toBeUndefined();
    server = null;

    expect(warn).toHaveBeenCalledWith(
      { timeoutMs: EVENT_DRAIN_TIMEOUT_MS },
      'Event handlers still running at shutdown; closing anyway',
    );
  });
});

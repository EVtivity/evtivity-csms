// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { request } from 'node:http';
import type { IncomingMessage, ClientRequest } from 'node:http';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';

vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);

vi.mock('@evtivity/database', () => ({
  db: {},
  client: {},
  refreshTokens: {},
  users: {},
  userPermissions: {},
  clearSecuritySettingsCache: vi.fn(),
  clearStationMessageSettingsCache: vi.fn(),
  clearSystemSettingsCache: vi.fn(),
}));

const { getUserSiteIds, subscribe, unsubscribe, handlers } = vi.hoisted(() => {
  const handlers: Array<(payload: string) => void> = [];
  const unsubscribe = vi.fn().mockResolvedValue(undefined);
  const subscribe = vi.fn((_channel: string, handler: (payload: string) => void) => {
    handlers.push(handler);
    return Promise.resolve({ unsubscribe });
  });
  return { getUserSiteIds: vi.fn(), subscribe, unsubscribe, handlers };
});

// The stream reads the user's permissions (cached reader): every test user
// holds a read permission and payments:read unless a test says otherwise.
const { getUserPermissions } = vi.hoisted(() => ({
  getUserPermissions: vi.fn((_userId: string) =>
    // token.* events need tokens:read.
    Promise.resolve(['stations:read', 'payments:read', 'drivers:read', 'tokens:read']),
  ),
}));
vi.mock('../middleware/rbac.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../middleware/rbac.js')>()),
  getUserPermissions,
}));

vi.mock('../lib/site-access.js', () => ({ getUserSiteIds, clearSiteAccessCacheLocal: vi.fn() }));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: vi.fn(), subscribe, close: vi.fn() }),
}));

import { registerAuth } from '../plugins/auth.js';
import {
  resetFleetScopeMock,
  setMockFinanceUser,
  setMockUserAccess,
} from './helpers/fleet-scope-mock.js';
import { getUserSessionState } from '../lib/user-active.js';
import { startCacheInvalidateListener } from '../services/cache-invalidate-listener.js';
import {
  closeUserEventStreams,
  eventStreamRoutes,
  eventReadPermissions,
  isEventPermitted,
  isEventVisible,
  SITELESS_EVENT_TYPES,
} from '../routes/events.js';

interface Stream {
  res: IncomingMessage;
  req: ClientRequest;
  chunks: string[];
  waitFor: (text: string) => Promise<void>;
}

function openStream(port: number, token: string): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/events/stream',
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
      },
      (res) => {
        res.setEncoding('utf8');
        const chunks: string[] = [];
        const waiters: Array<{ text: string; done: () => void }> = [];
        res.on('data', (chunk: string) => {
          chunks.push(chunk);
          const all = chunks.join('');
          for (const w of [...waiters]) {
            if (all.includes(w.text)) {
              waiters.splice(waiters.indexOf(w), 1);
              w.done();
            }
          }
        });
        const waitFor = (text: string): Promise<void> =>
          new Promise((done) => {
            if (chunks.join('').includes(text)) {
              done();
              return;
            }
            waiters.push({ text, done });
          });
        void waitFor(': connected').then(() => {
          resolve({ res, req, chunks, waitFor });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('event stream fan-out', () => {
  let app: FastifyInstance;
  let port: number;

  beforeEach(async () => {
    handlers.length = 0;
    app = Fastify();
    await app.register(cookie);
    await registerAuth(app);
    eventStreamRoutes(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    port = typeof address === 'object' && address != null ? address.port : 0;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
  });

  it('delivers site events only to clients allowed on that site, siteless events to all-site clients and reviewed global types to all', async () => {
    getUserSiteIds.mockResolvedValueOnce(['sit_a']).mockResolvedValueOnce(null);
    const scoped = await openStream(port, app.jwt.sign({ userId: 'usr_1', roleId: 'rol_1' }));
    const admin = await openStream(port, app.jwt.sign({ userId: 'usr_2', roleId: 'rol_1' }));

    expect(subscribe).toHaveBeenCalledWith('csms_events', expect.any(Function));
    expect(handlers).toHaveLength(1);
    const handler = handlers[0]!;

    handler(JSON.stringify({ type: 'ai.x', siteId: 'sit_b', n: 1 }));
    handler(JSON.stringify({ type: 'ai.x', siteId: 'sit_a', n: 2 }));
    handler('not-json{');
    // No type: reaches no client, all-site included (fail closed).
    handler(JSON.stringify({ siteId: 'sit_a', n: 0 }));
    handler(JSON.stringify({ type: 'ai.x', n: 3 }));
    handler(JSON.stringify({ eventType: 'token.changed', stationId: 'sta_1', n: 4 }));
    handler(JSON.stringify({ eventType: 'token.changed', tokenId: 'tok_1', n: 5 }));

    await admin.waitFor('"n":5');
    await scoped.waitFor('"n":5');

    const adminText = admin.chunks.join('');
    const scopedText = scoped.chunks.join('');
    expect(adminText).toContain('data: {"type":"ai.x","siteId":"sit_b","n":1}\n\n');
    expect(adminText).toContain('"n":2');
    expect(adminText).not.toContain('not-json');
    expect(adminText).not.toContain('"n":0');
    expect(scopedText).not.toContain('"n":0');
    expect(adminText).toContain('"n":3');
    expect(adminText).toContain('"n":4');
    expect(scopedText).not.toContain('"n":1');
    expect(scopedText).toContain('"siteId":"sit_a","n":2');
    expect(scopedText).not.toContain('not-json');
    expect(scopedText).not.toContain('"n":3');
    expect(scopedText).not.toContain('"n":4');
    expect(scopedText).toContain('"tokenId":"tok_1","n":5');

    scoped.req.destroy();
    admin.req.destroy();
  }, 5000);

  it('keeps a fleet user stream open but delivers it no event', async () => {
    getUserSiteIds.mockResolvedValueOnce([]).mockResolvedValueOnce(null);
    setMockUserAccess('usr_fleet', { kind: 'fleets', fleetIds: ['flt_aaaaaaaaaaaa'] });
    const fleet = await openStream(port, app.jwt.sign({ userId: 'usr_fleet', roleId: 'rol_1' }));
    const admin = await openStream(port, app.jwt.sign({ userId: 'usr_2', roleId: 'rol_1' }));
    const handler = handlers[0]!;

    handler(JSON.stringify({ type: 'ai.x', n: 1 }));
    handler(JSON.stringify({ eventType: 'invoice.changed', n: 3 }));
    handler(JSON.stringify({ eventType: 'token.changed', tokenId: 'tok_1', n: 2 }));
    await admin.waitFor('"n":2');

    expect(admin.chunks.join('')).toContain('"n":1');
    expect(fleet.chunks.join('')).not.toContain('data:');

    fleet.req.destroy();
    admin.req.destroy();
    resetFleetScopeMock();
  }, 5000);

  it('unsubscribes when the last client disconnects and resubscribes for a new client', async () => {
    getUserSiteIds.mockResolvedValue(null);
    const token = app.jwt.sign({ userId: 'usr_1', roleId: 'rol_1' });
    const first = await openStream(port, token);
    expect(subscribe).toHaveBeenCalledTimes(1);

    const closed = new Promise<void>((resolve) => {
      first.res.on('close', () => {
        resolve();
      });
    });
    first.req.destroy();
    await closed;
    await vi.waitFor(() => {
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    const second = await openStream(port, token);
    expect(subscribe).toHaveBeenCalledTimes(2);
    second.req.destroy();
  }, 5000);

  it('sends a keepalive comment every 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    getUserSiteIds.mockResolvedValue(null);
    const stream = await openStream(port, app.jwt.sign({ userId: 'usr_1', roleId: 'rol_1' }));
    expect(stream.chunks.join('')).not.toContain(': keepalive');

    vi.advanceTimersByTime(30_000);
    await stream.waitFor(': keepalive\n\n');
    expect(stream.chunks.join('')).toContain(': keepalive\n\n');
    stream.req.destroy();
  }, 5000);

  it('refuses an MFA-pending token and a driver token like app.authenticate', async () => {
    const statusOf = (token: string): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            path: '/events/stream',
            method: 'GET',
            headers: { authorization: `Bearer ${token}` },
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c: string) => (body += c));
            res.on('end', () => {
              resolve({ status: res.statusCode ?? 0, body });
            });
          },
        );
        req.on('error', reject);
        req.end();
      });

    const mfa = await statusOf(
      app.jwt.sign({ userId: 'usr_1', roleId: 'rol_1', mfaPending: true }),
    );
    expect(mfa.status).toBe(401);
    expect(mfa.body).toContain('MFA_REQUIRED');

    const driver = await statusOf(app.jwt.sign({ driverId: 'drv_1', type: 'driver' }));
    expect(driver.status).toBe(401);
    expect(driver.body).toContain('UNAUTHORIZED');
    expect(getUserSiteIds).not.toHaveBeenCalled();
  }, 5000);

  function streamStatus(token: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: '/events/stream',
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
        },
        (r) => {
          let body = '';
          r.setEncoding('utf8');
          r.on('data', (c: string) => (body += c));
          r.on('end', () => {
            resolve({ status: r.statusCode ?? 0, body });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  it('refuses a user without any permission with 403 INSUFFICIENT_PERMISSIONS', async () => {
    getUserPermissions.mockResolvedValueOnce([]);
    const res = await streamStatus(app.jwt.sign({ userId: 'usr_none', roleId: 'rol_1' }));
    expect(res.status).toBe(403);
    expect(res.body).toContain('INSUFFICIENT_PERMISSIONS');
    expect(getUserSiteIds).not.toHaveBeenCalled();
  });

  it('refuses a token of an earlier session version', async () => {
    vi.mocked(getUserSessionState).mockResolvedValueOnce({ active: true, sessionVersion: 2 });
    const res = await streamStatus(app.jwt.sign({ userId: 'usr_1', roleId: 'rol_1', sv: 1 }));
    expect(res.status).toBe(401);
    expect(res.body).toContain('UNAUTHORIZED');
  });

  it('tells a user without payments:read only that a payment changed, never what happened', async () => {
    getUserSiteIds.mockResolvedValue(null);
    getUserPermissions.mockImplementation((userId: string) =>
      Promise.resolve(userId === 'usr_pay' ? ['payments:read'] : ['stations:read']),
    );
    const payer = await openStream(port, app.jwt.sign({ userId: 'usr_pay', roleId: 'rol_1' }));
    const viewer = await openStream(port, app.jwt.sign({ userId: 'usr_view', roleId: 'rol_1' }));
    const handler = handlers[0]!;
    handler(
      JSON.stringify({
        type: 'payment.settled',
        sessionId: 's1',
        reason: 'card_declined',
        change: 'refund_failed',
        paymentRecordId: 77,
      }),
    );
    handler(
      JSON.stringify({
        eventType: 'payment.preAuthFailed',
        stationId: 'sta_1',
        siteId: 'sit_1',
        sessionId: 's2',
        aFieldAddedLater: 'insufficient_funds',
      }),
    );
    handler(JSON.stringify({ type: 'ai.x', n: 9 }));
    await payer.waitFor('"n":9');
    await viewer.waitFor('"n":9');
    expect(payer.chunks.join('')).toContain('"reason":"card_declined"');
    const viewerText = viewer.chunks.join('');
    const seen = [...viewerText.matchAll(/^data: (.*)$/gm)]
      .map((m) => JSON.parse(m[1] ?? '{}') as Record<string, unknown>)
      .filter((e) => String(e['eventType'] ?? e['type']).startsWith('payment.'));
    expect(seen).toEqual([
      { eventType: 'payment.changed', stationId: null, siteId: null, sessionId: 's1' },
      { eventType: 'payment.changed', stationId: 'sta_1', siteId: 'sit_1', sessionId: 's2' },
    ]);
    expect(payer.chunks.join('')).toContain('"eventType":"payment.preAuthFailed"');
    payer.req.destroy();
    viewer.req.destroy();
    getUserPermissions.mockImplementation(() =>
      Promise.resolve(['stations:read', 'payments:read']),
    );
  });

  it('cuts a Finance Manager stream to the finance allow-list, even with a stale RFID card row', async () => {
    getUserSiteIds.mockResolvedValue(null);
    setMockFinanceUser('usr_fin');
    getUserPermissions.mockImplementation((userId: string) =>
      Promise.resolve(
        userId === 'usr_fin'
          ? ['tokens:read', 'invoices:read', 'payments:read', 'audit:read', 'logs:read']
          : ['tokens:read'],
      ),
    );
    const finance = await openStream(port, app.jwt.sign({ userId: 'usr_fin', roleId: 'rol_5' }));
    const operator = await openStream(port, app.jwt.sign({ userId: 'usr_op', roleId: 'rol_1' }));
    const handler = handlers[0]!;
    handler(JSON.stringify({ type: 'token.changed', tokenId: 'tok_1', n: 1 }));
    handler(JSON.stringify({ eventType: 'invoice.changed', n: 2 }));
    handler(JSON.stringify({ eventType: 'ledger.changed', n: 3 }));
    handler(JSON.stringify({ eventType: 'audit.changed', n: 4 }));
    handler(JSON.stringify({ eventType: 'access.log', category: 'worker', n: 5 }));
    handler(JSON.stringify({ type: 'ai.x', n: 9 }));
    await finance.waitFor('"n":9');
    await operator.waitFor('"n":9');
    expect(operator.chunks.join('')).toContain('"type":"token.changed"');
    expect(finance.chunks.join('')).not.toContain('"type":"token.changed"');
    // The finance allow-list keeps invoice, ledger and audit events, and drops
    // worker log events even with a stored logs:read row.
    expect(finance.chunks.join('')).toContain('"eventType":"invoice.changed"');
    expect(finance.chunks.join('')).toContain('"eventType":"ledger.changed"');
    expect(finance.chunks.join('')).toContain('"eventType":"audit.changed"');
    expect(finance.chunks.join('')).not.toContain('"category":"worker"');
    expect(operator.chunks.join('')).not.toContain('invoice.changed');
    expect(operator.chunks.join('')).not.toContain('audit.changed');
    finance.req.destroy();
    operator.req.destroy();
    getUserPermissions.mockImplementation(() =>
      Promise.resolve(['stations:read', 'payments:read']),
    );
  });

  it('refuses a deactivated operator with ACCOUNT_DEACTIVATED', async () => {
    vi.mocked(getUserSessionState).mockResolvedValueOnce({ active: false, sessionVersion: 0 });
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const token = app.jwt.sign({ userId: 'usr_off', roleId: 'rol_1' });
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: '/events/stream',
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
        },
        (r) => {
          let body = '';
          r.setEncoding('utf8');
          r.on('data', (c: string) => (body += c));
          r.on('end', () => {
            resolve({ status: r.statusCode ?? 0, body });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(res.status).toBe(401);
    expect(res.body).toContain('ACCOUNT_DEACTIVATED');
    expect(vi.mocked(getUserSessionState)).toHaveBeenCalledWith('usr_off');
    expect(getUserSiteIds).not.toHaveBeenCalled();
  }, 5000);

  it('ends the open streams of a deactivated operator on the cache_invalidate active message', async () => {
    getUserSiteIds.mockResolvedValue(['sit_a']);
    const listener = await startCacheInvalidateListener(app.log);
    const deliver = [...subscribe.mock.calls]
      .reverse()
      .find((call) => call[0] === 'cache_invalidate')?.[1];
    expect(deliver).toBeDefined();
    const target = await openStream(port, app.jwt.sign({ userId: 'usr_d', roleId: 'rol_1' }));
    const other = await openStream(port, app.jwt.sign({ userId: 'usr_k', roleId: 'rol_1' }));
    const ended = new Promise<void>((resolve) => {
      target.res.on('end', () => {
        resolve();
      });
    });

    deliver?.(JSON.stringify({ kind: 'active', userId: 'usr_d' }));
    await ended;
    expect(other.res.complete).toBe(false);
    other.req.destroy();
    await listener.unsubscribe();
  }, 5000);

  it('ends the stream when the token expires', async () => {
    getUserSiteIds.mockResolvedValue(['sit_a']);
    const stream = await openStream(
      port,
      app.jwt.sign({ userId: 'usr_exp', roleId: 'rol_1' }, { expiresIn: '1s' }),
    );
    await new Promise<void>((resolve) => {
      stream.res.on('end', () => {
        resolve();
      });
    });
    expect(stream.res.complete).toBe(true);
  }, 5000);

  it('ends only the given user streams on an access change', async () => {
    getUserSiteIds.mockResolvedValue(['sit_a']);
    const target = await openStream(port, app.jwt.sign({ userId: 'usr_t', roleId: 'rol_1' }));
    const other = await openStream(port, app.jwt.sign({ userId: 'usr_o', roleId: 'rol_1' }));
    const ended = new Promise<void>((resolve) => {
      target.res.on('end', () => {
        resolve();
      });
    });

    closeUserEventStreams('usr_t');
    await ended;

    handlers[0]?.(JSON.stringify({ eventType: 'ai.x', siteId: 'sit_a', n: 9 }));
    await other.waitFor('"n":9');
    other.req.destroy();
  }, 5000);

  it('applies an access change during the site lookup and holds events until the scope is known', async () => {
    let resolveFirst: (ids: string[]) => void = () => {};
    getUserSiteIds
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise<string[]>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(['sit_a']);

    const opening = openStream(port, app.jwt.sign({ userId: 'usr_r', roleId: 'rol_1' }));
    await vi.waitFor(() => {
      expect(getUserSiteIds).toHaveBeenCalledTimes(1);
      expect(handlers).toHaveLength(1);
    });
    // Published while the scope resolves: held, then filtered by the new scope.
    handlers[0]?.(JSON.stringify({ eventType: 'ai.x', siteId: 'sit_b', n: 1 }));
    handlers[0]?.(JSON.stringify({ eventType: 'ai.x', siteId: 'sit_a', n: 2 }));
    // Site B is removed during the lookup: the old answer is not used.
    closeUserEventStreams('usr_r');
    resolveFirst(['sit_a', 'sit_b']);

    const stream = await opening;
    await stream.waitFor('"n":2');
    handlers[0]?.(JSON.stringify({ eventType: 'ai.x', siteId: 'sit_b', n: 3 }));
    handlers[0]?.(JSON.stringify({ eventType: 'ai.x', siteId: 'sit_a', n: 4 }));
    await stream.waitFor('"n":4');

    expect(getUserSiteIds).toHaveBeenCalledTimes(2);
    const body = stream.chunks.join('');
    expect(body).not.toContain('"n":1');
    expect(body).not.toContain('"n":3');
    stream.req.destroy();
  }, 5000);
});

describe('event types follow the read permission', () => {
  it('maps each family to the read permission of its page', () => {
    expect(eventReadPermissions('session.updated')).toEqual(['sessions:read']);
    expect(eventReadPermissions('supportCase.newMessage')).toEqual(['support:read']);
    expect(eventReadPermissions('reservation.changed')).toEqual(['reservations:read']);
    expect(eventReadPermissions('driver.updated')).toEqual(['drivers:read']);
    expect(eventReadPermissions('invoice.Sent')).toEqual(['invoices:read']);
    expect(eventReadPermissions('token.changed')).toEqual(['tokens:read']);
    expect(eventReadPermissions('authorize.attempt')).toEqual(['tokens:read']);
    expect(eventReadPermissions('station.status')).toEqual(['stations:read']);
    expect(eventReadPermissions('ocpp.health')).toEqual(['stations:read']);
    // Payment events reach every client, as one neutral type without payments:read (eventForClient).
    expect(eventReadPermissions('payment.settled')).toBeNull();
    // A family in neither list reaches no client.
    expect(eventReadPermissions('something.else')).toBe(false);
  });

  it('keeps a support-only client away from session events and lets it see case events', () => {
    const supportOnly = ['support:read'];
    expect(isEventPermitted(supportOnly, { eventType: 'session.updated' })).toBe(false);
    expect(isEventPermitted(supportOnly, { eventType: 'supportCase.created' })).toBe(true);
    expect(isEventPermitted(['sessions:write'], { eventType: 'session.updated' })).toBe(true);
    // A payload that is not an object or names no type reaches no client.
    expect(isEventPermitted(supportOnly, undefined)).toBe(false);
    expect(isEventPermitted(['*'], 'text')).toBe(false);
    expect(isEventPermitted(['sessions:read'], { sessionId: 's1' })).toBe(false);
  });
});

describe('isEventVisible', () => {
  it('shows every event, parsed or not, to an all-site client', () => {
    expect(isEventVisible(null, { eventType: 'ai.x' })).toBe(true);
    expect(isEventVisible(null, undefined)).toBe(true);
  });

  it('shows a site-restricted client its own sites only', () => {
    expect(isEventVisible(['sit_a'], { eventType: 'station.status', siteId: 'sit_a' })).toBe(true);
    expect(isEventVisible(['sit_a'], { eventType: 'station.status', siteId: 'sit_b' })).toBe(false);
    expect(isEventVisible([], { eventType: 'station.status', siteId: 'sit_a' })).toBe(false);
  });

  it('hides siteless events from a site-restricted client unless reviewed as global', () => {
    expect(isEventVisible(['sit_a'], { eventType: 'station.status', stationId: 'sta_1' })).toBe(
      false,
    );
    expect(isEventVisible(['sit_a'], { eventType: 'access.log' })).toBe(false);
    expect(isEventVisible(['sit_a'], { type: 'TransactionStarted', sessionId: 's' })).toBe(false);
    expect(isEventVisible(['sit_a'], 'not an object')).toBe(false);
    for (const type of SITELESS_EVENT_TYPES) {
      expect(isEventVisible(['sit_a'], { eventType: type })).toBe(true);
      expect(isEventVisible(['sit_a'], { eventType: type, stationId: 'sta_1' })).toBe(false);
      expect(isEventVisible(['sit_a'], { eventType: type, sessionId: 'ses_1' })).toBe(false);
    }
  });

  it('scopes station-less support case events by the sites of their linked sessions', () => {
    for (const eventType of [
      'supportCase.created',
      'supportCase.updated',
      'supportCase.newMessage',
    ]) {
      expect(SITELESS_EVENT_TYPES.has(eventType)).toBe(false);
      const base = { eventType, caseId: 'cas_1', stationId: null, siteId: null };
      expect(isEventVisible(['sit_a', 'sit_b'], { ...base, caseSiteIds: ['sit_a', 'sit_b'] })).toBe(
        true,
      );
      // One session at another site, no linked session, or an unsited one.
      expect(isEventVisible(['sit_a'], { ...base, caseSiteIds: ['sit_a', 'sit_b'] })).toBe(false);
      expect(isEventVisible(['sit_a'], { ...base, caseSiteIds: [] })).toBe(false);
      expect(isEventVisible(['sit_a'], { ...base, caseSiteIds: null })).toBe(false);
      expect(isEventVisible(['sit_a'], base)).toBe(false);
      expect(isEventVisible(null, { ...base, caseSiteIds: null })).toBe(true);
      // A case at a station follows the station's site.
      expect(isEventVisible(['sit_a'], { ...base, stationId: 'sta_1', siteId: 'sit_a' })).toBe(
        true,
      );
      expect(
        isEventVisible(['sit_a'], { ...base, stationId: 'sta_1', caseSiteIds: ['sit_a'] }),
      ).toBe(false);
    }
  });
});

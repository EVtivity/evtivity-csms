// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const initMock = vi.fn();

vi.mock('@sentry/node', () => ({
  init: (...args: unknown[]) => initMock(...args),
}));

async function freshInitSentry(): Promise<(typeof import('../sentry.js'))['initSentry']> {
  vi.resetModules();
  const mod = await import('../sentry.js');
  return mod.initSentry;
}

describe('initSentry', () => {
  beforeEach(() => {
    initMock.mockClear();
  });

  it('calls Sentry.init with the expected config when enabled and a DSN is set', async () => {
    const initSentry = await freshInitSentry();
    initSentry('api-service', {
      enabled: true,
      dsn: 'https://abc@o123.ingest.sentry.io/456',
      environment: 'production',
    });

    expect(initMock).toHaveBeenCalledTimes(1);
    expect(initMock).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: 'https://abc@o123.ingest.sentry.io/456',
        environment: 'production',
        serverName: 'api-service',
        tracesSampleRate: 0.1,
      }),
    );
  });

  it('collects no personal data, headers, cookies, bodies, query strings or local variables', async () => {
    const initSentry = await freshInitSentry();
    initSentry('api-service', {
      enabled: true,
      dsn: 'https://abc@o123.ingest.sentry.io/456',
      environment: 'production',
    });
    const options = initMock.mock.calls[0]?.[0] as Record<string, unknown>;
    // dataCollection replaces the deprecated sendDefaultPii (Sentry 10.5x).
    expect(options['sendDefaultPii']).toBeUndefined();
    expect(options['dataCollection']).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      stackFrameVariables: false,
    });
    expect(typeof options['beforeSend']).toBe('function');
    expect(typeof options['beforeSendTransaction']).toBe('function');
    expect(typeof options['beforeBreadcrumb']).toBe('function');
  });

  it('skips init when disabled even if a DSN is present', async () => {
    const initSentry = await freshInitSentry();
    initSentry('api-service', {
      enabled: false,
      dsn: 'https://abc@o123.ingest.sentry.io/456',
      environment: 'production',
    });

    expect(initMock).not.toHaveBeenCalled();
  });

  it('skips init when the DSN is an empty string even if enabled', async () => {
    const initSentry = await freshInitSentry();
    initSentry('ocpp-service', {
      enabled: true,
      dsn: '',
      environment: 'staging',
    });

    expect(initMock).not.toHaveBeenCalled();
  });

  it('only initializes once across repeated calls', async () => {
    const initSentry = await freshInitSentry();
    const config = {
      enabled: true,
      dsn: 'https://abc@o123.ingest.sentry.io/456',
      environment: 'production',
    };

    initSentry('api-service', config);
    initSentry('api-service', config);
    initSentry('another-service', config);

    expect(initMock).toHaveBeenCalledTimes(1);
  });

  it('does not initialize on a later call once a disabled call has guarded nothing', async () => {
    const initSentry = await freshInitSentry();

    // First call is disabled: must not set the initialized flag, so a later
    // enabled call still initializes.
    initSentry('svc', { enabled: false, dsn: '', environment: 'dev' });
    expect(initMock).not.toHaveBeenCalled();

    initSentry('svc', {
      enabled: true,
      dsn: 'https://abc@o123.ingest.sentry.io/456',
      environment: 'dev',
    });
    expect(initMock).toHaveBeenCalledTimes(1);
  });
});

describe('scrubSentryEvent', () => {
  it('drops cookies, headers, bodies, query strings and the user address', async () => {
    const { scrubSentryEvent } = await import('../sentry.js');
    const event = scrubSentryEvent({
      request: {
        url: 'https://api.example.com/v1/portal/auth/verify-email?token=secret-token',
        method: 'POST',
        cookies: { csms_token: 'jwt' },
        headers: { authorization: 'Bearer jwt', cookie: 'csms_token=jwt' },
        query_string: 'token=secret-token',
        data: { password: 'hunter2' },
      },
      user: { id: 'usr_1', ip_address: '203.0.113.9', email: 'a@example.com' },
      breadcrumbs: [
        { category: 'http', data: { url: 'https://hooks.example.com/x?sig=abc', method: 'POST' } },
      ],
    });
    expect(event.request).toEqual({
      url: 'https://api.example.com/v1/portal/auth/verify-email',
      method: 'POST',
    });
    expect(event.user).toEqual({ id: 'usr_1' });
    expect(event.breadcrumbs[0]?.data).toEqual({
      url: 'https://hooks.example.com/x',
      method: 'POST',
    });
    expect(JSON.stringify(event)).not.toMatch(/secret-token|hunter2|jwt|abc|203\.0\.113/);
  });

  it('drops the token of a guest session link from every path', async () => {
    const { scrubSentryEvent } = await import('../sentry.js');
    const token = '0123456789abcdef0123';
    const path = `/v1/portal/guest/status/${token}`;
    const event = scrubSentryEvent({
      transaction: `GET ${path}`,
      request: { url: `https://api.example.com${path}` },
      contexts: {
        trace: {
          trace_id: 't',
          span_id: 's',
          data: { 'http.target': path, 'http.status_code': 500 },
        },
      },
      spans: [
        {
          span_id: 's',
          trace_id: 't',
          start_timestamp: 0,
          description: `GET ${path}`,
          data: { 'url.full': `https://api.example.com${path}` },
        },
      ],
      breadcrumbs: [{ category: 'http', data: { url: path } }],
    });
    expect(JSON.stringify(event)).not.toContain(token);
    expect(event.contexts.trace.data).toEqual({
      'http.target': '/v1/portal/guest/status/:token',
      'http.status_code': 500,
    });
  });

  it('keeps the query, the fragment and the client IP address out of the whole event', async () => {
    const { scrubSentryEvent } = await import('../sentry.js');
    const path = '/v1/portal/auth/fleet-invitation?token=SECRET#SECRET';
    const url = `https://api.example.com${path}`;
    const attributes = {
      'http.url': url,
      'url.full': url,
      'http.target': path,
      url,
      'http.query': 'token=SECRET',
      'url.query': '?token=SECRET',
      'http.fragment': 'SECRET',
      'url.fragment': '#SECRET',
      'client.address': '203.0.113.9',
      'http.client_ip': '203.0.113.9',
      'net.peer.ip': '203.0.113.9',
      'net.sock.peer.addr': '203.0.113.9',
      'network.peer.address': '203.0.113.9',
      'user.ip_address': '203.0.113.9',
      'http.method': 'GET',
      'http.status_code': 200,
    };
    const span = { span_id: 's', trace_id: 't', start_timestamp: 0 };
    const event = scrubSentryEvent({
      transaction: `GET ${path}`,
      request: { url, method: 'GET', query_string: 'token=SECRET' },
      contexts: { trace: { trace_id: 't', span_id: 's', data: { ...attributes } } },
      spans: [
        { ...span, description: `GET ${url}`, data: { ...attributes } },
        { ...span, description: 'SELECT a FROM b WHERE c = ? AND d = ?', data: {} },
      ],
      breadcrumbs: [{ category: 'http', message: `GET ${url}`, data: { ...attributes } }],
    });
    expect(JSON.stringify(event)).not.toMatch(/SECRET|203\.0\.113/);
    const clean = 'https://api.example.com/v1/portal/auth/fleet-invitation';
    expect(event.contexts.trace.data).toEqual({
      'http.url': clean,
      'url.full': clean,
      'http.target': '/v1/portal/auth/fleet-invitation',
      url: clean,
      'http.method': 'GET',
      'http.status_code': 200,
    });
    // A placeholder of a database query is no web address.
    expect(event.spans[1]?.description).toBe('SELECT a FROM b WHERE c = ? AND d = ?');
  });

  // Work that grows with the square of the length needs billions of steps here and runs into
  // the time limit of the test runner; work in line with the length is done at once.
  it.each([
    ['slashes', '/'.repeat(100_000)],
    ['slashes and hexadecimal digits', '/abcdef0123456789abcdefx'.repeat(20_000)],
    ['one long hexadecimal segment', `/${'a'.repeat(400_000)}x`],
  ])('reads a long address of %s in one pass', async (_name, long) => {
    const { scrubSentryEvent } = await import('../sentry.js');
    const event = scrubSentryEvent({ request: { url: `https://a.example${long}` } });
    expect(event.request).toEqual({ url: `https://a.example${long}` });
  });

  it('sends no value of a failed query, and no secret in any text of the event', async () => {
    const { scrubSentryEvent } = await import('../sentry.js');
    const failed = new DrizzleQueryError(
      'select "id" from "drivers" where "email" = $1',
      ['SECRET@example.com', '04SECRET\nSECRET', '203.0.113.9'],
      new Error('connection lost'),
    );
    expect(failed.message).toContain('SECRET');
    const link = 'https://api.example.com/x?token=SECRET';
    const event = scrubSentryEvent({
      message: failed.message,
      logentry: { message: `Refused ${link}`, params: ['SECRET'] },
      exception: {
        values: [
          {
            type: 'DrizzleQueryError',
            value: failed.message,
            mechanism: { type: 'x', data: { link } },
          },
          { type: 'Error', value: `GET ${link} failed` },
        ],
      },
      tags: { link },
      extra: { list: [link, { deep: [failed.message] }], count: 3, none: null },
      contexts: { custom: { value: link }, more: { list: [link] } },
      breadcrumbs: [{ message: failed.message, data: { arguments: [link, failed.message] } }],
      fingerprint: [link],
    });
    expect(JSON.stringify(event)).not.toMatch(/SECRET|203\.0\.113/);
    expect(event.exception.values[0]?.value).toBe(
      'Failed query: select "id" from "drivers" where "email" = $1\nparams: [removed]',
    );
    expect(event.exception.values[1]?.value).toBe('GET https://api.example.com/x failed');
    expect(event.extra).toMatchObject({ count: 3, none: null });
  });
});

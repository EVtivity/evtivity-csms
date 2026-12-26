// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { initSentry } from '../sentry.js';

/** Every envelope the real SDK hands to its transport, as the text that would leave the process. */
const sent: string[] = [];

vi.mock('@sentry/node', async (importOriginal) => {
  const real = await importOriginal<typeof import('@sentry/node')>();
  return {
    ...real,
    init: (options: Parameters<typeof real.init>[0]) =>
      real.init({
        ...options,
        // Every request is traced here; one in ten is in production.
        tracesSampleRate: 1,
        transport: () => ({
          send: (envelope) => {
            sent.push(JSON.stringify(envelope));
            return Promise.resolve({});
          },
          flush: () => Promise.resolve(true),
        }),
      }),
  };
});

// Joined here: Sentry sends the source lines around a stack frame, and this file must not match.
const TOKEN = ['0123456789', 'abcdef0123'].join('');
const SECRET = ['top', 'secret'].join('-');
const LINK = `/v1/portal/guest/status/${TOKEN}?token=${SECRET}`;

describe('what the Sentry SDK sends', () => {
  let server: Server;

  beforeAll(async () => {
    initSentry('api-service', {
      enabled: true,
      dsn: 'https://abc@o123.ingest.sentry.io/456',
      environment: 'test',
    });
    server = createServer((_request, response) => response.end('ok'));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
    await Sentry.close();
  });

  it('holds no query, path token, header or cookie in a trace or an error', async () => {
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${String(port)}${LINK}`;
    const span = {
      name: `GET ${LINK}`,
      op: 'http.server',
      // As the SDK names a request it knows no route of.
      attributes: { [Sentry.SEMANTIC_ATTRIBUTE_SENTRY_SOURCE]: 'url' as const },
    };
    await Sentry.startSpan(span, async () => {
      await new Promise<void>((done, fail) => {
        get(
          url,
          { headers: { cookie: `csms_token=${SECRET}`, authorization: SECRET } },
          (reply) => {
            reply.resume();
            reply.on('end', done);
          },
        ).on('error', fail);
      });
      Sentry.captureException(new Error(`request to ${url} failed`));
    });
    await Sentry.flush(2000);

    const all = sent.join('\n');
    // The trace goes out as one transaction: the hook that cleans it sees no single spans.
    expect(all).toContain('"type":"transaction"');
    expect(all).not.toContain('"type":"span"');
    expect(all).toContain('/v1/portal/guest/status/:token');
    expect(all).toContain('"type":"event"');
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(TOKEN);
  });
});

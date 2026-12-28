// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  frameworkClientError,
  issueFieldErrors,
  sendRouteNotFound,
} from '../lib/framework-error.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

// The framework branch of the app.ts error handler and its not-found handler.
async function build(): Promise<FastifyInstance> {
  const instance = Fastify({ bodyLimit: 32 });
  instance.setErrorHandler((error: unknown, _request, reply) => {
    const client = frameworkClientError(error);
    if (client != null) {
      void reply.status(client.status).send(client.body);
      return;
    }
    void reply.status(500).send({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
  });
  instance.setNotFoundHandler(sendRouteNotFound);
  instance.post(
    '/body',
    {
      schema: {
        body: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      },
    },
    () => ({ ok: true }),
  );
  instance.get('/denied', () => {
    throw Object.assign(new Error('No Authorization was found in request.headers'), {
      statusCode: 401,
      code: 'FST_JWT_NO_AUTHORIZATION_IN_HEADER',
    });
  });
  instance.get('/provider', () => {
    throw Object.assign(new Error('Invalid API Key provided'), {
      statusCode: 401,
      code: 'api_key_expired',
    });
  });
  instance.get('/limited', () => {
    throw Object.assign(new Error('Rate limit exceeded'), { statusCode: 429 });
  });
  await instance.ready();
  app = instance;
  return instance;
}

describe('framework error codes', () => {
  it('codes a schema failure VALIDATION_ERROR with the field details', async () => {
    const res = await (await build()).inject({ method: 'POST', url: '/body', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { name: "must have required property 'name'" },
    });
  });

  it('names the fields of Zod issues, the first message per field', () => {
    expect(
      issueFieldErrors([
        { path: ['slots', 0, 'from'], message: 'After the end' },
        { path: ['email'], message: 'first' },
        { path: ['email'], message: 'second' },
        { path: [], message: 'the whole body' },
        null,
      ]),
    ).toEqual({ 'slots/0/from': 'After the end', email: 'first' });
    expect(issueFieldErrors({ field: 'name' })).toBeNull();
    expect(issueFieldErrors([])).toBeNull();
  });

  it('codes 401, 404, 413, 415 and 429 by status', async () => {
    const server = await build();
    const denied = await server.inject({ method: 'GET', url: '/denied' });
    expect([denied.statusCode, denied.json<{ code: string }>().code]).toEqual([
      401,
      'UNAUTHORIZED',
    ]);

    const missing = await server.inject({ method: 'GET', url: '/nowhere' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'Not found', code: 'NOT_FOUND' });

    const large = await server.inject({
      method: 'POST',
      url: '/body',
      payload: { name: 'x'.repeat(100) },
    });
    expect([large.statusCode, large.json<{ code: string }>().code]).toEqual([
      413,
      'PAYLOAD_TOO_LARGE',
    ]);

    const media = await server.inject({
      method: 'POST',
      url: '/body',
      headers: { 'content-type': 'text/xml' },
      payload: '<a/>',
    });
    expect([media.statusCode, media.json<{ code: string }>().code]).toEqual([
      415,
      'UNSUPPORTED_MEDIA_TYPE',
    ]);

    const limited = await server.inject({ method: 'GET', url: '/limited' });
    expect([limited.statusCode, limited.json<{ code: string }>().code]).toEqual([
      429,
      'RATE_LIMITED',
    ]);
  });

  it('gives the 401 of another service not as the end of the session', async () => {
    const res = await (await build()).inject({ method: 'GET', url: '/provider' });
    expect([res.statusCode, res.json<{ code: string }>().code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(frameworkClientError(Object.assign(new Error('no'), { statusCode: 401 }))).toBeNull();
    const signature = { statusCode: 401, code: 'FAST_JWT_MISSING_SIGNATURE' };
    expect(frameworkClientError(Object.assign(new Error('no'), signature))?.status).toBe(401);
  });

  it('leaves server errors to the caller', () => {
    expect(frameworkClientError(Object.assign(new Error('boom'), { statusCode: 503 }))).toBeNull();
    expect(frameworkClientError(new Error('boom'))).toBeNull();
  });
});

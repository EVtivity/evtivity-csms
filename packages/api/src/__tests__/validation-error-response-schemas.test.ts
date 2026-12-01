// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance, RouteOptions } from 'fastify';

// Every route the app registers, with its schema, captured as Fastify adds it.
const captured = vi.hoisted(() => [] as Array<{ method: string; url: string; schema: unknown }>);

// The defaults the OpenAPI generator sets so the app builds without a running stack.
vi.hoisted(() => {
  process.env['OCPP_PORT'] ??= '3003';
});

vi.mock('fastify', async (importOriginal) => {
  const mod = await importOriginal<{ default: (opts?: unknown) => FastifyInstance }>();
  const original = mod.default;
  const wrapped = Object.assign((opts?: unknown): FastifyInstance => {
    const instance = original(opts);
    instance.addHook('onRoute', (route: RouteOptions) => {
      captured.push({
        method: Array.isArray(route.method) ? route.method.join(',') : route.method,
        url: route.url,
        schema: route.schema,
      });
    });
    return instance;
  }, original);
  return { ...mod, default: wrapped, fastify: wrapped };
});

// The replies the API error handler sends at 400 for a request it refused:
// a schema failure (details by field), a zod refusal (no details) and a
// ValidationError that names its field.
const VALIDATION_REPLIES: Record<string, unknown>[] = [
  {
    error: 'body/name must be string',
    code: 'VALIDATION_ERROR',
    details: { name: 'must be string' },
  },
  { error: 'Required', code: 'VALIDATION_ERROR' },
  { error: 'Invalid IP address', code: 'VALIDATION_ERROR', field: 'ipAddress' },
];

let app: FastifyInstance | undefined;
let Fastify: (opts?: unknown) => FastifyInstance;

beforeAll(async () => {
  Fastify = (await import('fastify')).default as unknown as typeof Fastify;
  const { buildApp } = await import('../app.js');
  const built = await buildApp({ logger: false });
  await built.ready();
  app = built;
}, 60_000);

afterAll(async () => {
  await app?.close();
});

interface BadRequestRoute {
  route: string;
  schema: unknown;
}

function badRequestRoutes(): BadRequestRoute[] {
  const out: BadRequestRoute[] = [];
  for (const { method, url, schema } of captured) {
    if (method === 'HEAD') continue;
    const response = (schema as { response?: Record<string, unknown> } | undefined)?.response;
    const badRequest = response?.['400'] ?? response?.['4xx'];
    if (badRequest == null) continue;
    out.push({ route: `${method} ${url}`, schema: badRequest });
  }
  return out;
}

/**
 * Sends each validation reply through the route's own 400 serializer and
 * names the routes where it fails (a 500) or comes out changed.
 */
async function refusedValidationReplies(routes: BadRequestRoute[]): Promise<string[]> {
  const probe = Fastify({ logger: false });
  const problems: string[] = [];
  probe.setErrorHandler((error: unknown, request, reply) => {
    problems.push(`${request.headers['x-route'] as string}: ${(error as Error).message}`);
    void reply.status(500).send('serialization failed');
  });
  routes.forEach(({ schema }, i) => {
    probe.post(
      `/probe/${String(i)}`,
      { schema: { response: { 400: schema } } },
      (request, reply) => {
        const index = Number(request.headers['x-reply']);
        void reply.status(400).send(VALIDATION_REPLIES[index]);
      },
    );
  });
  await probe.ready();
  for (const [i, { route }] of routes.entries()) {
    for (const [index, body] of VALIDATION_REPLIES.entries()) {
      const res = await probe.inject({
        method: 'POST',
        url: `/probe/${String(i)}`,
        headers: { 'x-route': route, 'x-reply': String(index) },
      });
      if (res.statusCode !== 400) {
        problems.push(`${route}: reply ${String(index)} answered ${String(res.statusCode)}`);
      } else if (JSON.stringify(res.json()) !== JSON.stringify(body)) {
        problems.push(`${route}: reply ${String(index)} serialized as ${res.body}`);
      }
    }
  }
  await probe.close();
  return [...new Set(problems)];
}

describe('400 response schemas accept the validation error reply', () => {
  it('finds the registered routes with a 400 response schema', () => {
    expect(badRequestRoutes().length).toBeGreaterThan(100);
  });

  it('serializes VALIDATION_ERROR unchanged on every route', async () => {
    expect(await refusedValidationReplies(badRequestRoutes())).toEqual([]);
  }, 60_000);

  it('fails on a 400 schema whose own details are required', async () => {
    const { errorWith } = await import('../lib/response-schemas.js');
    const { z } = await import('zod');
    const strict = errorWith('Refused', ['LOAD_MIN_POWER_DC_ONLY'], {
      details: z.object({ minPowerKw: z.number() }),
    });
    const problems = await refusedValidationReplies([{ route: 'POST /strict', schema: strict }]);
    expect(problems.length).toBeGreaterThan(0);
  });
});

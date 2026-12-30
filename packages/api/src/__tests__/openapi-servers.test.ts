// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, afterAll } from 'vitest';
import Fastify from 'fastify';
import { z } from 'zod';
import { OPTIONAL_BODY, zodSchema } from '../lib/zod-schema.js';
import { registerOpenApi } from '../plugins/openapi.js';

describe('OpenAPI servers', () => {
  const app = Fastify({ logger: false });

  afterAll(async () => {
    await app.close();
  });

  it('lists the production server first and the Docker Compose API port as the local server', async () => {
    await registerOpenApi(app);
    const schema = {
      summary: 'Remove a thing',
      [OPTIONAL_BODY]: zodSchema(z.object({ reason: z.string().optional() })),
    };
    app.delete('/things/:id', { schema }, () => ({ done: true }));
    await app.ready();
    const { servers = [] } = app.swagger() as { servers?: { url: string }[] };
    const urls = servers.map((s) => s.url);

    expect(urls[0]).toBe('https://api.{tenantId}.evtivity.com');
    expect(urls).toContain('http://localhost:7102');
    expect(urls).not.toContain('http://localhost:3001');
  });

  it('publishes a body the client may leave out, and accepts a request without it', async () => {
    const { paths } = app.swagger() as {
      paths: Record<string, { delete?: Record<string, unknown> }>;
    };
    const operation = paths['/things/{id}']?.delete;
    expect(operation?.['requestBody']).toMatchObject({
      required: false,
      content: { 'application/json': { schema: { properties: { reason: { type: 'string' } } } } },
    });
    expect(operation).not.toHaveProperty(OPTIONAL_BODY);
    expect((await app.inject({ method: 'DELETE', url: '/things/1' })).statusCode).toBe(200);
  });
});

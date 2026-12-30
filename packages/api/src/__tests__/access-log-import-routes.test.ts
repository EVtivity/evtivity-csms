// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { redactAccessLogBody } from '../lib/access-log-redaction.js';

// The defaults the OpenAPI generator sets so the app builds without a running stack.
vi.hoisted(() => {
  process.env['OCPP_PORT'] ??= '3003';
});

type Properties = Record<string, { type?: string | string[] }>;
interface Operation {
  requestBody?: { content?: Record<string, { schema?: { properties?: Properties } }> };
}

let app: FastifyInstance | undefined;
let imports: Array<{ route: string; properties: Properties }> = [];

beforeAll(async () => {
  const { buildApp } = await import('../app.js');
  app = await buildApp({ logger: false });
  await app.ready();
  const paths = (app.swagger() as { paths?: Record<string, Record<string, Operation>> }).paths;
  imports = Object.entries(paths ?? {})
    .filter(([path]) => /import/i.test(path))
    .flatMap(([path, methods]) =>
      Object.values(methods).map(({ requestBody }) => ({
        route: path.replace(/\{(\w+)\}/g, ':$1'),
        properties: requestBody?.content?.['application/json']?.schema?.properties ?? {},
      })),
    )
    .filter(({ properties }) => Object.keys(properties).length > 0);
}, 60_000);

afterAll(async () => {
  await app?.close();
});

describe('the access log of an import', () => {
  it('reads the imports of the API', () => {
    expect(imports.map(({ route }) => route)).toEqual(
      expect.arrayContaining([
        '/v1/sites/import',
        '/v1/sims/import',
        '/v1/tokens/import',
        '/v1/fleets/:id/cards/import',
        '/v1/fleets/:id/departures/import',
      ]),
    );
  });

  it('never keeps what a file holds, for every route with import in its path', () => {
    for (const { route, properties } of imports) {
      const body = Object.fromEntries(
        Object.entries(properties).map(([name, { type }]) => {
          if (type === 'array') return [name, [{ value: 'FROM-THE-FILE' }]];
          return [name, type === 'boolean' ? true : 'FROM-THE-FILE'];
        }),
      );
      // A new import sends its file as `rows` or `csv`, else `sizeOfImport` learns its field.
      expect(JSON.stringify(redactAccessLogBody(route, body)), route).not.toContain(
        'FROM-THE-FILE',
      );
    }
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { AI_OPERATIONS, AI_TOOL_CATALOG } from '../services/ai/tools/catalog.js';
import {
  openApiOperations,
  policyCoverageProblems,
  responseFieldNames,
} from '../services/ai/tools/catalog-checks.js';
import { AI_TOOL_POLICY } from '../services/ai/tools/policy.js';
import type { AiCatalogOperation } from '../services/ai/tools/catalog-types.js';

// The defaults the OpenAPI generator sets so the app builds without a running stack.
vi.hoisted(() => {
  process.env['OCPP_PORT'] ??= '3003';
});

// The committed catalog can go stale between codegen
// runs, so the policy gate also runs against the routes the app registers.
let app: FastifyInstance | undefined;
let live: AiCatalogOperation[] = [];
type Spec = {
  paths: Record<
    string,
    Record<string, { operationId?: string } & Parameters<typeof responseFieldNames>[0]>
  >;
};
let spec: Spec = { paths: {} };

beforeAll(async () => {
  const { buildApp } = await import('../app.js');
  const built = await buildApp({ logger: false });
  await built.ready();
  app = built;
  spec = built.swagger() as Spec;
  live = openApiOperations(spec);
}, 60_000);

afterAll(async () => {
  await app?.close();
});

describe('AI tool policy against the live OpenAPI spec', () => {
  it('gives every registered operation a policy entry and every entry an operation', () => {
    expect(live.length).toBeGreaterThan(700);
    expect(policyCoverageProblems(live, AI_TOOL_POLICY)).toEqual([]);
  });

  it('matches the committed AI catalog (run npm run codegen:ai-tools -w @evtivity/api)', () => {
    const key = (o: AiCatalogOperation): string => `${o.method} ${o.path} ${o.operationId}`;
    expect(AI_OPERATIONS.map(key)).toEqual(live.map(key));
  });

  // The secret check of the policy reads these names: a field added to a reply must reach it.
  it('names the fields every tool replies with today (run the same codegen)', () => {
    const stale = AI_TOOL_CATALOG.filter((tool) => {
      const op = spec.paths[tool.pathTemplate]?.[tool.method.toLowerCase()];
      return op == null || responseFieldNames(op).join() !== tool.responseFields.join();
    }).map((tool) => tool.operationId);
    expect(stale).toEqual([]);
  });
});

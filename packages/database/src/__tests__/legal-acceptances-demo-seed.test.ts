// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

// seedDemoDriverLegalAcceptances answers version 1 for the demo drivers only. A
// driver the demo seed did not create (the simulator test driver the dev seed
// adds, a registered or operator-created driver) gets no row, so a reseed on a
// seeded demo adds no rows. The insert
// is one statement per document; this test renders it and checks its driver
// filter. Integration 210 runs it against the database.

const firsts = [
  { documentId: 'ldc_000000000001', id: 'ldv_terms1', requirement: 'accept' },
  { documentId: 'ldc_000000000002', id: 'ldv_privacy1', requirement: 'acknowledge' },
];
const executed: SQL[] = [];
const execute = vi.fn(async (query: SQL) => {
  executed.push(query);
  return [];
});
function selectChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  chain['from'] = vi.fn(() => chain);
  chain['innerJoin'] = vi.fn(() => chain);
  chain['where'] = vi.fn(() => Promise.resolve(firsts));
  return chain;
}
vi.mock('../config.js', () => ({ db: { select: vi.fn(() => selectChain()), execute } }));

const { seedDemoDriverLegalAcceptances } = await import('../lib/legal-acceptances.js');
const { DEMO_DRIVER_EMAIL_SQL } = await import('../seed-demo-avatars.js');

const dialect = new PgDialect();
function rendered(query: SQL): string {
  return dialect.sqlToQuery(query).sql.replace(/\s+/g, ' ');
}

describe('seedDemoDriverLegalAcceptances', () => {
  beforeEach(() => {
    executed.length = 0;
    execute.mockClear();
  });

  it('inserts for each version 1 only drivers on the demo email domains', async () => {
    await seedDemoDriverLegalAcceptances();
    expect(executed).toHaveLength(firsts.length);
    const demoFilter = DEMO_DRIVER_EMAIL_SQL.replaceAll('email', 'd."email"');
    for (const query of executed) {
      const text = rendered(query);
      expect(text).toContain(`AND ${demoFilter}`);
      expect(text).toContain('d."email" IS NOT NULL');
    }
  });

  it('never answers for a simulator-only driver such as the simulator test driver', async () => {
    await seedDemoDriverLegalAcceptances();
    for (const query of executed) {
      expect(rendered(query)).toContain('d."simulator_only" = false');
    }
  });

  it('keeps the OCTT conformance driver out through the demo filter', () => {
    expect(DEMO_DRIVER_EMAIL_SQL).toContain("<> 'octt-test@evtivity.local'");
  });
});

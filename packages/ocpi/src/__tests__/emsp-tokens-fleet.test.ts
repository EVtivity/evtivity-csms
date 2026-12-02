// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { SQL } from 'drizzle-orm';

// Fleet RFID cards never charge on partner networks: every Tokens pull and
// push serves them as not active (valid = false), whoever holds them. These
// tests render the select list the services send, so the rule is checked on
// the SQL itself; the integration file 95-emsp-token-tombstones runs it
// against a database.

const h = vi.hoisted(() => ({
  fields: [] as Array<Record<string, unknown>>,
  results: [] as unknown[][],
}));

function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'orderBy', 'unionAll', 'limit', 'offset']) {
    chain[m] = vi.fn(() => chain);
  }
  chain['as'] = vi.fn(() => chain);
  chain['then'] = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(h.results.shift() ?? []).then(resolve);
  return chain;
}

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  db: {
    select: vi.fn((fields: Record<string, unknown>) => {
      h.fields.push(fields);
      return makeChain();
    }),
  },
}));

const { listEmspTokens, loadEmspTokens } = await import('../services/emsp-tokens.js');

const dialect = new PgDialect();

function render(value: unknown): string {
  // A select field is a SQL chunk, or a SQL.Aliased (`.as(...)`) that wraps one.
  const chunk = value instanceof SQL.Aliased ? value.sql : (value as SQL);
  return dialect.sqlToQuery(chunk).sql.replace(/\s+/g, ' ');
}

const FLEET_INVALID =
  '("driver_tokens"."is_active" AND NOT ("driver_tokens"."fleet_id" IS NOT NULL))';

describe('eMSP tokens: fleet RFID cards are never valid at partners', () => {
  beforeEach(() => {
    h.fields.length = 0;
    h.results.length = 0;
  });

  it('the Tokens pull serves every live token as active only when it has no fleet', async () => {
    h.results.push([], [{ count: 0 }], [{ count: 0 }]);
    await listEmspTokens({ offset: 0, limit: 10, dateFrom: null, dateTo: null });
    // The live select is the first with a tombstone column (the tombstone subquery selects `one`).
    const [live, dead] = h.fields.filter((f) => 'tombstone' in f);
    expect(live).toBeDefined();
    expect(render(dead?.['isActive'])).toBe('false');
    // The condition names fleet_id only: a card held by a member is invalid too.
    expect(render(live?.['isActive'])).toContain(FLEET_INVALID);
    expect(render(live?.['isActive'])).not.toContain('driver_id');
  });

  it('a push loads every token as active only when it has no fleet', async () => {
    h.results.push([
      {
        idToken: 'FLEET-1',
        tokenType: 'ISO14443',
        isActive: false,
        expiresAt: null,
        revokedAt: null,
        updatedAt: new Date('2026-12-01T00:00:00Z'),
      },
    ]);
    const rows = await loadEmspTokens(['dtk_1']);
    expect(render(h.fields[0]?.['isActive'])).toBe(FLEET_INVALID);
    expect(rows).toEqual([expect.objectContaining({ idToken: 'FLEET-1', isActive: false })]);
    expect(rows[0]?.tombstone).toBe(false);
  });

  it('loads nothing for no ids', async () => {
    expect(await loadEmspTokens([])).toEqual([]);
    expect(h.fields).toHaveLength(0);
  });
});

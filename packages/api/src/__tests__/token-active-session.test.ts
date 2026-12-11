// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const { queue, wheres } = vi.hoisted(() => ({
  queue: [] as unknown[][],
  wheres: [] as unknown[],
}));

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const chain: Record<string, unknown> = {};
  chain['from'] = () => chain;
  chain['where'] = (w: unknown) => {
    wheres.push(w);
    const rows = queue.shift() ?? [];
    const result = Promise.resolve(rows);
    return Object.assign(result, { limit: () => result });
  };
  return { ...actual, db: { select: vi.fn(() => chain) } };
});

import { tokenHasActiveSession } from '../lib/token-active-session.js';

const dialect = new PgDialect();
function rendered(i: number): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(wheres[i] as SQL);
}

function card(id: string, idToken: string, tokenType = 'ISO14443') {
  return { id, idToken, tokenType };
}

describe('tokenHasActiveSession', () => {
  beforeEach(() => {
    queue.length = 0;
    wheres.length = 0;
  });

  it('is true when a matched card has an active session', async () => {
    queue.push([card('dtk_1', 'TAG')], [{ id: 'ses_1' }]);
    expect(await tokenHasActiveSession('TAG', 'ISO14443', null)).toBe(true);
    const session = rendered(1);
    expect(session.sql).toContain('"charging_sessions"."status" = $');
    expect(session.params).toContain('active');
    expect(session.params).toContain('dtk_1');
  });

  it('is false when the matched card has no active session', async () => {
    queue.push([card('dtk_1', 'TAG')], []);
    expect(await tokenHasActiveSession('TAG', null, null)).toBe(false);
  });

  it('is false without a reading of sessions when no card matches', async () => {
    queue.push([]);
    expect(await tokenHasActiveSession('UNKNOWN', null, null)).toBe(false);
    expect(wheres).toHaveLength(1);
  });

  it('matches by letter case and filters the type a 2.x station sends', async () => {
    queue.push([card('dtk_1', 'tag')], [{ id: 'ses_1' }]);
    expect(await tokenHasActiveSession('TAG', 'ISO14443', null)).toBe(true);
    const lookup = rendered(0);
    expect(lookup.sql).toContain('lower("driver_tokens"."id_token") = lower($');
    expect(lookup.sql).toContain('"driver_tokens"."token_type" = $');
    expect(lookup.params).toContain('ISO14443');
    expect(rendered(1).params).toContain('dtk_1');
  });

  it('prefers the exact spelling over a case variant', async () => {
    queue.push([card('dtk_exact', 'TAG'), card('dtk_case', 'tag')], [{ id: 'ses_1' }]);
    await tokenHasActiveSession('TAG', null, null);
    const params = rendered(1).params;
    expect(params).toContain('dtk_exact');
    expect(params).not.toContain('dtk_case');
  });

  // Security review Z-L2 of beta.23: a session at another site is never revealed.
  it("reads only the caller's sites for a site-restricted caller", async () => {
    queue.push([card('dtk_1', 'TAG')], []);
    expect(await tokenHasActiveSession('TAG', null, ['sit_a'])).toBe(false);
    const session = rendered(1);
    expect(session.sql).toContain('"charging_sessions"."site_id" in');
    expect(session.params).toContain('sit_a');
  });

  it('reads every site for an all-site caller', async () => {
    queue.push([card('dtk_1', 'TAG')], [{ id: 'ses_1' }]);
    expect(await tokenHasActiveSession('TAG', null, null)).toBe(true);
    expect(rendered(1).sql).not.toContain('"charging_sessions"."site_id"');
  });

  it('answers false without a read for a caller with no site', async () => {
    expect(await tokenHasActiveSession('TAG', null, [])).toBe(false);
    expect(wheres).toHaveLength(0);
  });

  it('matches nothing when two case variants and no exact spelling exist', async () => {
    queue.push([card('dtk_a', 'tag'), card('dtk_b', 'Tag')]);
    expect(await tokenHasActiveSession('TAG', null, null)).toBe(false);
    expect(wheres).toHaveLength(1);
  });
});

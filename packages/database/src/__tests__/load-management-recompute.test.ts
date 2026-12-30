// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';

const add = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@evtivity/lib/job-queues', () => ({ jobQueue: () => ({ add }) }));

const { addLoadManagementRecomputeJobs, requestLoadManagementRecompute } =
  await import('../lib/load-management-recompute.js');

interface Statement {
  text: string;
  values: unknown[];
}
const isFragment = (value: unknown): value is Statement =>
  value != null && typeof value === 'object' && 'text' in value;

/** Records each UPDATE; a fragment inside another statement is part of it. */
function recorder(sites: string[]): { sql: postgres.Sql; statements: Statement[] } {
  const statements: Statement[] = [];
  const sql = (strings: TemplateStringsArray, ...values: unknown[]): unknown => {
    const statement: Statement = {
      text: strings
        .map((part, i) => {
          const value = values[i];
          return part + (isFragment(value) ? value.text : '');
        })
        .join(''),
      values: values.flatMap((value) => (isFragment(value) ? value.values : [value])),
    };
    if (statement.text.includes('UPDATE')) statements.push(statement);
    return Object.assign(Promise.resolve(sites.map((site_id) => ({ site_id }))), statement);
  };
  return { sql: sql as unknown as postgres.Sql, statements };
}

beforeEach(() => {
  add.mockClear();
});

describe('load management recompute request', () => {
  it('asks for the site of many stations in one statement, and one job per site', async () => {
    const { sql, statements } = recorder(['sit_1']);
    const stationOcppIds = Array.from({ length: 100 }, (_, i) => `CS-${String(i)}`);
    expect(await requestLoadManagementRecompute(sql, { stationOcppIds }, 'status_changed')).toEqual(
      ['sit_1'],
    );
    expect(statements).toHaveLength(1);
    expect(statements[0]?.values).toEqual([stationOcppIds]);
    expect(statements[0]?.text).toMatch(/station_id = ANY\([\s\S]*circuit_id IS NOT NULL/);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]?.[1]).toEqual({ siteId: 'sit_1', trigger: 'status_changed' });
  });

  it('adds no job when no site takes part', async () => {
    await addLoadManagementRecomputeJobs([], 'status_changed');
    const { sql } = recorder([]);
    expect(await requestLoadManagementRecompute(sql, { stationOcppId: 'CS-1' }, 'x')).toEqual([]);
    expect(add).not.toHaveBeenCalled();
  });
});

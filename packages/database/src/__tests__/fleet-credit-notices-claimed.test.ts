// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';

const { getCompanyCurrency, getSystemTimezone } = vi.hoisted(() => ({
  getCompanyCurrency: vi.fn(),
  getSystemTimezone: vi.fn(),
}));
vi.mock('../lib/system-settings.js', () => ({ getCompanyCurrency, getSystemTimezone }));
vi.mock('../lib/fleet-billing.js', () => ({ resolveAccountBilling: vi.fn() }));

const { fleetCreditNoticesClaimed } = await import('../lib/fleet-credit-limit.js');

beforeEach(() => {
  getCompanyCurrency.mockResolvedValue('EUR');
  getSystemTimezone.mockResolvedValue('Europe/Berlin');
});

describe('fleetCreditNoticesClaimed', () => {
  function countSql(claimed: number): {
    sql: postgres.Sql;
    values: unknown[][];
    texts: string[];
  } {
    const values: unknown[][] = [];
    const texts: string[] = [];
    const fn = (strings: TemplateStringsArray, ...v: unknown[]): Promise<unknown[]> => {
      values.push(v);
      texts.push(strings.join('?'));
      expect(texts[0]).toContain('FROM fleet_credit_limit_notices');
      return Promise.resolve([{ claimed }]);
    };
    return { sql: fn as unknown as postgres.Sql, values, texts };
  }

  it('is true once both notices of the month are claimed', async () => {
    const { sql, values, texts } = countSql(2);
    expect(await fleetCreditNoticesClaimed(sql, 'flt_1')).toBe(true);
    expect(values[0]).toEqual(['flt_1', 'flt_1', 'Europe/Berlin']);
    // Only the claims for the limit of now: a changed limit notifies again.
    expect(texts[0]).toContain(
      'limit_cents = (SELECT credit_limit_cents FROM fleets WHERE id = ?)',
    );
  });

  it('is false while a notice of the month is unclaimed', async () => {
    expect(await fleetCreditNoticesClaimed(countSql(1).sql, 'flt_1')).toBe(false);
    expect(await fleetCreditNoticesClaimed(countSql(0).sql, 'flt_1')).toBe(false);
  });
});

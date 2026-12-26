// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';
import { chargedCostBreakdown } from '@evtivity/lib';

const priceSessionAtMock = vi.fn();
// Time and energy are judged there (session-judge.test.ts); integration v21 162
// holds that the answer is the stored cost.
const previewSessionMock = vi.fn();
const readBillableCentsMock = vi.fn();
vi.mock('@evtivity/database', () => ({
  priceSessionAt: priceSessionAtMock,
  previewSession: previewSessionMock,
  readBillableCents: readBillableCentsMock,
}));

const { finalTransactionCost, transactionCostAt, isUnbilledTimeoutEnd } =
  await import('../server/session-cost.js');

/** A tagged-template sql mock answering by the first matching query fragment. */
function makeSql(answers: Array<[string, Record<string, unknown>[]]>): postgres.Sql {
  const fn = (strings: TemplateStringsArray): Promise<Record<string, unknown>[]> => {
    const text = strings.join('?');
    const match = answers.find(([fragment]) => text.includes(fragment));
    return Promise.resolve(match?.[1] ?? []);
  };
  return fn as unknown as postgres.Sql;
}

/** Not the time the station gave. */
const judgedAt = new Date('2026-06-04T01:00:07Z');

const baseSession = {
  id: 'ses_1',
  tariff_id: 'trf_1',
  final_cost_cents: null,
};

beforeEach(() => {
  priceSessionAtMock.mockReset();
  previewSessionMock.mockReset();
  previewSessionMock.mockResolvedValue({ at: judgedAt, energyWh: 5000 });
  priceSessionAtMock.mockResolvedValue(chargedCostBreakdown(250, 0, 'net'));
});

describe('transactionCostAt', () => {
  const params = {
    stationId: 'CS-1',
    transactionId: 'tx-1',
    stationAt: new Date('2026-06-04T01:00:00Z'),
    arrival: { receivedAt: new Date('2026-06-04T01:00:07Z'), queued: false, floorAt: new Date(0) },
    readings: [{ stationAt: '2026-06-04T01:00:00Z', registerWh: 15000 }],
  };

  const active = makeSql([['FROM charging_sessions s', [{ ...baseSession, status: 'active' }]]]);

  it('prices the session at the judged time and energy', async () => {
    await expect(transactionCostAt(active, params)).resolves.toEqual({
      totalCostCents: 250,
    });
    expect(previewSessionMock).toHaveBeenCalledWith(active, {
      sessionId: 'ses_1',
      stationAt: params.stationAt,
      arrival: params.arrival,
      samples: [{ stationAt: new Date('2026-06-04T01:00:00Z'), registerWh: 15000 }],
    });
    expect(priceSessionAtMock).toHaveBeenCalledWith(active, 'ses_1', judgedAt, 5000);
  });

  it('answers at most what a money limit leaves', async () => {
    readBillableCentsMock.mockResolvedValueOnce(180);
    await expect(transactionCostAt(active, params)).resolves.toEqual({ totalCostCents: 180 });
  });

  it('knows no cost of a session that is gone', async () => {
    previewSessionMock.mockResolvedValue(null);
    await expect(transactionCostAt(active, params)).resolves.toBeNull();
    expect(priceSessionAtMock).not.toHaveBeenCalled();
  });

  it('returns null for an unknown session', async () => {
    await expect(transactionCostAt(makeSql([]), params)).resolves.toBeNull();
    expect(priceSessionAtMock).not.toHaveBeenCalled();
  });

  it('reports a session without a tariff as free', async () => {
    const sql = makeSql([
      ['FROM charging_sessions s', [{ ...baseSession, status: 'active', tariff_id: null }]],
    ]);
    await expect(transactionCostAt(sql, params)).resolves.toEqual({
      totalCostCents: 0,
    });
    expect(priceSessionAtMock).not.toHaveBeenCalled();
  });

  it('reports a session the assembly cannot price as free', async () => {
    priceSessionAtMock.mockResolvedValue(null);
    const sql = makeSql([
      ['FROM charging_sessions s', [{ ...baseSession, status: 'active', meter_start: null }]],
    ]);
    await expect(transactionCostAt(sql, params)).resolves.toEqual({
      totalCostCents: 0,
    });
  });

  it('reports the stored cost of a faulted session without recomputing it', async () => {
    const sql = makeSql([
      [
        'FROM charging_sessions s',
        [{ ...baseSession, status: 'faulted', final_cost_cents: 0, meter_start: 10000 }],
      ],
    ]);
    await expect(transactionCostAt(sql, params)).resolves.toEqual({
      totalCostCents: 0,
    });
    const failed = makeSql([
      [
        'FROM charging_sessions s',
        [{ ...baseSession, status: 'failed', final_cost_cents: null, meter_start: 10000 }],
      ],
    ]);
    await expect(transactionCostAt(failed, params)).resolves.toEqual({
      totalCostCents: 0,
    });
    expect(priceSessionAtMock).not.toHaveBeenCalled();
  });
});

describe('finalTransactionCost', () => {
  const cost = (row: Record<string, unknown> | null) =>
    finalTransactionCost(
      makeSql([['FROM charging_sessions s', row == null ? [] : [{ ...baseSession, ...row }]]]),
      'CS-1',
      'tx-1',
    );

  it('is the cost the end stored', async () => {
    await expect(cost({ status: 'completed', final_cost_cents: 1234 })).resolves.toEqual({
      totalCostCents: 1234,
    });
    expect(previewSessionMock).not.toHaveBeenCalled();
  });

  it('is 0 for a session that is not billed', async () => {
    for (const status of ['faulted', 'failed']) {
      await expect(cost({ status, final_cost_cents: null })).resolves.toEqual({
        totalCostCents: 0,
      });
    }
    await expect(
      cost({ status: 'completed', tariff_id: null, final_cost_cents: null }),
    ).resolves.toEqual({ totalCostCents: 0 });
  });

  it('is not known before the end is stored', async () => {
    await expect(cost({ status: 'active', final_cost_cents: null })).resolves.toBeNull();
    await expect(cost({ status: 'completed', final_cost_cents: null })).resolves.toBeNull();
    await expect(cost(null)).resolves.toBeNull();
  });
});

describe('isUnbilledTimeoutEnd', () => {
  it('matches a timeout trigger or stop reason without energy only', () => {
    expect(
      isUnbilledTimeoutEnd({
        triggerReason: 'EVConnectTimeout',
        stoppedReason: undefined,
        energyWh: 0,
      }),
    ).toBe(true);
    expect(
      isUnbilledTimeoutEnd({
        triggerReason: 'StopAuthorized',
        stoppedReason: 'Timeout',
        energyWh: 0,
      }),
    ).toBe(true);
    expect(
      isUnbilledTimeoutEnd({
        triggerReason: 'EVConnectTimeout',
        stoppedReason: 'Timeout',
        energyWh: 1,
      }),
    ).toBe(false);
    expect(
      isUnbilledTimeoutEnd({ triggerReason: 'Local', stoppedReason: 'Local', energyWh: 0 }),
    ).toBe(false);
    expect(isUnbilledTimeoutEnd({ triggerReason: null, stoppedReason: null, energyWh: 0 })).toBe(
      false,
    );
  });
});

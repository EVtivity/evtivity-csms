// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// setFleetUsageLimits, the only writer of the six usage limit columns: the
// fleet row locked FOR UPDATE, only changed keys written and audited, a
// no-op writes nothing, a fleet user's assignment read under the lock.
// getFleetUsageLimits: the fleet limits only, energy in kWh.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';

const { state, mockWriteAudit, mockReadUsageLimits } = vi.hoisted(() => ({
  state: {
    row: null as Record<string, unknown> | null,
    assigned: true,
    forCalls: [] as string[],
    sets: [] as Record<string, unknown>[],
    viewRow: null as Record<string, unknown> | null,
  },
  mockWriteAudit: vi.fn(),
  mockReadUsageLimits: vi.fn(),
}));

function lockedSelect(result: () => unknown[]) {
  const chain: Record<string, unknown> = {};
  chain['from'] = () => chain;
  chain['where'] = () => chain;
  chain['for'] = (mode: string) => {
    state.forCalls.push(mode);
    return Promise.resolve(result());
  };
  return chain;
}

const { applyLimitsToRunningSessions } = vi.hoisted(() => ({
  applyLimitsToRunningSessions: vi.fn(() => Promise.resolve([])),
}));
vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  return {
    ...actual,
    applyLimitsToRunningSessions,
    client: 'client',
    writeAudit: mockWriteAudit,
    readUsageLimits: mockReadUsageLimits,
    db: {
      select: vi.fn(() => {
        const chain: Record<string, unknown> = {};
        chain['from'] = () => chain;
        chain['where'] = () => Promise.resolve(state.viewRow == null ? [] : [state.viewRow]);
        return chain;
      }),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        let selects = 0;
        const tx = {
          select: vi.fn(() => {
            selects += 1;
            return selects === 1
              ? lockedSelect(() => (state.row == null ? [] : [{ ...state.row }]))
              : lockedSelect(() => (state.assigned ? [{ id: 'ufa_1' }] : []));
          }),
          update: vi.fn(() => {
            const chain: Record<string, unknown> = {};
            chain['set'] = (values: Record<string, unknown>) => {
              state.sets.push(values);
              return chain;
            };
            chain['where'] = () => Promise.resolve([]);
            return chain;
          }),
        };
        return fn(tx);
      }),
    },
  };
});

import { getFleetUsageLimits, setFleetUsageLimits } from '../services/fleet.service.js';

const FLEET = 'flt_000000000001';
const log = pino({ level: 'silent' });
const actor = { userId: 'usr_000000000001' } as unknown as Parameters<
  typeof setFleetUsageLimits
>[2]['actor'];

const CURRENT = {
  dailySessionLimit: 10,
  concurrentSessionLimit: null,
  monthlyEnergyLimitKwh: 500,
  monthlySpendLimitCents: null,
  memberMonthlySpendLimitCents: 20_000,
  usageAlertPercent: 80,
};

beforeEach(() => {
  state.row = { ...CURRENT };
  state.assigned = true;
  state.forCalls = [];
  state.sets = [];
  state.viewRow = { ...CURRENT };
  mockWriteAudit.mockReset().mockResolvedValue(undefined);
  mockReadUsageLimits.mockReset().mockResolvedValue({ states: [] });
});

describe('setFleetUsageLimits', () => {
  it('writes and audits only the keys that change, under the fleet row lock', async () => {
    const view = await setFleetUsageLimits(
      FLEET,
      {
        dailySessionLimit: 10, // unchanged
        concurrentSessionLimit: 4, // set
        monthlyEnergyLimitKwh: null, // cleared
        monthlySpendLimitCents: undefined, // left out
        usageAlertPercent: 90,
      },
      { actor, log },
    );
    expect(view).not.toBeNull();
    expect(state.forCalls).toEqual(['update']);
    expect(state.sets).toHaveLength(1);
    const { updatedAt, ...written } = state.sets[0] ?? {};
    expect(updatedAt).toBeInstanceOf(Date);
    expect(written).toEqual({
      concurrentSessionLimit: 4,
      monthlyEnergyLimitKwh: null,
      usageAlertPercent: 90,
    });
    // Only a changed energy or spending limit reaches the running sessions.
    expect(applyLimitsToRunningSessions).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { kind: 'fleet_energy', fleetId: FLEET, kwh: null, before: 500 },
    ]);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      entityId: FLEET,
      action: 'billing_updated',
      before: { concurrentSessionLimit: null, monthlyEnergyLimitKwh: 500, usageAlertPercent: 80 },
      after: { concurrentSessionLimit: 4, monthlyEnergyLimitKwh: null, usageAlertPercent: 90 },
      notes: null,
    });
  });

  it('writes and audits nothing for a request that changes nothing', async () => {
    const view = await setFleetUsageLimits(
      FLEET,
      { dailySessionLimit: 10, memberMonthlySpendLimitCents: 20_000 },
      { actor, log },
    );
    expect(view).not.toBeNull();
    expect(state.sets).toEqual([]);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('writes nothing for an empty request', async () => {
    await setFleetUsageLimits(FLEET, {}, { actor, log });
    expect(state.sets).toEqual([]);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('returns null for a missing fleet without a write', async () => {
    state.row = null;
    expect(await setFleetUsageLimits(FLEET, { dailySessionLimit: 5 }, { actor, log })).toBeNull();
    expect(state.sets).toEqual([]);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('refuses a fleet user no longer assigned, read under the lock', async () => {
    state.assigned = false;
    const view = await setFleetUsageLimits(
      FLEET,
      { dailySessionLimit: 5 },
      { actor, log, fleetUserId: 'usr_000000000009' },
    );
    expect(view).toBeNull();
    expect(state.forCalls).toEqual(['update', 'share']);
    expect(state.sets).toEqual([]);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('lets an assigned fleet user write and notes it in the audit row', async () => {
    await setFleetUsageLimits(
      FLEET,
      { dailySessionLimit: 5 },
      { actor, log, fleetUserId: 'usr_000000000009' },
    );
    expect(state.sets).toHaveLength(1);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      after: { dailySessionLimit: 5 },
      notes: 'Usage limits changed by a fleet manager',
    });
  });
});

describe('getFleetUsageLimits', () => {
  it('returns null for a missing fleet without reading the use', async () => {
    state.viewRow = null;
    expect(await getFleetUsageLimits(FLEET)).toBeNull();
    expect(mockReadUsageLimits).not.toHaveBeenCalled();
  });

  it('lists the fleet limits only, energy in kWh with 3 decimals', async () => {
    mockReadUsageLimits.mockResolvedValue({
      states: [
        { kind: 'daily_sessions', scope: 'fleet', limit: 10, used: 4 },
        { kind: 'energy', scope: 'fleet', limit: 500_000, used: 123_456.7 },
        { kind: 'pool_spend', scope: 'fleet', limit: 100_000, used: 81_000 },
        { kind: 'member_spend', scope: 'member', limit: 20_000, used: 1 },
        { kind: 'daily_sessions', scope: 'card', limit: 2, used: 1 },
      ],
    });
    const view = await getFleetUsageLimits(FLEET);
    expect(mockReadUsageLimits).toHaveBeenCalledWith('client', {
      tokenId: null,
      fleetId: FLEET,
      driverId: null,
    });
    expect(view).toEqual({
      ...CURRENT,
      usage: [
        { kind: 'daily_sessions', limit: 10, used: 4 },
        { kind: 'energy', limit: 500, used: 123.457 },
        { kind: 'pool_spend', limit: 100_000, used: 81_000 },
      ],
    });
  });
});

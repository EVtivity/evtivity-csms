// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

let dbResults: unknown[][] = [];
let dbCallIndex = 0;

function setupDbResults(...results: unknown[][]) {
  dbResults = results;
  dbCallIndex = 0;
}

function makeChain() {
  const chain: Record<string, unknown> = {};
  const methods = [
    'select',
    'from',
    'where',
    'orderBy',
    'limit',
    'offset',
    'innerJoin',
    'leftJoin',
    'groupBy',
    'values',
    'returning',
    'set',
    'onConflictDoUpdate',
    'delete',
    'for',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (onFulfilled?: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const result = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(result).then(onFulfilled, onRejected);
    }
    return Promise.resolve([]).then(onFulfilled, onRejected);
  };
  chain['catch'] = (onRejected?: (r: unknown) => unknown) => Promise.resolve([]).catch(onRejected);
  return chain;
}

// The device cookies are covered in 129-auth-attacks; here a browser without one.
vi.mock('../lib/device-cookie.js', () => ({
  knownSignInDevice: vi.fn(() => Promise.resolve(null)),
  takeDeviceAttempt: vi.fn(() =>
    Promise.resolve({ granted: true, failures: 1, lockedUntil: null }),
  ),
  recordDeviceFailure: vi.fn(() => Promise.resolve()),
  clearDeviceFailures: vi.fn(() => Promise.resolve()),
  rememberSignInDevice: vi.fn(() => Promise.resolve()),
  revokeSignInDevices: vi.fn(() => Promise.resolve()),
}));
vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    transaction: vi.fn(async (run: (tx: unknown) => unknown) =>
      run((await import('@evtivity/database')).db),
    ),
  },
  users: { id: 'id' },
  driverPushTokens: { driverId: 'driverId' },
  refreshTokens: {
    id: 'id',
    userId: 'userId',
    driverId: 'driverId',
    tokenHash: 'tokenHash',
    type: 'type',
    expiresAt: 'expiresAt',
    revokedAt: 'revokedAt',
    createdAt: 'createdAt',
  },
  drivers: { id: 'id', sessionVersion: 'sessionVersion' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((_col: unknown, val: unknown) => ({ type: 'eq', val })),
  and: vi.fn((...args: unknown[]) => ({ type: 'and', args })),
  isNull: vi.fn((col: unknown) => ({ type: 'isNull', col })),
  inArray: vi.fn((_col: unknown, val: unknown) => ({ type: 'inArray', val })),
  sql: vi.fn(() => ({ type: 'sql' })),
}));

vi.mock('../lib/driver-active.js', () => ({ announceDriverSessionChange: vi.fn() }));

import {
  createRefreshToken,
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
  bumpDriverSessionVersion,
  endDriverSessions,
  revokeAllUserSessions,
} from '../services/refresh-token.service.js';
import { db, drivers, driverPushTokens, refreshTokens } from '@evtivity/database';
import { announceDriverSessionChange } from '../lib/driver-active.js';
import { DEFAULT_SESSION_LIFETIMES } from '@evtivity/lib/session-lifetimes';

beforeEach(() => {
  dbResults = [];
  dbCallIndex = 0;
  vi.clearAllMocks();
});

describe('createRefreshToken', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  async function expectExpiresInDays(
    opts: Parameters<typeof createRefreshToken>[0],
    days: number,
  ): Promise<void> {
    const before = Date.now();
    const result = await createRefreshToken(opts);
    const after = Date.now();
    expect(result.expiresAt).toBeInstanceOf(Date);
    expect(result.expiresAt.getTime()).toBeGreaterThanOrEqual(before + days * DAY_MS);
    expect(result.expiresAt.getTime()).toBeLessThanOrEqual(after + days * DAY_MS);
    const chain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(chain.values).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session', expiresAt: result.expiresAt }),
    );
  }

  it('returns a 64-character raw token and a row that expires after the default operator days', async () => {
    setupDbResults([{ id: 1 }], [{ id: 2 }]);
    const result = await createRefreshToken({
      userId: 'usr_abc123',
      lifetimeDays: DEFAULT_SESSION_LIFETIMES.operatorRefreshDays,
    });
    expect(result.rawToken).toHaveLength(64); // 32 bytes -> 64 hex chars
    await expectExpiresInDays(
      { userId: 'usr_abc123', lifetimeDays: DEFAULT_SESSION_LIFETIMES.operatorRefreshDays },
      30,
    );
  });

  it('stores the expiry the caller gives: 7 days for an operator, 60 for a driver', async () => {
    setupDbResults([{ id: 1 }], [{ id: 2 }]);
    await expectExpiresInDays({ userId: 'usr_abc123', lifetimeDays: 7 }, 7);
    await expectExpiresInDays({ driverId: 'drv_xyz789', deviceId: 'dev-1', lifetimeDays: 60 }, 60);
  });
});

describe('revokeAllUserSessions', () => {
  it('revokes only session-type tokens for a user', async () => {
    setupDbResults([]);

    await revokeAllUserSessions('usr_abc123');

    expect(db.update).toHaveBeenCalledTimes(1);
  });
});

describe('revokeRefreshToken', () => {
  it('revokes a token by raw value', async () => {
    setupDbResults([{ id: 'usr_000000000001' }], [{ id: 5, familyId: null }]);

    await revokeRefreshToken('some-raw-token', { userId: 'usr_000000000001' });

    expect(db.update).toHaveBeenCalled();
  });

  it('changes nothing for a token the owner does not have', async () => {
    setupDbResults([]);

    await revokeRefreshToken('some-raw-token', { driverId: 'drv_1' });

    expect(db.update).not.toHaveBeenCalled();
  });
});

describe('revokeAllUserRefreshTokens', () => {
  it('revokes all tokens for a user', async () => {
    setupDbResults([]);

    await revokeAllUserRefreshTokens('usr_abc123');

    expect(db.update).toHaveBeenCalled();
  });
});

describe('bumpDriverSessionVersion', () => {
  it('raises the session version and ends the open streams', async () => {
    setupDbResults([{ sessionVersion: 3 }]);

    expect(await bumpDriverSessionVersion('drv_xyz789')).toBe(3);

    expect(db.update).toHaveBeenCalledTimes(1);
    expect(db.update).toHaveBeenCalledWith(drivers);
    expect(announceDriverSessionChange).toHaveBeenCalledWith('drv_xyz789');
  });

  it('returns null for an unknown driver', async () => {
    setupDbResults([]);
    expect(await bumpDriverSessionVersion('drv_gone')).toBeNull();
  });

  it('still ends the open streams when the update fails', async () => {
    vi.mocked(db.update).mockImplementationOnce(() => {
      throw new Error('db down');
    });
    await expect(bumpDriverSessionVersion('drv_xyz789')).rejects.toThrow('db down');
    expect(announceDriverSessionChange).toHaveBeenCalledWith('drv_xyz789');
  });
});

describe('endDriverSessions', () => {
  it('raises the session version, then revokes every refresh token', async () => {
    setupDbResults([{ sessionVersion: 1 }], []);

    await endDriverSessions('drv_xyz789');

    expect(vi.mocked(db.update).mock.calls.map((c) => c[0])).toEqual([drivers, refreshTokens]);
    expect(announceDriverSessionChange).toHaveBeenCalledWith('drv_xyz789');
    // The devices of the ended sessions get no more pushes.
    expect(vi.mocked(db.delete).mock.calls.map((c) => c[0])).toContainEqual(driverPushTokens);
  });
});

// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The history row of a repeated renewal follows the commit, so a problem with the audit table never
// ends a session. Against a real database: __integration__/295-audit-failure.integration.test.ts.

import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  const db: Record<string, unknown> = {};
  return { results: [] as unknown[], open: false, db, writeAudit: vi.fn() };
});

function chain(): Record<string, unknown> {
  const c: Record<string, unknown> = {
    then: (resolve: (v: unknown) => unknown) =>
      Promise.resolve(m.results.shift() ?? []).then(resolve),
  };
  for (const method of ['from', 'where', 'for', 'limit']) c[method] = () => c;
  return c;
}

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  db: m.db,
  writeAudit: m.writeAudit,
  getSessionLifetimes: () =>
    Promise.resolve({ operatorAccessMinutes: 15, operatorRefreshDays: 7, driverRefreshDays: 30 }),
}));
vi.mock('../lib/operator-session.js', () => ({ endUserSessions: vi.fn() }));
vi.mock('../services/refresh-token.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/refresh-token.service.js')>()),
  createRefreshToken: () => Promise.resolve({ id: 3, rawToken: 'next' }),
}));

import { renewSession } from '../services/session-renewal.service.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const HOUR = 3_600_000;
const request = { ip: '10.0.0.1', headers: {}, log: { info: vi.fn(), warn: vi.fn() } } as never;
const ROW = {
  id: 1,
  userId: null,
  driverId: 'drv_1',
  deviceId: null,
  client: null,
  familyId: '11111111-1111-4111-8111-111111111111',
  expiresAt: new Date(NOW + HOUR),
};

beforeEach(() => {
  const set = () => ({ set: () => ({ where: () => Promise.resolve() }) });
  const tx = { select: chain, update: set, execute: () => Promise.resolve([{ ms: NOW }]) };
  m.db['transaction'] = async (fn: (t: unknown) => Promise<unknown>) => {
    m.open = true;
    const result = await fn(tx);
    m.open = false;
    return result;
  };
  m.writeAudit.mockReset().mockImplementation(() => {
    expect(m.open).toBe(false);
    return Promise.resolve();
  });
});

const renew = (replacedMsAgo: number) => {
  const old = { ...ROW, revokedAt: new Date(NOW - replacedMsAgo), replacedById: 2 };
  const successor = {
    ...ROW,
    id: 2,
    revokedAt: null,
    replacedById: null,
    createdAt: old.revokedAt,
  };
  const read = [[old], [successor], [{ id: 2 }]];
  m.results = [...read, [{ id: 'drv_1', isActive: true, sessionVersion: 4 }], ...read];
  return renewSession({ rawToken: 'old', realm: 'driver' }, request);
};
const renewed = {
  status: 'renewed',
  accountId: 'drv_1',
  sessionVersion: 4,
  client: null,
  refreshToken: 'next',
};

it('notes a renewal repeated after hours, after the commit', async () => {
  expect(await renew(HOUR)).toEqual(renewed);
  expect(m.writeAudit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ idColumn: 'driver_id' }),
    expect.objectContaining({ entityId: 'drv_1', action: 'session_renewal_repeated' }),
    m.db,
    expect.anything(),
  );
});

it('notes nothing for two tabs at once', async () => {
  expect(await renew(1000)).toEqual(renewed);
  expect(m.writeAudit).not.toHaveBeenCalled();
});

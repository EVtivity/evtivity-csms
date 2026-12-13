// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FastifyRequest } from 'fastify';

const { permissionRows } = vi.hoisted(() => ({
  permissionRows: { rows: [] as Array<{ permission: string }> },
}));

vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);

vi.mock('@evtivity/database', () => {
  const chain = {
    from: () => chain,
    where: () => Promise.resolve(permissionRows.rows),
  };
  return { db: { select: vi.fn(() => chain) }, userPermissions: { userId: 'user_id' } };
});

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: vi.fn().mockResolvedValue(undefined) }),
}));

import {
  authorizeStationWrite,
  authorizeStationData,
  clearPermissionCacheLocal,
  requestHasPermission,
  requestMayUseReportType,
  selfService,
} from '../middleware/rbac.js';
import { resetFleetScopeMock, setMockFinanceUser } from './helpers/fleet-scope-mock.js';

let userSeq = 0;

/** A request authenticated as a fresh user (no cached permissions). */
function requestAs(user: Record<string, unknown>): FastifyRequest {
  return { user } as unknown as FastifyRequest;
}

function freshUserId(): string {
  userSeq += 1;
  const id = `usr_rbac_${String(userSeq)}`;
  clearPermissionCacheLocal(id);
  return id;
}

describe('requestHasPermission', () => {
  beforeEach(() => {
    permissionRows.rows = [];
  });

  it('is true when the user holds the permission', async () => {
    permissionRows.rows = [{ permission: 'payments:read' }, { permission: 'settings.system:read' }];
    const request = requestAs({ userId: freshUserId(), roleId: 'rol_1' });
    expect(await requestHasPermission(request, 'settings.system:read')).toBe(true);
  });

  it('is false when the user does not hold the permission', async () => {
    permissionRows.rows = [{ permission: 'payments:read' }];
    const request = requestAs({ userId: freshUserId(), roleId: 'rol_1' });
    expect(await requestHasPermission(request, 'settings.system:read')).toBe(false);
  });

  it('treats write as implying read, like authorize()', async () => {
    permissionRows.rows = [{ permission: 'settings.system:write' }];
    const request = requestAs({ userId: freshUserId(), roleId: 'rol_1' });
    expect(await requestHasPermission(request, 'settings.system:read')).toBe(true);
  });

  it('is false for an API key whose scope leaves the permission out', async () => {
    permissionRows.rows = [{ permission: 'payments:read' }, { permission: 'settings.system:read' }];
    const request = requestAs({
      userId: freshUserId(),
      roleId: 'rol_1',
      isApiKey: true,
      apiKeyPermissions: ['payments:read'],
    });
    expect(await requestHasPermission(request, 'settings.system:read')).toBe(false);
    expect(await requestHasPermission(request, 'payments:read')).toBe(true);
  });

  it('is true for an API key scoped to a permission the user holds', async () => {
    permissionRows.rows = [{ permission: 'settings.system:read' }];
    const request = requestAs({
      userId: freshUserId(),
      roleId: 'rol_1',
      isApiKey: true,
      apiKeyPermissions: ['settings.system:read'],
    });
    expect(await requestHasPermission(request, 'settings.system:read')).toBe(true);
  });

  it('is false for an API key scope the user does not hold', async () => {
    permissionRows.rows = [{ permission: 'payments:read' }];
    const request = requestAs({
      userId: freshUserId(),
      roleId: 'rol_1',
      isApiKey: true,
      apiKeyPermissions: ['settings.system:read'],
    });
    expect(await requestHasPermission(request, 'settings.system:read')).toBe(false);
  });

  it('is false for a driver token', async () => {
    const request = requestAs({ driverId: 'drv_1' });
    expect(await requestHasPermission(request, 'settings.system:read')).toBe(false);
  });

  it('keeps a read-scoped API key working for a user who holds the write', async () => {
    permissionRows.rows = [{ permission: 'stations:write' }];
    const request = requestAs({
      userId: freshUserId(),
      roleId: 'rol_1',
      isApiKey: true,
      apiKeyPermissions: ['stations:read'],
    });
    expect(await requestHasPermission(request, 'stations:read')).toBe(true);
    expect(await requestHasPermission(request, 'stations:write')).toBe(false);
  });

  it('drops a key permission the user no longer holds', async () => {
    permissionRows.rows = [{ permission: 'stations:read' }];
    const request = requestAs({
      userId: freshUserId(),
      roleId: 'rol_1',
      isApiKey: true,
      apiKeyPermissions: ['stations:write'],
    });
    expect(await requestHasPermission(request, 'stations:write')).toBe(false);
    expect(await requestHasPermission(request, 'stations:read')).toBe(false);
  });
});

describe('selfService', () => {
  function replyMock(): {
    sent: boolean;
    statusCode: number;
    body: unknown;
    status: (n: number) => { send: (b: unknown) => Promise<void> };
  } {
    const reply = {
      sent: false,
      statusCode: 200,
      body: undefined as unknown,
      status(n: number) {
        reply.statusCode = n;
        return {
          send: (b: unknown) => {
            reply.body = b;
            reply.sent = true;
            return Promise.resolve();
          },
        };
      },
    };
    return reply;
  }

  function requestWith(user: Record<string, unknown>): FastifyRequest {
    return {
      user,
      server: { authenticate: () => Promise.resolve() },
    } as unknown as FastifyRequest;
  }

  it('lets a session through', async () => {
    const reply = replyMock();
    await selfService()(requestWith({ userId: 'usr_1', roleId: 'rol_1' }), reply as never);
    expect(reply.sent).toBe(false);
  });

  it('refuses an API key with 403 SESSION_REQUIRED', async () => {
    const reply = replyMock();
    await selfService()(
      requestWith({ userId: 'usr_1', roleId: 'rol_1', isApiKey: true }),
      reply as never,
    );
    expect(reply.statusCode).toBe(403);
    expect(reply.body).toMatchObject({ code: 'SESSION_REQUIRED' });
  });

  it('lets an API key read when the route allows it', async () => {
    const reply = replyMock();
    await selfService({ allowApiKey: true })(
      requestWith({ userId: 'usr_1', roleId: 'rol_1', isApiKey: true }),
      reply as never,
    );
    expect(reply.sent).toBe(false);
  });

  it('refuses a token without a user id', async () => {
    const reply = replyMock();
    await selfService({ allowApiKey: true })(requestWith({ driverId: 'drv_1' }), reply as never);
    expect(reply.statusCode).toBe(401);
  });
});

describe('station data under the role ceiling', () => {
  function replyMock(): {
    sent: boolean;
    statusCode: number;
    body: unknown;
    status: (n: number) => { send: (b: unknown) => Promise<void> };
  } {
    const reply = {
      sent: false,
      statusCode: 200,
      body: undefined as unknown,
      status(n: number) {
        reply.statusCode = n;
        return {
          send: (b: unknown) => {
            reply.body = b;
            reply.sent = true;
            return Promise.resolve();
          },
        };
      },
    };
    return reply;
  }

  function requestWith(user: Record<string, unknown>): FastifyRequest {
    return {
      user,
      server: { authenticate: () => Promise.resolve() },
    } as unknown as FastifyRequest;
  }

  beforeEach(() => {
    resetFleetScopeMock();
    permissionRows.rows = [{ permission: 'reports:read' }, { permission: 'payments:read' }];
  });

  it('allows the station data report types to a user of any other role, station permission or not', async () => {
    const request = requestWith({ userId: freshUserId(), roleId: 'rol_1' });
    expect(await requestMayUseReportType(request, 'utilization')).toBe(true);
    expect(await requestMayUseReportType(request, 'nevi')).toBe(true);
    expect(await requestMayUseReportType(request, 'invoices')).toBe(true);
  });

  it('refuses the station data report types to a Finance Manager user and its API keys', async () => {
    const userId = freshUserId();
    setMockFinanceUser(userId);
    for (const user of [
      { userId, roleId: 'rol_000000000005' },
      { userId, roleId: 'rol_000000000005', isApiKey: true, apiKeyPermissions: ['reports:read'] },
    ]) {
      const request = requestWith(user);
      expect(await requestMayUseReportType(request, 'utilization')).toBe(false);
      expect(await requestMayUseReportType(request, 'nevi')).toBe(false);
      expect(await requestMayUseReportType(request, 'invoices')).toBe(true);
    }
  });

  it('is false for a token without a user id', async () => {
    expect(await requestMayUseReportType(requestWith({ driverId: 'drv_1' }), 'invoices')).toBe(
      false,
    );
  });

  it('lets a user with reports:read and no station permission through the NEVI guard', async () => {
    const reply = replyMock();
    await authorizeStationData('reports:read')(
      requestWith({ userId: freshUserId(), roleId: 'rol_1' }),
      reply as never,
    );
    expect(reply.sent).toBe(false);
  });

  it('refuses a Finance Manager user and its API key the NEVI guard with 403 INSUFFICIENT_PERMISSIONS', async () => {
    const userId = freshUserId();
    setMockFinanceUser(userId);
    for (const user of [
      { userId, roleId: 'rol_000000000005' },
      { userId, roleId: 'rol_000000000005', isApiKey: true, apiKeyPermissions: ['reports:read'] },
    ]) {
      const reply = replyMock();
      await authorizeStationData('reports:read')(requestWith(user), reply as never);
      expect(reply.statusCode).toBe(403);
      expect(reply.body).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
    }
  });

  it('refuses a Finance Manager user and its API key station control with 403 (AZ-1)', async () => {
    permissionRows.rows = [{ permission: 'payments:write' }];
    const userId = freshUserId();
    setMockFinanceUser(userId);
    for (const user of [
      { userId, roleId: 'rol_000000000005' },
      { userId, roleId: 'rol_000000000005', isApiKey: true, apiKeyPermissions: ['payments:write'] },
    ]) {
      const reply = replyMock();
      await authorizeStationWrite('payments:write')(requestWith(user), reply as never);
      expect(reply.statusCode).toBe(403);
      expect(reply.body).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
    }
    const other = replyMock();
    await authorizeStationWrite('payments:write')(
      requestWith({ userId: freshUserId(), roleId: 'rol_1' }),
      other as never,
    );
    expect(other.sent).toBe(false);
  });

  it('still refuses a caller without the route permission', async () => {
    permissionRows.rows = [{ permission: 'payments:read' }];
    const reply = replyMock();
    await authorizeStationData('reports:read')(
      requestWith({ userId: freshUserId(), roleId: 'rol_1' }),
      reply as never,
    );
    expect(reply.statusCode).toBe(403);
  });
});

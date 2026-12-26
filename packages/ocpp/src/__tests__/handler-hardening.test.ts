// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';
import type { HandlerContext } from '../server/middleware/pipeline.js';

const {
  mockSelect,
  mockFrom,
  mockWhere,
  mockLimit,
  mockGetHeartbeatInterval,
  mockIsRoamingEnabled,
} = vi.hoisted(() => {
  const mockSelect = vi.fn();
  const mockFrom = vi.fn();
  const mockWhere = vi.fn();
  const mockLimit = vi.fn();
  const mockGetHeartbeatInterval = vi.fn().mockResolvedValue(300);
  const mockIsRoamingEnabled = vi.fn().mockResolvedValue(false);

  mockSelect.mockReturnValue({ from: mockFrom });
  mockFrom.mockReturnValue({ where: mockWhere, leftJoin: () => ({ where: mockWhere }) });
  mockWhere.mockReturnValue({ limit: mockLimit });
  mockLimit.mockResolvedValue([]);

  return {
    mockSelect,
    mockFrom,
    mockWhere,
    mockLimit,
    mockGetHeartbeatInterval,
    mockIsRoamingEnabled,
  };
});

vi.mock('@evtivity/database', async () => ({
  // The real station token rule, on this file's mocked driverTokens.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../database/src/lib/station-token-match.js',
  )),
  ...(await vi.importActual<Record<string, unknown>>('../../../database/src/lib/pg-errors.js')),
  db: { select: mockSelect },
  drivers: { id: 'drivers.id', isActive: 'drivers.is_active' },
  driverTokens: { idToken: 'idToken', isActive: 'isActive' },
  chargingStations: { id: 'id', availability: 'availability' },
  ocpiExternalTokens: { uid: 'uid', isValid: 'isValid' },
  guestSessions: { sessionToken: 'sessionToken', status: 'status' },
  sites: { freeVendEnabled: 'freeVendEnabled' },
  getDataPlanValues: async () => ({
    heartbeatInterval: (await mockGetHeartbeatInterval()) as number,
  }),
  readStationDataPlans: () => Promise.resolve(new Map()),
  isRoamingEnabled: () => mockIsRoamingEnabled(),
  isSiteFreeVendEnabledByStation: vi.fn().mockResolvedValue(false),
}));

vi.mock('drizzle-orm', () => ({
  or: vi.fn((...args: unknown[]) => ({ type: 'or', args })),
  inArray: vi.fn((a: unknown, b: unknown) => ({ type: 'inArray', a, b })),
  notInArray: vi.fn((a: unknown, b: unknown) => ({ type: 'notInArray', a, b })),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    type: 'sql',
    raw: strings.join('?'),
    values,
  }),
  eq: vi.fn((_col: unknown, val: unknown) => val),
  and: vi.fn((...args: unknown[]) => args),
}));

import { handleAuthorize } from '../handlers/v1_6/authorize.handler.js';
import { handleBootNotification } from '../handlers/v1_6/boot-notification.handler.js';

const logger = pino({ level: 'silent' });

function makeCtx(
  action: string,
  payload: Record<string, unknown>,
  stationDbId: string | null = null,
): HandlerContext {
  return {
    stationId: 'CS-001',
    stationDbId,
    session: {
      stationId: 'CS-001',
      stationDbId: null,
      connectedAt: new Date(),
      lastHeartbeat: new Date(),
      authenticated: true,
      pendingMessages: new Map(),
      ocppProtocol: 'ocpp1.6',
      bootStatus: null,
      readyAnnounced: false,
      dataPlan: 'wifi_or_wired',
      lastInboundAt: new Date(),
      answeredPing: false,
    },
    messageId: 'msg-1',
    action,
    protocolVersion: 'ocpp1.6',
    payload,
    logger,
    eventBus: {
      publish: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn(),
      drain: vi.fn(),
      track: vi.fn(),
    },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
  };
}

describe('Authorize 1.6 - hardened', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelect.mockReturnValue({ from: mockFrom });
    mockFrom.mockReturnValue({ where: mockWhere, leftJoin: () => ({ where: mockWhere }) });
    mockWhere.mockReturnValue({ limit: mockLimit });
    mockLimit.mockResolvedValue([]);
    mockIsRoamingEnabled.mockResolvedValue(false);
  });

  it('returns Invalid when token is not found', async () => {
    mockWhere.mockResolvedValueOnce([]);

    const ctx = makeCtx('Authorize', { idTag: 'UNKNOWN-TAG' });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({ idTagInfo: { status: 'Invalid' } });
  });

  it('returns Blocked when all matching tokens are inactive', async () => {
    mockWhere.mockResolvedValueOnce([{ isActive: false }, { isActive: false }]);

    const ctx = makeCtx('Authorize', { idTag: 'BLOCKED-TAG' });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({ idTagInfo: { status: 'Blocked' } });
  });

  it('returns Accepted when at least one matching token is active', async () => {
    mockWhere.mockResolvedValueOnce([{ isActive: false }, { isActive: true }]);

    const ctx = makeCtx('Authorize', { idTag: 'GOOD-TAG' });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({ idTagInfo: { status: 'Accepted' } });
  });

  it('returns Accepted on database error (fail-open)', async () => {
    mockSelect.mockImplementationOnce(() => {
      throw Object.assign(new Error('DB unavailable'), { code: 'ECONNREFUSED' });
    });

    const ctx = makeCtx('Authorize', { idTag: 'ANY-TAG' });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({ idTagInfo: { status: 'Accepted' } });
  });
});

describe('BootNotification 1.6 - hardened', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelect.mockReturnValue({ from: mockFrom });
    mockFrom.mockReturnValue({ where: mockWhere, leftJoin: () => ({ where: mockWhere }) });
  });

  it('uses configurable heartbeat interval', async () => {
    mockGetHeartbeatInterval.mockResolvedValueOnce(600);

    const ctx = makeCtx('BootNotification', {
      chargePointVendor: 'TestVendor',
      chargePointModel: 'TestModel',
    });
    const response = await handleBootNotification(ctx);

    expect(response).toHaveProperty('status', 'Accepted');
    expect(response).toHaveProperty('interval', 600);
  });

  it('returns default 300 interval when setting is unavailable', async () => {
    mockGetHeartbeatInterval.mockResolvedValueOnce(300);

    const ctx = makeCtx('BootNotification', {
      chargePointVendor: 'TestVendor',
      chargePointModel: 'TestModel',
    });
    const response = await handleBootNotification(ctx);

    expect(response).toHaveProperty('interval', 300);
  });

  it('rejects station that is blocked', async () => {
    mockGetHeartbeatInterval.mockResolvedValueOnce(300);
    mockWhere.mockResolvedValueOnce([{ onboardingStatus: 'blocked' }]);

    const ctx = makeCtx(
      'BootNotification',
      { chargePointVendor: 'TestVendor', chargePointModel: 'TestModel' },
      'station-uuid-1',
    );
    const response = await handleBootNotification(ctx);

    expect(response).toHaveProperty('status', 'Rejected');
    expect(response).toHaveProperty('interval', 300);
  });

  it('accepts station with accepted onboarding status', async () => {
    mockGetHeartbeatInterval.mockResolvedValueOnce(300);
    mockWhere.mockResolvedValueOnce([{ onboardingStatus: 'accepted' }]);

    const ctx = makeCtx(
      'BootNotification',
      { chargePointVendor: 'TestVendor', chargePointModel: 'TestModel' },
      'station-uuid-1',
    );
    const response = await handleBootNotification(ctx);

    expect(response).toHaveProperty('status', 'Accepted');
  });

  it('returns Pending when the onboarding lookup fails (fail-closed on DB error)', async () => {
    mockGetHeartbeatInterval.mockResolvedValueOnce(300);
    mockWhere.mockRejectedValueOnce(new Error('DB unavailable'));

    const ctx = makeCtx(
      'BootNotification',
      { chargePointVendor: 'TestVendor', chargePointModel: 'TestModel' },
      'station-uuid-1',
    );
    const response = await handleBootNotification(ctx);

    expect(response).toHaveProperty('status', 'Pending');
    expect(ctx.session.bootStatus).toBe('Pending');
  });

  it('skips availability check when stationDbId is null', async () => {
    mockGetHeartbeatInterval.mockResolvedValueOnce(300);

    const ctx = makeCtx('BootNotification', {
      chargePointVendor: 'TestVendor',
      chargePointModel: 'TestModel',
    });
    const response = await handleBootNotification(ctx);

    expect(response).toHaveProperty('status', 'Accepted');
    expect(mockSelect).not.toHaveBeenCalled();
  });
});

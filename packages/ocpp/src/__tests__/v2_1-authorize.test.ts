// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import pino from 'pino';
import type { HandlerContext } from '../server/middleware/pipeline.js';
import {
  clearIssuedCentralTokens,
  rememberIssuedCentralToken,
} from '../authorization/issued-central-tokens.js';

const selectFn = vi.fn();
const fromFn = vi.fn();
const whereFn = vi.fn();

vi.mock('@evtivity/database', async () => {
  fromFn.mockReturnValue({ where: whereFn, leftJoin: () => ({ where: whereFn }) });
  selectFn.mockReturnValue({ from: fromFn });

  return {
    // The real station token rule, on this file's mocked driverTokens.
    ...(await vi.importActual<Record<string, unknown>>(
      '../../../database/src/lib/station-token-match.js',
    )),
    ...(await vi.importActual<Record<string, unknown>>('../../../database/src/lib/pg-errors.js')),
    db: { select: selectFn },
    drivers: { id: 'id', isActive: 'is_active' },
    driverTokens: {
      isActive: 'is_active',
      idToken: 'id_token',
      tokenType: 'token_type',
    },
    ocpiExternalTokens: {
      isValid: 'is_valid',
      uid: 'uid',
    },
    isRoamingEnabled: vi.fn().mockResolvedValue(false),
    isSiteFreeVendEnabledByStation: vi.fn().mockResolvedValue(false),
  };
});

vi.mock('drizzle-orm', () => ({
  or: vi.fn((...args: unknown[]) => ({ type: 'or', args })),
  inArray: vi.fn((a: unknown, b: unknown) => ({ type: 'inArray', a, b })),
  notInArray: vi.fn((a: unknown, b: unknown) => ({ type: 'notInArray', a, b })),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    type: 'sql',
    raw: strings.join('?'),
    values,
  }),
  eq: vi.fn((a: unknown, b: unknown) => ({ type: 'eq', a, b })),
  and: vi.fn((...args: unknown[]) => ({ type: 'and', args })),
}));

const logger = pino({ level: 'silent' });

function makeCtx(payload: Record<string, unknown>): {
  ctx: HandlerContext;
  publishMock: ReturnType<typeof vi.fn>;
} {
  const publishMock = vi.fn().mockResolvedValue(undefined);
  const ctx: HandlerContext = {
    stationId: 'CS-001',
    stationDbId: null,
    session: {
      stationId: 'CS-001',
      stationDbId: null,
      connectedAt: new Date(),
      lastHeartbeat: new Date(),
      authenticated: true,
      pendingMessages: new Map(),
      ocppProtocol: 'ocpp2.1',
      bootStatus: null,
      readyAnnounced: false,
      dataPlan: 'wifi_or_wired',
      lastInboundAt: new Date(),
      answeredPing: false,
    },
    messageId: 'msg-1',
    action: 'Authorize',
    protocolVersion: 'ocpp2.1',
    payload,
    logger,
    eventBus: {
      publish: publishMock,
      subscribe: vi.fn(),
      drain: vi.fn(),
      track: vi.fn(),
    },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
  };
  return { ctx, publishMock };
}

// Imported once, not in the first test: loading the module graph can exceed the 5 s test timeout under load.
let authorizeHandlerModule: typeof import('../handlers/v2_1/authorize.handler.js');
beforeAll(async () => {
  authorizeHandlerModule = await import('../handlers/v2_1/authorize.handler.js');
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  fromFn.mockReturnValue({ where: whereFn, leftJoin: () => ({ where: whereFn }) });
  selectFn.mockReturnValue({ from: fromFn });
});

describe('v2_1 Authorize handler', () => {
  it('accepts NoAuthorization token without DB lookup', async () => {
    const { handleAuthorize } = authorizeHandlerModule;
    const { ctx, publishMock } = makeCtx({
      idToken: { idToken: 'no-auth', type: 'NoAuthorization' },
    });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({ idTokenInfo: { status: 'Accepted' } });
    expect(selectFn).not.toHaveBeenCalled();
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ocpp.Authorize' }),
    );
  });

  it('answers Invalid for an unknown Central token (C05.FR.01)', async () => {
    clearIssuedCentralTokens();
    whereFn.mockResolvedValue([]);
    const { handleAuthorize } = authorizeHandlerModule;
    const { ctx } = makeCtx({
      idToken: { idToken: 'central-token', type: 'Central' },
    });
    expect(await handleAuthorize(ctx)).toEqual({ idTokenInfo: { status: 'Invalid' } });
  });

  it('accepts a Central token the CSMS issued to the station', async () => {
    rememberIssuedCentralToken('CS-001', 'RequestStartTransaction', {
      idToken: { idToken: 'central-token', type: 'Central' },
    });
    whereFn.mockResolvedValue([]);
    const { handleAuthorize } = authorizeHandlerModule;
    const { ctx } = makeCtx({
      idToken: { idToken: 'central-token', type: 'Central' },
    });
    const response = await handleAuthorize(ctx);
    clearIssuedCentralTokens();

    // An accepted Central token echoes groupIdToken so the station can
    // identify the token's group (OCPP 2.1 idTokenInfo).
    expect(response).toEqual({
      idTokenInfo: {
        status: 'Accepted',
        groupIdToken: { idToken: 'central-token', type: 'Central' },
      },
    });
  });

  it('returns Invalid for ISO14443 token not found in DB', async () => {
    whereFn.mockResolvedValue([]);
    const { handleAuthorize } = authorizeHandlerModule;
    const { ctx } = makeCtx({
      idToken: { idToken: 'unknown-rfid', type: 'ISO14443' },
    });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({ idTokenInfo: { status: 'Invalid' } });
  });

  it('accepts active token found in DB', async () => {
    whereFn.mockResolvedValue([{ isActive: true }]);
    const { handleAuthorize } = authorizeHandlerModule;
    const { ctx } = makeCtx({
      idToken: { idToken: 'active-rfid', type: 'ISO14443' },
    });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({
      idTokenInfo: expect.objectContaining({ status: 'Accepted' }) as unknown,
    });
  });

  it('blocks inactive token found in DB', async () => {
    whereFn.mockResolvedValue([{ isActive: false }]);
    const { handleAuthorize } = authorizeHandlerModule;
    const { ctx } = makeCtx({
      idToken: { idToken: 'blocked-rfid', type: 'ISO14443' },
    });
    const response = await handleAuthorize(ctx);

    expect(response).toEqual({ idTokenInfo: { status: 'Blocked' } });
  });
});

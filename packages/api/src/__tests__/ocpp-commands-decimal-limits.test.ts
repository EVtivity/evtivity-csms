// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The OCPP 1.6 command routes validate payloads with the real generated
// validators: a SetChargingProfile limit of 6.1 A (a multiple of 0.1 that
// binary floating point cannot divide exactly) passes, 6.15 A does not.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

vi.mock('../middleware/rbac.js', () => ({
  authorize:
    () =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    },
  invalidatePermissionCache: vi.fn(),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
    close: vi.fn().mockResolvedValue(undefined),
  })),
  setPubSub: vi.fn(),
}));

// No station: a payload that passes validation stops at the station lookup.
vi.mock('../lib/command-station.js', () => ({
  findCommandStation: vi.fn().mockResolvedValue(null),
}));

import { registerAuth } from '../plugins/auth.js';
import { ocppCommandRoutes } from '../routes/ocpp-commands.js';

function profile(limit: number): Record<string, unknown> {
  return {
    stationId: 'STATION-16',
    connectorId: 1,
    csChargingProfiles: {
      chargingProfileId: 7,
      stackLevel: 1,
      chargingProfilePurpose: 'TxDefaultProfile',
      chargingProfileKind: 'Relative',
      chargingSchedule: {
        chargingRateUnit: 'A',
        chargingSchedulePeriod: [{ startPeriod: 0, limit }],
        minChargingRate: limit,
      },
    },
  };
}

describe('OCPP 1.6 SetChargingProfile decimal limits through the command route', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    ocppCommandRoutes(app);
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  const send = (limit: number) =>
    app.inject({
      method: 'POST',
      url: '/ocpp/commands/v16/SetChargingProfile',
      headers: { authorization: `Bearer ${token}` },
      payload: profile(limit),
    });

  it.each([6.1, 0.3, 2.3, 11.1, 16, 838861.2])(
    'accepts %s A and goes on to the station lookup',
    async (limit) => {
      const response = await send(limit);
      expect(response.json<{ code: string }>().code).toBe('STATION_NOT_FOUND');
      expect(response.statusCode).toBe(404);
    },
  );

  it.each([6.15, 16.11])('refuses %s A, no multiple of 0.1', async (limit) => {
    const response = await send(limit);
    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('INVALID_PAYLOAD');
  });
});

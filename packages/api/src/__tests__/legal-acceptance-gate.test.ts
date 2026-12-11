// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const { owedFor } = vi.hoisted(() => ({ owedFor: vi.fn() }));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  owedLegalDocumentsForDriver: owedFor,
}));

const OWED = [
  { key: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1, requirement: 'accept' },
];

describe('legal acceptance gate', () => {
  let app: FastifyInstance;
  let gate: typeof import('../lib/legal-acceptance-gate.js');

  beforeAll(async () => {
    // The unit test setup mocks the gate for every route test; this file tests the real one.
    gate = await vi.importActual<typeof import('../lib/legal-acceptance-gate.js')>(
      '../lib/legal-acceptance-gate.js',
    );
    app = Fastify();
    const decide = async (request: Parameters<typeof gate.legalAcceptanceRejection>[0]) =>
      gate.legalAcceptanceRejection(request, 'drv_1');
    for (const [method, url] of [
      ['GET', '/v1/portal/vehicles'],
      ['GET', '/v1/portal/auth/me'],
      ['POST', '/v1/portal/auth/logout'],
      ['DELETE', '/v1/portal/notifications/push-token'],
      ['GET', '/v1/portal/legal'],
      ['POST', '/v1/portal/legal/accept'],
      ['POST', '/v1/portal/access-logs'],
      ['GET', '/v1/portal/driver/account/deletion'],
      ['POST', '/v1/portal/driver/account/delete'],
      ['GET', '/v1/portal/driver/account/export'],
      ['POST', '/v1/portal/driver/account/export'],
      ['POST', '/v1/portal/driver/mfa/factor-proof'],
      ['POST', '/v1/portal/legal'],
      ['GET', '/v1/portal/driver/account/delete'],
      ['GET', '/v1/portal/chargers/sessions/active'],
      ['POST', '/v1/portal/chargers/sessions/:sessionId/stop'],
      ['DELETE', '/v1/portal/reservations/:id'],
      ['POST', '/v1/portal/reservations/:id'],
    ] as const) {
      app.route({
        method,
        url,
        handler: async (request) => ({ rejection: await decide(request) }),
      });
    }
    await app.ready();
  }, 30_000);

  beforeEach(() => {
    owedFor.mockReset();
  });

  async function rejection(method: 'GET' | 'POST' | 'DELETE', url: string): Promise<unknown> {
    const res = await app.inject({ method, url });
    return res.json().rejection;
  }

  it('refuses a driver route with 403 and the owed documents while something is owed', async () => {
    owedFor.mockResolvedValue(OWED);
    expect(await rejection('GET', '/v1/portal/vehicles')).toEqual({
      status: 403,
      body: {
        error: 'Accept or acknowledge the legal documents to continue',
        code: 'LEGAL_ACCEPTANCE_REQUIRED',
        details: { owed: OWED.map((o) => ({ ...o, type: o.key })) },
      },
    });
    expect(owedFor).toHaveBeenCalledWith('drv_1');
  });

  it('passes a driver who owes nothing', async () => {
    owedFor.mockResolvedValue([]);
    expect(await rejection('GET', '/v1/portal/vehicles')).toBeNull();
  });

  it('fails closed with 503 when what the driver owes cannot be read', async () => {
    owedFor.mockRejectedValue(new Error('database down'));
    expect(await rejection('GET', '/v1/portal/vehicles')).toMatchObject({
      status: 503,
      body: { code: 'LEGAL_ACCEPTANCE_UNAVAILABLE' },
    });
  });

  it('keeps the allow list open without reading anything', async () => {
    owedFor.mockResolvedValue(OWED);
    for (const [method, url] of [
      ['GET', '/v1/portal/auth/me'],
      ['POST', '/v1/portal/auth/logout'],
      ['GET', '/v1/portal/legal'],
      ['POST', '/v1/portal/legal/accept'],
      ['POST', '/v1/portal/access-logs'],
      // L5: signing out of the app also removes its push token.
      ['DELETE', '/v1/portal/notifications/push-token'],
      // L5: a driver who refuses can still leave with their data.
      ['GET', '/v1/portal/driver/account/deletion'],
      ['POST', '/v1/portal/driver/account/delete'],
      ['GET', '/v1/portal/driver/account/export'],
      ['POST', '/v1/portal/driver/account/export'],
      ['POST', '/v1/portal/driver/mfa/factor-proof'],
      // PP23-L1: a driver who owes can still end what they started.
      ['GET', '/v1/portal/chargers/sessions/active'],
      ['POST', '/v1/portal/chargers/sessions/ses_1/stop'],
      ['DELETE', '/v1/portal/reservations/rsv_1'],
    ] as const) {
      expect(await rejection(method, url)).toBeNull();
    }
    expect(owedFor).not.toHaveBeenCalled();
  });

  it('refuses an allow-listed route its owed check, for the factor proof of another purpose (AUTH-I1)', async () => {
    owedFor.mockResolvedValue(OWED);
    const request = { log: { warn: vi.fn() } } as unknown as Parameters<
      typeof gate.legalOwedRejection
    >[0];
    expect(await gate.legalOwedRejection(request, 'drv_1')).toMatchObject({
      status: 403,
      body: { code: 'LEGAL_ACCEPTANCE_REQUIRED' },
    });
    owedFor.mockResolvedValue([]);
    expect(await gate.legalOwedRejection(request, 'drv_1')).toBeNull();
    owedFor.mockRejectedValue(new Error('database down'));
    expect(await gate.legalOwedRejection(request, 'drv_1')).toMatchObject({ status: 503 });
  });

  it('matches the allow list on method and path together', async () => {
    owedFor.mockResolvedValue(OWED);
    expect(await rejection('POST', '/v1/portal/legal')).toMatchObject({ status: 403 });
    expect(await rejection('GET', '/v1/portal/driver/account/delete')).toMatchObject({
      status: 403,
    });
    expect(await rejection('POST', '/v1/portal/reservations/rsv_1')).toMatchObject({
      status: 403,
    });
    expect(gate.LEGAL_GATE_ALLOWED_ROUTES.size).toBe(14);
  });
});

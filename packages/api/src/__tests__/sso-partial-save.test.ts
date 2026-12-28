// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

/** The SSO settings in a table of the test, with the real check and second look of the save. */
const { state } = vi.hoisted(() => ({
  state: {
    rows: new Map<string, unknown>(),
    onLock: () => {},
    proofs: 0,
    allowProof: true,
    grant: true,
    apiKey: false,
  },
}));

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  const select = () => ({
    from: (table: unknown) => ({
      where: () =>
        Promise.resolve(
          table === actual.settings
            ? [...state.rows].map(([key, value]) => ({ key, value }))
            : [{ name: 'operator' }],
        ),
    }),
  });
  const none = { from: () => none, innerJoin: () => none, where: () => Promise.resolve([]) };
  const tx = {
    select,
    execute: () => {
      state.onLock();
      return Promise.resolve([]);
    },
    insert: () => ({
      values: ({ key, value }: { key: string; value: unknown }) => ({
        onConflictDoUpdate: () => {
          state.rows.set(key, value);
          return Promise.resolve();
        },
      }),
    }),
  };
  return {
    ...actual,
    db: {
      select,
      selectDistinct: () => none,
      transaction: (work: (t: typeof tx) => Promise<unknown>) => work(tx),
    },
    writeAudit: vi.fn(() => Promise.resolve()),
  };
});
vi.mock('../middleware/rbac.js', () => ({
  authorize: () => async (request: { user: unknown }) => {
    request.user = { userId: 'usr_000000000001', roleId: 'rol_000000000001' };
  },
}));
vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);
vi.mock('../lib/sso-certificate.js', () => ({
  readSsoCertificate: (cert: string) =>
    cert === '' ? null : { expiresAt: new Date('2126-01-01T00:00:00Z') },
}));
vi.mock('../lib/user-management-scope.js', () => ({
  canGrantPermissions: () => Promise.resolve(state.grant),
}));
vi.mock('../lib/security-notice.js', () => ({ sendSecurityNotice: vi.fn() }));
vi.mock('../lib/session-proof.js', () => ({
  sessionProofErrorFields: {},
  SESSION_PROOF_ERROR_CODES: ['VALIDATION_ERROR'],
  isApiKeyRequest: () => state.apiKey,
  requireSessionProof: async (
    _request: unknown,
    reply: { status: (n: number) => { send: (b: unknown) => unknown } },
  ) => {
    state.proofs += 1;
    if (state.allowProof) return true;
    await reply.status(400).send({ error: 'proof', code: 'VALIDATION_ERROR', proofKinds: [] });
    return false;
  },
}));

import { encryptString } from '@evtivity/lib';
import { config } from '../lib/config.js';
import { ssoSettingsRoutes } from '../routes/sso-settings.js';

const COMPLETE: Record<string, unknown> = {
  'sso.enabled': false,
  'sso.provider': 'okta',
  'sso.entryPoint': 'https://idp.example/sso',
  'sso.issuer': 'evtivity-csms',
  'sso.certEnc': encryptString('stored-certificate', config.SETTINGS_ENCRYPTION_KEY),
  'sso.autoProvision': false,
  'sso.defaultRoleId': '',
  'sso.attributeMapping': '{"email":"email"}',
};

describe('PUT /sso/settings with a part of the settings', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = Fastify();
    ssoSettingsRoutes(app);
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    state.rows = new Map(Object.entries(COMPLETE));
    state.onLock = () => {};
    state.proofs = 0;
    state.allowProof = true;
    state.grant = true;
    state.apiKey = false;
  });
  const put = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: '/sso/settings', payload });

  it('switches on with the stored values, and changes nothing else', async () => {
    const res = await put({ enabled: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(Object.fromEntries(state.rows)).toEqual({ ...COMPLETE, 'sso.enabled': true });
    expect(state.proofs).toBe(1);
  });

  it.each([
    ['sso.entryPoint', '', 'entryPoint'],
    ['sso.issuer', '', 'issuer'],
    ['sso.certEnc', '', 'cert'],
    ['sso.allowedDomains', ['not a domain'], 'allowedDomains'],
  ])('refuses the switch on while the stored %s cannot work', async (key, value, field) => {
    state.rows.set(key, value);
    const res = await put({ enabled: true });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ details: object }>().details).toHaveProperty(field);
    expect(state.rows.get('sso.enabled')).toBe(false);
    // A refused save never uses up a one-time code.
    expect(state.proofs).toBe(0);
  });

  it('refuses automatic accounts with a stored role above the own permissions', async () => {
    state.rows.set('sso.enabled', true);
    state.rows.set('sso.defaultRoleId', 'rol_000000000002');
    state.grant = false;
    const res = await put({ autoProvision: true });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'PERMISSIONS_EXCEED_OWN' });
    expect(state.rows.get('sso.autoProvision')).toBe(false);
  });

  it('asks for the proof of one changed field, not for the provider hint', async () => {
    expect((await put({ provider: 'custom' })).statusCode).toBe(200);
    expect(state.proofs).toBe(0);
    state.allowProof = false;
    expect((await put({ issuer: 'other' })).statusCode).toBe(400);
    expect(state.proofs).toBe(1);
    expect(state.rows.get('sso.issuer')).toBe('evtivity-csms');
  });

  it('lets no API key change the identity provider with one field', async () => {
    state.apiKey = true;
    const res = await put({ entryPoint: 'https://attacker.example/sso' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'SESSION_REQUIRED' });
    expect(state.rows.get('sso.entryPoint')).toBe('https://idp.example/sso');
  });

  it('checks again after another save, with one proof', async () => {
    state.onLock = () => {
      state.rows.set('sso.issuer', 'theirs');
      state.onLock = () => {};
    };
    const res = await put({ enabled: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(state.rows.get('sso.issuer')).toBe('theirs');
    expect(state.rows.get('sso.enabled')).toBe(true);
    expect(state.proofs).toBe(1);
  });

  it('refuses the switch on when another save emptied the address in between', async () => {
    state.onLock = () => {
      state.rows.set('sso.entryPoint', '');
      state.onLock = () => {};
    };
    const res = await put({ enabled: true });
    expect(res.statusCode).toBe(400);
    expect(state.rows.get('sso.enabled')).toBe(false);
  });
});

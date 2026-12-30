// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// DB mock helpers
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
    'insert',
    'update',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  chain['catch'] = (reject?: (r: unknown) => unknown) => Promise.resolve([]).catch(reject);
  return chain;
}

const proofState = vi.hoisted(() => ({ allow: true, apiKey: false, calls: 0 }));
// The certificate itself is checked in sso-certificate.test.ts.
vi.mock('../lib/sso-certificate.js', () => ({
  readSsoCertificate: () => ({ expiresAt: new Date('2126-01-01T00:00:00Z') }),
  ssoCertificateText: (value: string) => value,
}));
vi.mock('../lib/mfa-factor-proof.js', async () => {
  const { z } = await import('zod');
  return { factorProof: z.object({ kind: z.string() }).loose() };
});
vi.mock('../lib/session-proof.js', () => {
  return {
    sessionProofErrorFields: {},
    SESSION_PROOF_ERROR_CODES: ['VALIDATION_ERROR', 'INVALID_PASSWORD'],
    isApiKeyRequest: vi.fn(() => proofState.apiKey),
    requireSessionProof: vi.fn(
      async (
        _req: unknown,
        reply: { status: (n: number) => { send: (b: unknown) => unknown } },
      ) => {
        proofState.calls += 1;
        if (proofState.allow) return true;
        await reply
          .status(400)
          .send({ error: 'proof', code: 'VALIDATION_ERROR', proofKinds: ['password'] });
        return false;
      },
    ),
  };
});
const grantState = vi.hoisted(() => ({ allow: true }));
vi.mock('../lib/user-management-scope.js', () => ({
  canGrantPermissions: vi.fn(() => Promise.resolve(grantState.allow)),
}));
vi.mock('../lib/security-notice.js', () => ({ sendSecurityNotice: vi.fn() }));

vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);

vi.mock('../lib/checked-settings.js', async () =>
  (await import('./helpers/checked-settings-mock.js')).checkedSettingsMock(),
);

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    selectDistinct: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: vi.fn(() => makeChain()),
        insert: vi.fn(() => makeChain()),
        update: vi.fn(() => makeChain()),
        delete: vi.fn(() => makeChain()),
      };
      return fn(tx);
    }),
  },
  settings: {},
  roles: {},
  users: {},
  userPermissions: {},
  settingAuditLog: { _name: 'settingAuditLog' },
  writeAudit: vi.fn(() => Promise.resolve()),
  clearSsoSettingsCache: vi.fn(),
  getSsoConfig: vi.fn(() => Promise.resolve(null)),
  getRecaptchaConfig: vi.fn(() => Promise.resolve(null)),
  getMfaConfig: vi.fn(() =>
    Promise.resolve({
      emailEnabled: false,
      totpEnabled: false,
      smsEnabled: false,
      webauthnEnabled: true,
      passkeyLoginEnabled: false,
      requireDrivers: false,
    }),
  ),
  isRoamingEnabled: vi.fn(() => Promise.resolve(false)),
  isSupportAiEnabled: vi.fn(() => Promise.resolve(false)),
  getPasswordPolicy: vi.fn(() =>
    Promise.resolve({
      minLength: 14,
      requireUppercase: true,
      requireLowercase: false,
      requireNumber: true,
      requireSymbol: true,
    }),
  ),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  like: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  inArray: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
  between: vi.fn(),
}));

vi.mock('../middleware/rbac.js', () => ({
  authorize:
    () =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    },
}));

vi.mock('@evtivity/lib', () => ({
  tryParseJson: (text: string) => JSON.parse(text) as unknown,
  OCTT_PENDING_RESTORE_SETTING_KEY: 'octt.pendingRestore',
  permissionCatalog: { defaultsFor: vi.fn(() => ['stations:read']) },
  WEBHOOK_SIGNING_SECRET_KEY: 'notifications.webhookSigningSecretEnc',
  encryptString: vi.fn((value: string) => `encrypted:${value}`),
  decryptString: vi.fn((value: string) =>
    value.startsWith('encrypted:') ? value.slice('encrypted:'.length) : value,
  ),
}));

process.env['SETTINGS_ENCRYPTION_KEY'] = 'test-encryption-key-32chars!!!!!';

import { registerAuth } from '../plugins/auth.js';
import { ssoSettingsRoutes } from '../routes/sso-settings.js';
import { securityPublicRoutes } from '../routes/security-public.js';
import { getMfaConfig, getSsoConfig } from '@evtivity/database';

const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  ssoSettingsRoutes(app);
  securityPublicRoutes(app);
  await app.ready();
  return app;
}

// Imported once, not in the first test: loading the module graph can exceed the 5 s test timeout under load.
let libModule: typeof import('@evtivity/lib');
let databaseModule: typeof import('@evtivity/database');
beforeAll(async () => {
  libModule = await import('@evtivity/lib');
  databaseModule = await import('@evtivity/database');
}, 30_000);

describe('SSO Settings routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    vi.mocked(getSsoConfig).mockResolvedValue(null);
    proofState.allow = true;
    proofState.apiKey = false;
    proofState.calls = 0;
    grantState.allow = true;
  });

  // --- Auth requirements ---

  it('GET /sso/settings returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/sso/settings' });
    expect(response.statusCode).toBe(401);
  });

  it('PUT /sso/settings returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://example.com/sso',
        issuer: 'https://example.com',
        autoProvision: false,
        defaultRoleId: 'rol_000000000001',
        attributeMapping: { email: 'email' },
      },
    });
    expect(response.statusCode).toBe(401);
  });

  // --- GET /sso/settings ---

  it('GET /sso/settings never returns the cert, only that one is set (case 759)', async () => {
    setupDbResults([
      { key: 'sso.enabled', value: true },
      { key: 'sso.provider', value: 'okta' },
      { key: 'sso.entryPoint', value: 'https://example.com/sso' },
      { key: 'sso.issuer', value: 'https://example.com' },
      { key: 'sso.certEnc', value: 'encrypted:CERT_PLAINTEXT' },
      { key: 'sso.autoProvision', value: false },
      { key: 'sso.defaultRoleId', value: 'rol_000000000001' },
      { key: 'sso.attributeMapping', value: '{"email":"email"}' },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body['sso.certEnc']).toBeNull();
    expect(body['sso.certConfigured']).toBe(true);
    expect(response.body).not.toContain('CERT_PLAINTEXT');
    expect(body['sso.enabled']).toBe(true);
    expect(body['sso.provider']).toBe('okta');
  });

  it('GET /sso/settings says no cert is set when none is stored', async () => {
    setupDbResults([
      { key: 'sso.enabled', value: false },
      { key: 'sso.provider', value: 'custom' },
      { key: 'sso.entryPoint', value: '' },
      { key: 'sso.issuer', value: '' },
      { key: 'sso.certEnc', value: '' },
      { key: 'sso.autoProvision', value: false },
      { key: 'sso.defaultRoleId', value: '' },
      { key: 'sso.attributeMapping', value: '{}' },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body['sso.certEnc']).toBeNull();
    expect(body['sso.certConfigured']).toBe(false);
  });

  // --- PUT /sso/settings ---

  it('PUT /sso/settings stores settings and encrypts cert', async () => {
    // The stored read, the default role, then 8 upserts.
    setupDbResults([], [{ name: 'admin' }], [], [], [], [], [], [], [], []);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://example.com/sso',
        issuer: 'https://example.com',
        cert: 'PEM-CERT-DATA',
        autoProvision: true,
        defaultRoleId: 'rol_000000000001',
        attributeMapping: { email: 'email', firstName: 'givenName' },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);

    const { encryptString } = libModule;
    expect(encryptString).toHaveBeenCalledWith('PEM-CERT-DATA', expect.any(String));

    const { clearSsoSettingsCache } = databaseModule;
    expect(clearSsoSettingsCache).toHaveBeenCalled();
  });

  it('PUT /sso/settings without cert field does not overwrite existing cert', async () => {
    // The stored read, the default role, then 7 upserts (no cert).
    setupDbResults([], [{ name: 'operator' }], [], [], [], [], [], [], []);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'azure-ad',
        entryPoint: 'https://login.microsoftonline.com/sso',
        issuer: 'https://sts.windows.net/tenant',
        autoProvision: false,
        defaultRoleId: 'rol_000000000001',
        attributeMapping: {
          email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);

    const { encryptString } = libModule;
    // Since cert is omitted, encryptString should not have been called for cert data
    const calls = vi.mocked(encryptString).mock.calls;
    expect(calls.filter((c) => typeof c[0] === 'string' && c[0] !== 'PEM-CERT-DATA').length).toBe(
      0,
    );
  });

  it('PUT /sso/settings audits each changed key and never records the certificate', async () => {
    const { writeAudit } = databaseModule;
    vi.mocked(writeAudit).mockClear();
    // The before read, then 8 upserts.
    setupDbResults(
      [
        { key: 'sso.enabled', value: false },
        { key: 'sso.provider', value: 'okta' },
        { key: 'sso.entryPoint', value: 'https://example.com/sso' },
        { key: 'sso.issuer', value: 'https://example.com' },
        { key: 'sso.autoProvision', value: true },
        { key: 'sso.defaultRoleId', value: 'rol_000000000001' },
        { key: 'sso.attributeMapping', value: JSON.stringify({ email: 'email' }) },
        { key: 'sso.certEnc', value: 'encrypted:OLD' },
      ],
      [{ name: 'admin' }],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
      [],
    );
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://example.com/sso',
        issuer: 'https://example.com',
        cert: 'PEM-CERT-DATA',
        autoProvision: true,
        defaultRoleId: 'rol_000000000001',
        attributeMapping: { email: 'email' },
      },
    });
    expect(response.statusCode).toBe(200);
    const calls = vi.mocked(writeAudit).mock.calls;
    expect(calls.map((c) => (c[1] as { entityId: string }).entityId).sort()).toEqual([
      'sso.certEnc',
      'sso.enabled',
    ]);
    const enabled = calls.find((c) => (c[1] as { entityId: string }).entityId === 'sso.enabled');
    expect(enabled?.[0]).toEqual({ table: { _name: 'settingAuditLog' }, idColumn: 'setting_key' });
    expect(enabled?.[1]).toMatchObject({
      action: 'updated',
      actor: 'operator',
      actorUserId: VALID_USER_ID,
      before: { key: 'sso.enabled', value: false },
      after: { key: 'sso.enabled', value: true },
    });
    const cert = calls.find((c) => (c[1] as { entityId: string }).entityId === 'sso.certEnc');
    expect(cert?.[1]).toMatchObject({
      before: { key: 'sso.certEnc', configured: true },
      after: { key: 'sso.certEnc', configured: true },
    });
    expect(JSON.stringify(calls)).not.toContain('PEM-CERT-DATA');
    expect(JSON.stringify(calls)).not.toContain('encrypted:');
  });

  it('PUT /sso/settings asks a session for the proof when anything but the provider changes', async () => {
    proofState.allow = false;
    setupDbResults([{ key: 'sso.enabled', value: false }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://example.com/sso',
        issuer: 'https://example.com',
        autoProvision: false,
        defaultRoleId: '',
        attributeMapping: { email: 'email' },
      },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({ proofKinds: ['password'] });
    const { clearSsoSettingsCache } = databaseModule;
    vi.mocked(clearSsoSettingsCache).mockClear();
    expect(proofState.calls).toBe(1);
  });

  it('PUT /sso/settings refuses an API key that changes the identity provider', async () => {
    proofState.apiKey = true;
    setupDbResults([{ key: 'sso.entryPoint', value: 'https://example.com/sso' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://evil.example/sso',
        issuer: 'https://example.com',
        autoProvision: false,
        defaultRoleId: '',
        attributeMapping: { email: 'email' },
      },
    });
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).code).toBe('SESSION_REQUIRED');
  });

  it('PUT /sso/settings refuses an API key that changes the attribute mapping', async () => {
    proofState.apiKey = true;
    setupDbResults([
      { key: 'sso.entryPoint', value: 'https://example.com/sso' },
      { key: 'sso.issuer', value: 'https://example.com' },
      { key: 'sso.attributeMapping', value: '{"email":"email"}' },
    ]);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://example.com/sso',
        issuer: 'https://example.com',
        autoProvision: false,
        defaultRoleId: '',
        attributeMapping: { email: 'mail' },
      },
    });
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).code).toBe('SESSION_REQUIRED');
  });

  // Values an older version stored are checked when they change or when it is switched on.
  it.each([
    ['switches off with a bad address', { entryPoint: 'not a url' }, true, false, 200],
    ['switches off with a bad domain', { allowedDomains: ['@@'] }, true, false, 200],
    ['switches off without a default role', { autoProvision: true }, true, false, 200],
    [
      'switches off with a deleted role',
      { autoProvision: true, defaultRoleId: 'x' },
      true,
      false,
      200,
    ],
    ['keeps running with http', { entryPoint: 'http://idp.example.com/sso' }, true, true, 200],
    [
      'is not switched on with http',
      { entryPoint: 'http://idp.example.com/sso' },
      false,
      true,
      400,
    ],
  ])('PUT /sso/settings %s', async (_name, old, wasEnabled, enabled, status) => {
    const values = {
      provider: 'okta',
      entryPoint: 'https://idp.example.com/sso',
      issuer: 'csms',
      autoProvision: false,
      defaultRoleId: '',
      attributeMapping: {},
      allowedDomains: [] as string[],
      ...old,
    };
    setupDbResults([
      { key: 'sso.enabled', value: wasEnabled },
      ...Object.entries(values).map(([name, value]) => ({
        key: `sso.${name}`,
        value: name === 'attributeMapping' ? '{}' : value,
      })),
    ]);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: { ...values, enabled },
    });
    expect(response.statusCode, response.body).toBe(status);
  });

  it('PUT /sso/settings refuses the Finance Manager role as the default role', async () => {
    grantState.allow = true;
    setupDbResults([], [{ name: 'finance_manager' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://example.com/sso',
        issuer: 'https://example.com',
        autoProvision: true,
        defaultRoleId: 'rol_000000000005',
        attributeMapping: { email: 'email' },
      },
    });
    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.details).toEqual({ field: 'defaultRoleId' });
  });

  it('PUT /sso/settings refuses the Fleet Manager role as the default role', async () => {
    grantState.allow = true;
    setupDbResults([], [{ name: 'fleet_manager' }]);
    const response = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        provider: 'okta',
        entryPoint: 'https://example.com/sso',
        issuer: 'https://example.com',
        autoProvision: true,
        defaultRoleId: 'rol_000000000004',
        attributeMapping: { email: 'email' },
      },
    });
    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.details).toEqual({ field: 'defaultRoleId' });
  });

  it('PUT /sso/settings refuses a default role beyond the editor and an unknown one', async () => {
    const payload = {
      enabled: true,
      provider: 'okta',
      entryPoint: 'https://example.com/sso',
      issuer: 'https://example.com',
      autoProvision: true,
      defaultRoleId: 'rol_000000000009',
      attributeMapping: { email: 'email' },
    };
    grantState.allow = false;
    setupDbResults([], [{ name: 'admin' }]);
    const beyond = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    expect(beyond.statusCode).toBe(403);
    expect(JSON.parse(beyond.body)).toMatchObject({
      code: 'PERMISSIONS_EXCEED_OWN',
      details: { role: 'admin' },
    });
    setupDbResults([], []);
    const unknown = await app.inject({
      method: 'PUT',
      url: '/sso/settings',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    expect(unknown.statusCode).toBe(400);
    expect(proofState.calls).toBe(0);
  });

  // --- GET /security/public ---

  it('GET /security/public includes ssoEnabled field when SSO is configured', async () => {
    vi.mocked(getSsoConfig).mockResolvedValue({
      enabled: true,
      provider: 'okta',
      entryPoint: 'https://example.com/sso',
      issuer: 'https://example.com',
      cert: 'cert-data',
      autoProvision: false,
      defaultRoleId: 'rol_000000000001',
      attributeMapping: { email: 'email', firstName: 'firstName', lastName: 'lastName' },
      allowedDomains: [],
    });
    const response = await app.inject({ method: 'GET', url: '/security/public' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.ssoEnabled).toBe(true);
  });

  it('GET /security/public returns ssoEnabled: false when SSO disabled', async () => {
    vi.mocked(getSsoConfig).mockResolvedValue(null);
    const response = await app.inject({ method: 'GET', url: '/security/public' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.ssoEnabled).toBe(false);
  });

  it('GET /security/public says whether passkeys and passkey sign-in are on', async () => {
    const off = JSON.parse((await app.inject({ method: 'GET', url: '/security/public' })).body);
    expect(off).toMatchObject({ webauthnEnabled: true, passkeyLoginEnabled: false });

    const base = {
      emailEnabled: true,
      totpEnabled: true,
      smsEnabled: false,
      required: 'off' as const,
      requiredRoles: [],
    };
    vi.mocked(getMfaConfig).mockResolvedValueOnce({
      ...base,
      webauthnEnabled: true,
      passkeyLoginEnabled: true,
      requireDrivers: false,
    });
    const on = JSON.parse((await app.inject({ method: 'GET', url: '/security/public' })).body);
    expect(on).toMatchObject({ webauthnEnabled: true, passkeyLoginEnabled: true });

    // Passkey sign-in needs passkeys switched on.
    vi.mocked(getMfaConfig).mockResolvedValueOnce({
      ...base,
      webauthnEnabled: false,
      passkeyLoginEnabled: true,
      requireDrivers: false,
    });
    const blocked = JSON.parse((await app.inject({ method: 'GET', url: '/security/public' })).body);
    expect(blocked).toMatchObject({ webauthnEnabled: false, passkeyLoginEnabled: false });
  });

  it('GET /security/public returns the password policy and no session lifetimes', async () => {
    const response = await app.inject({ method: 'GET', url: '/security/public' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.passwordPolicy).toEqual({
      minLength: 14,
      requireUppercase: true,
      requireLowercase: false,
      requireNumber: true,
      requireSymbol: true,
    });
    expect(body.sessionLifetimes).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/AccessMinutes|RefreshDays/);
  });
});

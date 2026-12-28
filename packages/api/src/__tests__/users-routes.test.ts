// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';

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
    'onConflictDoNothing',
    'delete',
    'insert',
    'update',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  // The user row an edit locks is the one it read first.
  chain['for'] = vi.fn(() => Promise.resolve(dbResults[0] ?? []));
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

// The fresh proof itself is covered in session-proof.test.ts and 129-auth-attacks.
// The device cookie path is covered in 129-auth-attacks; here a browser without one.
vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);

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
vi.mock('../lib/session-proof.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/session-proof.js')>()),
  requireSessionProof: vi.fn(async () => true),
}));
vi.mock('../services/mfa-factor.service.js', () => {
  const countRecoveryCodes = vi.fn(async (_account: unknown) => 0);
  return {
    countRecoveryCodes,
    // The gates read both counts; tests set the recovery code count.
    mfaFactorCounts: vi.fn(async (account: unknown) => ({
      recoveryCodesRemaining: await countRecoveryCodes(account),
      passkeyCount: 0,
    })),
    recoveryCodesUsedUp: vi.fn(async () => false),
    consumeRecoveryCode: vi.fn(async () => ({ used: false, remaining: 0 })),
    issueRecoveryCodes: vi.fn(async () => []),
    deleteRecoveryCodes: vi.fn(async () => undefined),
    deleteWebauthnCredentials: vi.fn(async () => undefined),
  };
});
vi.mock('@evtivity/database', () => ({
  readMfaConfig: async () => ({
    config: await (await import('@evtivity/database')).getMfaConfig(),
    fallback: false,
  }),
  getSessionLifetimes: vi.fn(async () => ({
    ...(await import('@evtivity/lib/session-lifetimes')).DEFAULT_SESSION_LIFETIMES,
  })),
  getPasswordPolicy: vi.fn().mockResolvedValue({
    minLength: 12,
    requireUppercase: true,
    requireLowercase: true,
    requireNumber: true,
    requireSymbol: false,
  }),
  db: {
    select: vi.fn(() => makeChain()),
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
  client: vi.fn(() => Promise.resolve([])),
  users: {},
  roles: {},
  sites: {},
  refreshTokens: {},
  userTokens: {},
  userSiteAssignments: {},
  userFleetAssignments: {},
  fleets: {},
  isFleetEnabled: vi.fn(async () => true),
  userPermissions: {},
  getRecaptchaConfig: vi.fn().mockResolvedValue(null),
  getMfaConfig: vi.fn().mockResolvedValue({
    emailEnabled: true,
    totpEnabled: true,
    smsEnabled: false,
    required: 'off',
    requiredRoles: [],
  }),
  writeAudit: vi.fn().mockResolvedValue(undefined),
  siteAuditLog: {},
  stationAuditLog: {},
  driverAuditLog: {},
  fleetAuditLog: {},
  userAuditLog: {},
  vehicleAuditLog: {},
  supportCaseAuditLog: {},
  ocpiPartnerAuditLog: {},
  certificateAuditLog: {},
  roleAuditLog: {},
  apiKeyAuditLog: {},
  settingAuditLog: {},
  smartChargingTemplateAuditLog: {},
  configTemplateAuditLog: {},
  firmwareCampaignAuditLog: {},
  stationImageAuditLog: {},
  localAuthListAuditLog: {},
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  isNull: vi.fn(),
  ne: vi.fn(),
  ilike: vi.fn(),
  // `sql.raw` builds the sort direction of a sorted list.
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  inArray: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
  between: vi.fn(),
}));

vi.mock('argon2', () => ({
  default: {
    hash: vi.fn().mockResolvedValue('$argon2id$hashed'),
    verify: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('@evtivity/lib', () => ({
  getNotificationSettings: vi.fn().mockResolvedValue({
    smtp: {
      host: 'smtp.test',
      port: 587,
      username: 'test',
      password: 'test',
      from: 'test@test.com',
    },
    twilio: null,
    emailWrapperTemplate: null,
  }),
  sendEmail: vi.fn().mockResolvedValue(true),
  wrapEmailHtml: vi.fn().mockReturnValue('<html>wrapped</html>'),
  renderTemplate: vi.fn().mockResolvedValue({
    subject: 'Reset your password',
    body: 'Reset your password',
    html: '<p>Reset your password</p>',
  }),
  dispatchSystemNotification: vi.fn().mockResolvedValue(undefined),
  verifyRecaptcha: vi.fn().mockResolvedValue({ success: true }),
  decryptString: vi.fn().mockReturnValue('decrypted'),
  encryptString: vi.fn().mockReturnValue('encrypted'),
  generateTotpSecret: vi.fn().mockReturnValue('JBSWY3DPEHPK3PXP'),
  generateTotpUri: vi.fn().mockReturnValue('otpauth://totp/test'),
  verifyTotpCode: vi.fn().mockReturnValue(true),
  matchTotpStep: vi.fn().mockReturnValue(1),
  createMfaChallenge: vi.fn().mockResolvedValue({ challengeId: 1, code: '123456' }),
  createCappedMfaChallenge: vi.fn(async (c: unknown, o: unknown) =>
    (await import('@evtivity/lib')).createMfaChallenge(c as never, o as never),
  ),
  isMfaChallengeLimited: (r: object) => 'limited' in r,
  verifyMfaChallenge: vi.fn().mockResolvedValue('verified'),
  AI_EFFORTS: ['low', 'medium', 'high'],
  AI_PROVIDER_IDS: ['anthropic', 'openai', 'gemini', 'deepseek'],
  isAiEffort: (v: unknown): boolean => v === 'low' || v === 'medium' || v === 'high',
  permissionCatalog: {
    defaultsFor: (role: string | undefined): string[] =>
      role === 'admin' ? ['stations:read', 'stations:write'] : ['stations:read'],
    isKnown: (p: string): boolean => ['stations:read', 'stations:write'].includes(p),
    groups: () => [],
  },
  hasPermission: vi.fn().mockReturnValue(true),
  isSubsetOf: vi.fn().mockReturnValue(true),
}));

vi.mock('../services/session-renewal.service.js', () => ({
  renewableTokenOwner: vi.fn().mockResolvedValue(null),
  renewSession: vi.fn().mockResolvedValue({ status: 'refused' }),
}));
vi.mock('../services/refresh-token.service.js', () => ({
  createRefreshToken: vi
    .fn()
    .mockResolvedValue({ rawToken: 'mock-refresh-token', expiresAt: new Date() }),
  revokeRefreshToken: vi.fn().mockResolvedValue(undefined),
  revokeAllUserRefreshTokens: vi.fn().mockResolvedValue(undefined),
  revokeAllUserSessions: vi.fn().mockResolvedValue(undefined),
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
  selfService:
    (opts?: { allowApiKey?: boolean }) =>
    async (
      request: { jwtVerify: () => Promise<void>; user?: { isApiKey?: boolean } },
      reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
        return;
      }
      if (request.user?.isApiKey === true && opts?.allowApiKey !== true) {
        await reply.status(403).send({ error: 'Session required', code: 'SESSION_REQUIRED' });
      }
    },
  invalidatePermissionCache: vi.fn(),
  getEffectivePermissions: vi.fn().mockResolvedValue(['stations:read', 'stations:write']),
}));

vi.mock('../lib/operator-session.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/operator-session.js')>();
  return {
    ...actual,
    passwordAuthBlocked: vi.fn().mockResolvedValue(false),
    ssoManagedUser: vi.fn().mockResolvedValue(false),
    bumpSessionVersion: vi.fn().mockResolvedValue(1),
    endUserSessions: vi.fn().mockResolvedValue(1),
    announceSessionChange: vi.fn(),
  };
});

vi.mock('../lib/phone-change.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/phone-change.js')>()),
  checkPhoneChange: vi.fn(async () => null),
}));
vi.mock('../lib/sign-in-backoff.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/sign-in-backoff.js')>();
  return {
    ...actual,
    takeSignInAttempt: vi.fn(async (account: unknown, factor: unknown) => ({
      granted: true,
      account,
      factor,
      failures: 1,
      lockedUntil: null,
    })),
    recordAttemptFailure: vi.fn().mockResolvedValue(null),
    clearSignInFailures: vi.fn().mockResolvedValue(undefined),
    acceptTotpStep: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('../services/user-status.service.js', () => ({
  USER_EMAIL_LINK_TYPES: ['password_reset'],
  applyUserDeactivation: vi.fn().mockResolvedValue(undefined),
  revokeUserEmailLinks: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/password-changed-notice.js', () => ({
  sendPasswordChangedNotice: vi.fn(),
}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  invalidateSiteAccessCache: vi.fn(),
}));

import { registerAuth } from '../plugins/auth.js';
import { userRoutes } from '../routes/users.js';
import * as argon2Module from 'argon2';
import { writeAudit } from '@evtivity/database';
import { authFailuresTotal } from '../plugins/metrics.js';

const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie, { secret: 'test-cookie-secret-12345' });
  await registerAuth(app);
  userRoutes(app);
  await app.ready();
  return app;
}

describe('User routes', () => {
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
    vi.mocked(writeAudit).mockClear();
  });

  // --- Auth requirements ---

  it('GET /v1/users returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/users' });
    expect(response.statusCode).toBe(401);
  });

  it('GET /v1/users/me returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/users/me' });
    expect(response.statusCode).toBe(401);
  });

  it('POST /v1/users returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/users',
      payload: { email: 'test@example.com', password: 'TestPassword1', roleId: VALID_ROLE_ID },
    });
    expect(response.statusCode).toBe(401);
  });

  it('GET /v1/roles returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/roles' });
    expect(response.statusCode).toBe(401);
  });

  // --- Schema validation ---

  it('POST /v1/auth/login rejects empty body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: {},
    });
    expect(response.statusCode).toBe(400);
  });

  it('POST /v1/auth/login rejects invalid email', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'not-an-email', password: 'TestPassword1' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('POST /v1/users rejects missing email', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/users',
      headers: { authorization: `Bearer ${token}` },
      payload: { roleId: VALID_ROLE_ID },
    });
    expect(response.statusCode).toBe(400);
  });

  it('POST /v1/users rejects invalid roleId', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/users',
      headers: { authorization: `Bearer ${token}` },
      payload: { email: 'test@example.com', password: 'TestPassword1', roleId: 'not-a-nanoid' },
    });
    expect(response.statusCode).toBe(400);
  });

  // --- Happy paths ---

  it('POST /v1/auth/login returns token on valid credentials', async () => {
    // First query: user lookup
    // Second query: role lookup
    // Third query: update lastLoginAt
    setupDbResults(
      [
        {
          id: VALID_USER_ID,
          email: 'admin@example.com',
          passwordHash: '$argon2id$hashed',
          firstName: 'Admin',
          lastName: 'User',
          roleId: VALID_ROLE_ID,
          isActive: true,
          mustResetPassword: false,
          language: 'en',
          timezone: 'America/New_York',
          mfaEnabled: false,
          mfaMethod: null,
          totpSecretEnc: null,
        },
      ],
      [{ id: VALID_USER_ID, name: 'admin' }],
      [{ id: VALID_USER_ID }],
    );
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'admin@example.com', password: 'TestPassword1' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('token');
    expect(body).toHaveProperty('user');
    expect(body.user.email).toBe('admin@example.com');
    expect(body).toHaveProperty('role');
    expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
      expect.objectContaining({ idColumn: 'user_id' }),
      expect.objectContaining({
        entityId: VALID_USER_ID,
        action: 'login_succeeded',
        actor: 'operator',
        actorUserId: VALID_USER_ID,
        after: expect.objectContaining({ method: 'password', ip: '127.0.0.1' }),
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('POST /v1/auth/login records a failed login on the account for a wrong password', async () => {
    vi.mocked(argon2Module.default.verify).mockResolvedValueOnce(false);
    setupDbResults([
      {
        id: VALID_USER_ID,
        email: 'admin@example.com',
        passwordHash: '$argon2id$hashed',
        firstName: 'Admin',
        lastName: 'User',
        roleId: VALID_ROLE_ID,
        isActive: true,
        mustResetPassword: false,
        language: 'en',
        timezone: 'America/New_York',
        mfaEnabled: false,
        mfaMethod: null,
        totpSecretEnc: null,
      },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'admin@example.com', password: 'WrongPassword1' },
    });
    expect(response.statusCode).toBe(401);
    expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
      expect.objectContaining({ idColumn: 'user_id' }),
      expect.objectContaining({
        entityId: VALID_USER_ID,
        action: 'login_failed',
        actor: 'system',
        actorLabel: 'login',
        notes: 'bad_password',
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(JSON.stringify(vi.mocked(writeAudit).mock.calls)).not.toContain('WrongPassword1');
  });

  it('POST /v1/auth/login returns 401 when user not found', async () => {
    setupDbResults([]);
    authFailuresTotal.reset();
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'nonexistent@example.com', password: 'TestPassword1' },
    });
    expect(response.statusCode).toBe(401);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('INVALID_CREDENTIALS');
    // No account to key on: access_logs holds the attempt.
    expect(vi.mocked(writeAudit)).not.toHaveBeenCalled(); // The metric still counts the try.
    const { values } = await authFailuresTotal.get();
    expect(values).toEqual([
      expect.objectContaining({
        value: 1,
        labels: { realm: 'operator', method: 'password', reason: 'unknown_account' },
      }),
    ]);
  });

  it('GET /v1/users/me returns current user profile', async () => {
    // First query: user
    // Second query: role
    setupDbResults(
      [
        {
          id: VALID_USER_ID,
          email: 'admin@example.com',
          firstName: 'Admin',
          lastName: 'User',
          roleId: VALID_ROLE_ID,
          isActive: true,
          mustResetPassword: false,
          language: 'en',
          timezone: 'America/New_York',
          themePreference: 'light',
          uiTheme: 'default',
          lastLoginAt: null,
          createdAt: '2025-01-01T00:00:00Z',
        },
      ],
      [{ id: VALID_USER_ID, name: 'admin' }],
    );
    const response = await app.inject({
      method: 'GET',
      url: '/users/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.email).toBe('admin@example.com');
    expect(body).toHaveProperty('role');
    expect(body.role.name).toBe('admin');
  });

  it('GET /v1/users/me returns 404 when user not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'GET',
      url: '/users/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('USER_NOT_FOUND');
  });

  it('GET /v1/users returns paginated user list', async () => {
    // data query and count query run in parallel via Promise.all
    // Both resolve from the same dbResults sequence
    setupDbResults(
      [
        {
          id: VALID_USER_ID,
          email: 'user1@example.com',
          firstName: 'User',
          lastName: 'One',
          phone: null,
          roleId: VALID_ROLE_ID,
          isActive: true,
          mustResetPassword: false,
          hasAllSiteAccess: false,
          language: 'en',
          timezone: 'America/New_York',
          themePreference: 'light',
          uiTheme: 'default',
          lastLoginAt: null,
          createdAt: '2025-01-01T00:00:00Z',
        },
      ],
      [{ count: 1 }],
      // site assignment counts
      [],
    );
    const response = await app.inject({
      method: 'GET',
      url: '/users',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('data');
    expect(body).toHaveProperty('total');
    expect(Array.isArray(body.data)).toBe(true);
  });

  it('GET /v1/users accepts every sort key in both directions', async () => {
    for (const sort of ['name', 'email', 'role', 'status', 'lastLoginAt', 'createdAt']) {
      for (const order of ['asc', 'desc']) {
        setupDbResults([], [{ count: 0 }]);
        const response = await app.inject({
          method: 'GET',
          url: `/users?sort=${sort}&order=${order}&status=active`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode, `${sort} ${order}`).toBe(200);
      }
    }
  });

  it('GET /v1/users refuses a sort key it does not offer and an unknown order', async () => {
    for (const query of ['sort=id', 'sort=users.id', 'sort=siteAccess', 'sort=name&order=up']) {
      const response = await app.inject({
        method: 'GET',
        url: `/users?${query}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode, query).toBe(400);
    }
  });

  it('POST /v1/users creates a new user and sends invite email', async () => {
    // 1: duplicate-email pre-check (no duplicate)
    // 2: roleId pre-check (role exists)
    // 3: insert user returning row
    // 4: insert token
    setupDbResults(
      [],
      [{ id: VALID_ROLE_ID }],
      [
        {
          id: VALID_USER_ID,
          email: 'newuser@example.com',
          firstName: 'New',
          lastName: 'User',
          roleId: VALID_ROLE_ID,
        },
      ],
      [],
    );
    const response = await app.inject({
      method: 'POST',
      url: '/users',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        email: 'newuser@example.com',
        firstName: 'New',
        lastName: 'User',
        roleId: VALID_ROLE_ID,
      },
    });
    expect(response.statusCode).toBe(201);
    const body = JSON.parse(response.body);
    expect(body.email).toBe('newuser@example.com');
  });

  it('GET /v1/users/:id returns a user by id', async () => {
    setupDbResults(
      [
        {
          id: VALID_USER_ID,
          email: 'user@example.com',
          firstName: 'Test',
          lastName: 'User',
          phone: null,
          roleId: VALID_ROLE_ID,
          isActive: true,
          mustResetPassword: false,
          language: 'en',
          timezone: 'America/New_York',
          themePreference: 'light',
          uiTheme: 'default',
          lastLoginAt: null,
          createdAt: '2025-01-01T00:00:00Z',
        },
      ],
      // site assignments
      [],
      // permissions
      [],
    );
    const response = await app.inject({
      method: 'GET',
      url: `/users/${VALID_USER_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.email).toBe('user@example.com');
  });

  it('GET /v1/users/:id returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'GET',
      url: `/users/${VALID_USER_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('USER_NOT_FOUND');
  });

  it('PATCH /v1/users/:id updates a user', async () => {
    const otherId = 'usr_000000000002';
    const userRow = {
      id: otherId,
      email: 'user@example.com',
      firstName: 'Updated',
      lastName: 'User',
      phone: null,
      roleId: VALID_ROLE_ID,
      isActive: true,
      mustResetPassword: false,
      language: 'en',
      timezone: 'America/New_York',
      themePreference: 'light',
      uiTheme: 'default',
      lastLoginAt: null,
      createdAt: '2025-01-01T00:00:00Z',
    };
    setupDbResults(
      // before SELECT
      [userRow],
      // update returning
      [userRow],
      // site assignments
      [],
      // permissions
      [],
    );
    const response = await app.inject({
      method: 'PATCH',
      url: `/users/${otherId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { firstName: 'Updated' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.firstName).toBe('Updated');
  });

  it('PATCH /v1/users/:id blocks self-edit of roleId', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/users/${VALID_USER_ID}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { roleId: 'rol_000000000002' },
    });
    expect(response.statusCode).toBe(403);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SELF_EDIT_FORBIDDEN');
  });

  it('PATCH /v1/users/:id blocks self-edit of isActive', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/users/${VALID_USER_ID}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { isActive: false },
    });
    expect(response.statusCode).toBe(403);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SELF_EDIT_FORBIDDEN');
  });

  it('PATCH /v1/users/:id blocks self-edit of hasAllSiteAccess', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/users/${VALID_USER_ID}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { hasAllSiteAccess: true },
    });
    expect(response.statusCode).toBe(403);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SELF_EDIT_FORBIDDEN');
  });

  it('PATCH /v1/users/:id allows self-edit of name, language, timezone, theme', async () => {
    const userRow = {
      id: VALID_USER_ID,
      email: 'test@test.com',
      firstName: 'NewFirst',
      lastName: 'NewLast',
      phone: null,
      roleId: 'rol_1',
      isActive: true,
      language: 'es',
      timezone: 'Europe/Madrid',
      themePreference: 'dark',
      uiTheme: 'default',
      hasAllSiteAccess: false,
      lastLoginAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      mustResetPassword: false,
    };
    setupDbResults(
      // before SELECT
      [userRow],
      // update returning
      [userRow],
      // site assignments
      [],
      // permissions
      [],
    );
    const response = await app.inject({
      method: 'PATCH',
      url: `/users/${VALID_USER_ID}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        firstName: 'NewFirst',
        lastName: 'NewLast',
        language: 'es',
        timezone: 'Europe/Madrid',
        themePreference: 'dark',
      },
    });
    expect(response.statusCode).toBe(200);
  });

  it('PATCH /v1/users/:id refuses an unknown timezone with 400 VALIDATION_ERROR', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/users/${VALID_USER_ID}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { timezone: 'Not/A_Zone' },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).code).toBe('VALIDATION_ERROR');
  });

  it('PATCH /v1/users/:id returns 404 when user not found', async () => {
    const otherId = 'usr_000000000099';
    setupDbResults([]);
    const response = await app.inject({
      method: 'PATCH',
      url: `/users/${otherId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { firstName: 'Updated' },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('USER_NOT_FOUND');
  });

  it('POST /v1/users/:id/reset-password refuses the own account', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/users/${VALID_USER_ID}/reset-password`,
      headers: { authorization: `Bearer ${token}` },
      payload: { password: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).code).toBe('SELF_EDIT_FORBIDDEN');
  });

  it('POST /v1/users/:id/reset-password resets password', async () => {
    // The target's permissions (within the actor's), then the update.
    setupDbResults([{ permission: 'stations:read' }], [{ id: 'usr_000000000077' }]);
    const response = await app.inject({
      method: 'POST',
      url: `/users/usr_000000000077/reset-password`,
      headers: { authorization: `Bearer ${token}` },
      payload: { password: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
  });

  it('POST /v1/users/:id/reset-password returns 404 when user not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'POST',
      url: `/users/usr_000000000077/reset-password`,
      headers: { authorization: `Bearer ${token}` },
      payload: { password: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('USER_NOT_FOUND');
  });

  it('POST /v1/users/me/change-password changes password', async () => {
    // First query: get current user with passwordHash
    // Second query: update passwordHash
    setupDbResults(
      [{ id: VALID_USER_ID, passwordHash: '$argon2id$hashed' }],
      [{ id: VALID_USER_ID }],
    );
    const response = await app.inject({
      method: 'POST',
      url: '/users/me/change-password',
      headers: { authorization: `Bearer ${token}` },
      payload: { currentPassword: 'OldPassword1', newPassword: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
  });

  it('POST /v1/users/me/change-password returns 404 when user not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'POST',
      url: '/users/me/change-password',
      headers: { authorization: `Bearer ${token}` },
      payload: { currentPassword: 'OldPassword1', newPassword: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('USER_NOT_FOUND');
  });

  it('GET /v1/roles returns list of roles', async () => {
    setupDbResults([
      { id: VALID_USER_ID, name: 'admin' },
      { id: 'rol_000000000002', name: 'operator' },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: '/roles',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBe(2);
  });

  // --- Forgot password ---

  it('POST /v1/auth/forgot-password returns success even for nonexistent email', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/forgot-password',
      payload: { email: 'nonexistent@example.com' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
  });

  it('POST /v1/auth/forgot-password returns success for existing user', async () => {
    // 1: user lookup, 2: revoke old tokens, 3: insert new token
    setupDbResults([{ id: VALID_USER_ID }], [], []);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/forgot-password',
      payload: { email: 'admin@example.com' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
  });

  it('POST /v1/auth/forgot-password rejects invalid email', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/forgot-password',
      payload: { email: 'not-valid' },
    });
    expect(response.statusCode).toBe(400);
  });

  // --- Reset password ---

  it('POST /v1/auth/reset-password resets password with valid token', async () => {
    // 1: guarded consume of the link, 2: user status, 3: password write
    setupDbResults(
      [{ userId: VALID_USER_ID }],
      [{ isActive: true, authSource: 'password' }],
      [{ id: VALID_USER_ID }],
    );
    const response = await app.inject({
      method: 'POST',
      url: '/auth/reset-password',
      payload: { token: 'a'.repeat(64), password: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
    expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
      expect.objectContaining({ idColumn: 'user_id' }),
      expect.objectContaining({
        entityId: VALID_USER_ID,
        action: 'password_reset',
        actor: 'operator',
        after: expect.objectContaining({ method: 'reset_token' }),
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('POST /v1/auth/reset-password returns 400 for invalid token', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/reset-password',
      payload: { token: 'invalid-token', password: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('INVALID_TOKEN');
  });

  it('POST /v1/auth/reset-password returns 400 for expired token', async () => {
    // The consume matches only an unexpired link (expires_at > now() in SQL).
    setupDbResults([]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/reset-password',
      payload: { token: 'a'.repeat(64), password: 'NewPassword1' },
    });
    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('INVALID_TOKEN');
  });

  it('POST /v1/auth/reset-password rejects short password', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/reset-password',
      payload: { token: 'a'.repeat(64), password: 'short' },
    });
    expect(response.statusCode).toBe(400);
  });

  // --- Force change password ---

  it('POST /v1/auth/force-change-password returns 401 when user not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/force-change-password',
      payload: {
        email: 'nobody@example.com',
        currentPassword: 'OldPassword1',
        newPassword: 'NewPassword1',
      },
    });
    expect(response.statusCode).toBe(401);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('INVALID_CREDENTIALS');
  });

  it('POST /v1/auth/force-change-password answers 401 when no reset is required', async () => {
    setupDbResults([
      {
        id: VALID_USER_ID,
        email: 'admin@example.com',
        passwordHash: '$argon2id$hashed',
        firstName: 'Admin',
        lastName: 'User',
        roleId: VALID_ROLE_ID,
        isActive: true,
        mustResetPassword: false,
        language: 'en',
        timezone: 'America/New_York',
        themePreference: 'light',
        uiTheme: 'default',
        mfaEnabled: false,
        mfaMethod: null,
        totpSecretEnc: null,
      },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/force-change-password',
      payload: {
        email: 'admin@example.com',
        currentPassword: 'OldPassword1',
        newPassword: 'NewPassword1',
      },
    });
    // Every refusal answers the same, so the route tells nothing about the account.
    expect(response.statusCode).toBe(401);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('INVALID_CREDENTIALS');
  });

  it('POST /v1/auth/force-change-password answers 401 for a disabled account', async () => {
    setupDbResults([
      {
        id: VALID_USER_ID,
        email: 'admin@example.com',
        passwordHash: '$argon2id$hashed',
        firstName: 'Admin',
        lastName: 'User',
        roleId: VALID_ROLE_ID,
        isActive: false,
        mustResetPassword: true,
        language: 'en',
        timezone: 'America/New_York',
        themePreference: 'light',
        uiTheme: 'default',
        mfaEnabled: false,
        mfaMethod: null,
        totpSecretEnc: null,
      },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/force-change-password',
      payload: {
        email: 'admin@example.com',
        currentPassword: 'OldPassword1',
        newPassword: 'NewPassword1',
      },
    });
    expect(response.statusCode).toBe(401);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('INVALID_CREDENTIALS');
  });

  it('POST /v1/auth/force-change-password returns 401 when current password wrong', async () => {
    const argon2 = argon2Module;
    vi.mocked(argon2.default.verify).mockResolvedValueOnce(false);
    setupDbResults([
      {
        id: VALID_USER_ID,
        email: 'admin@example.com',
        passwordHash: '$argon2id$hashed',
        firstName: 'Admin',
        lastName: 'User',
        roleId: VALID_ROLE_ID,
        isActive: true,
        mustResetPassword: true,
        language: 'en',
        timezone: 'America/New_York',
        themePreference: 'light',
        uiTheme: 'default',
        mfaEnabled: false,
        mfaMethod: null,
        totpSecretEnc: null,
      },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/auth/force-change-password',
      payload: {
        email: 'admin@example.com',
        currentPassword: 'wrongpassword',
        newPassword: 'NewPassword1',
      },
    });
    expect(response.statusCode).toBe(401);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('INVALID_CREDENTIALS');
  });

  it('POST /v1/auth/force-change-password succeeds and returns token', async () => {
    // 1: user lookup, 2: update password, 3: role lookup, 4: update lastLoginAt
    setupDbResults(
      [
        {
          id: VALID_USER_ID,
          email: 'admin@example.com',
          passwordHash: '$argon2id$hashed',
          firstName: 'Admin',
          lastName: 'User',
          roleId: VALID_ROLE_ID,
          isActive: true,
          mustResetPassword: true,
          language: 'en',
          timezone: 'America/New_York',
          themePreference: 'light',
          uiTheme: 'default',
          mfaEnabled: false,
          mfaMethod: null,
          totpSecretEnc: null,
        },
      ],
      [{ id: VALID_USER_ID }],
      [{ id: VALID_ROLE_ID, name: 'admin' }],
      [{ id: VALID_USER_ID }],
    );
    const response = await app.inject({
      method: 'POST',
      url: '/auth/force-change-password',
      payload: {
        email: 'admin@example.com',
        currentPassword: 'OldPassword1',
        newPassword: 'NewPassword1',
      },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('token');
    expect(body).toHaveProperty('user');
    expect(body.user.email).toBe('admin@example.com');
    expect(body).toHaveProperty('role');
    expect(body.role.name).toBe('admin');
  });
});

describe('PUT /v1/users/:id/permissions response schema', () => {
  it('documents SELF_EDIT_FORBIDDEN on 403, which the route sends for the own user', async () => {
    const app = Fastify();
    let forbidden: unknown;
    app.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      if (route.url === '/users/:id/permissions' && methods.includes('PUT')) {
        forbidden = (route.schema?.response as Record<number, unknown> | undefined)?.[403];
      }
    });
    await app.register(cookie, { secret: 'test-cookie-secret-12345' });
    await registerAuth(app);
    userRoutes(app);
    await app.ready();
    const serialized = JSON.stringify(forbidden);
    expect(serialized).toContain('"SELF_EDIT_FORBIDDEN"');
    expect(serialized).toContain('"FORBIDDEN"');
    await app.close();
  });
});

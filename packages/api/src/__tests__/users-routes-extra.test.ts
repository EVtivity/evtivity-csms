// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';

// --- DB mock that records every query chain -------------------------------

interface ChainCall {
  method: string;
  args: unknown[];
}
interface DbOp {
  kind: 'select' | 'insert' | 'update' | 'delete';
  table: string | undefined;
  calls: ChainCall[];
}

interface MockState {
  results: unknown[][];
  index: number;
  /** What the lock of an edit finds instead of the row read first. */
  lockedUser: unknown[] | null;
  ops: DbOp[];
  cfg: Record<string, unknown>;
  publish: null | ((channel: string, message: string) => Promise<void>);
}

const state = vi.hoisted(
  (): MockState => ({ results: [], index: 0, lockedUser: null, ops: [], cfg: {}, publish: null }),
);
// When true, readMfaConfig answers the code defaults with fallback set: the settings read failed.
const mfaRead = vi.hoisted(() => ({ fails: false }));

function setupDbResults(...results: unknown[][]): void {
  state.results = results;
  state.index = 0;
  state.lockedUser = null;
}

function tableName(arg: unknown): string | undefined {
  if (arg != null && typeof arg === 'object') {
    const name = (arg as Record<string, unknown>)['__table'];
    return typeof name === 'string' ? name : undefined;
  }
  return undefined;
}

function makeChain(kind: DbOp['kind'], firstArg: unknown): Record<string, unknown> {
  const op: DbOp = { kind, table: kind === 'select' ? undefined : tableName(firstArg), calls: [] };
  state.ops.push(op);
  const chain: Record<string, unknown> = {};
  const methods = [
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
    'for',
  ];
  for (const m of methods) {
    chain[m] = (...args: unknown[]) => {
      op.calls.push({ method: m, args });
      if (m === 'from') op.table = tableName(args[0]);
      return chain;
    };
  }
  // The user row an edit locks is the one it read first, unless a test says otherwise.
  const locksUser = (): boolean =>
    op.table === 'users' &&
    'mustResetPassword' in ((firstArg ?? {}) as Record<string, unknown>) &&
    op.calls.some((c) => c.method === 'for');
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (locksUser()) {
      return Promise.resolve(state.lockedUser ?? state.results[0]).then(resolve, reject);
    }
    if (!awaited) {
      awaited = true;
      const r = state.results[state.index] ?? [];
      state.index++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  return chain;
}

function opsFor(kind: DbOp['kind'], table: string): DbOp[] {
  return state.ops.filter((o) => o.kind === kind && o.table === table);
}

function argOf(op: DbOp | undefined, method: string): unknown {
  return op?.calls.find((c) => c.method === method)?.args[0];
}

// Security notices are fire-and-forget; their dispatch has its own test.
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
vi.mock('../lib/security-notice.js', () => ({
  sendSecurityNotice: vi.fn(),
  notifySecurityChange: vi.fn(async () => null),
  factorFlags: (factor: string) => ({ factorPasskey: factor === 'passkey' }),
}));

// The fresh proof itself is covered in session-proof.test.ts and 129-auth-attacks.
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
    countWebauthnCredentials: vi.fn(async () => 0),
    consumeRecoveryCode: vi.fn(async () => ({ used: false, remaining: 0 })),
    issueRecoveryCodes: vi.fn(async () => []),
    deleteRecoveryCodes: vi.fn(async () => undefined),
    deleteWebauthnCredentials: vi.fn(async () => undefined),
  };
});
vi.mock('@evtivity/database', () => {
  const table = (name: string) =>
    new Proxy(
      { __table: name },
      {
        get: (_t, prop) => {
          if (prop === '__table') return name;
          if (typeof prop !== 'string' || prop === 'then') return undefined;
          return `${name}.${prop}`;
        },
      },
    );
  const db: Record<string, unknown> = {
    select: vi.fn((arg?: unknown) => makeChain('select', arg)),
    insert: vi.fn((arg: unknown) => makeChain('insert', arg)),
    update: vi.fn((arg: unknown) => makeChain('update', arg)),
    delete: vi.fn((arg: unknown) => makeChain('delete', arg)),
    execute: vi.fn(() => Promise.resolve([])),
  };
  // A transaction runs its callback on the same recording mock.
  db['transaction'] = vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(db));
  return {
    readMfaConfig: async () => ({
      config: await (await import('@evtivity/database')).getMfaConfig(),
      fallback: mfaRead.fails,
    }),
    getSessionLifetimes: vi.fn(async () => ({
      ...(await import('@evtivity/lib/session-lifetimes')).DEFAULT_SESSION_LIFETIMES,
    })),
    db,
    client: vi.fn(() => Promise.resolve([])),
    users: table('users'),
    roles: table('roles'),
    sites: table('sites'),
    drivers: table('drivers'),
    refreshTokens: table('refreshTokens'),
    userTokens: table('userTokens'),
    userSiteAssignments: table('userSiteAssignments'),
    userFleetAssignments: table('userFleetAssignments'),
    fleets: table('fleets'),
    isFleetEnabled: vi.fn(async () => true),
    userPermissions: table('userPermissions'),
    userNotificationPreferences: table('userNotificationPreferences'),
    chatbotAiConfigs: table('chatbotAiConfigs'),
    userAuditLog: table('userAuditLog'),
    OCTT_API_KEY_NAME: 'octt',
    getRecaptchaConfig: vi.fn().mockResolvedValue(null),
    getMfaConfig: vi.fn().mockResolvedValue({
      emailEnabled: true,
      totpEnabled: true,
      smsEnabled: true,
      required: 'off',
      requiredRoles: [],
      webauthnEnabled: true,
      passkeyLoginEnabled: false,
      requireDrivers: false,
    }),
    getPasswordPolicy: vi.fn(),
    writeAudit: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((a: unknown, b: unknown) => ['eq', a, b]),
  and: vi.fn((...a: unknown[]) => ['and', ...a]),
  or: vi.fn((...a: unknown[]) => ['or', ...a]),
  isNull: vi.fn((a: unknown) => ['isNull', a]),
  ne: vi.fn((a: unknown, b: unknown) => ['ne', a, b]),
  ilike: vi.fn((a: unknown, b: unknown) => ['ilike', a, b]),
  inArray: vi.fn((a: unknown, b: unknown) => ['inArray', a, b]),
  desc: vi.fn((a: unknown) => ['desc', a]),
  sql: vi.fn(() => 'sql'),
  notExists: vi.fn((a: unknown) => ['notExists', a]),
  exists: vi.fn((a: unknown) => ['exists', a]),
  notInArray: vi.fn((a: unknown, b: unknown) => ['notInArray', a, b]),
}));

vi.mock('argon2', () => ({
  default: {
    hash: vi.fn().mockResolvedValue('$argon2id$hashed'),
    verify: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('@evtivity/lib', () => ({
  settingText: (value: unknown) => (typeof value === 'string' ? value : null),
  getNotificationSettings: vi.fn(),
  sendEmail: vi.fn(),
  wrapEmailHtml: vi.fn().mockReturnValue('<html>wrapped</html>'),
  renderTemplate: vi.fn(),
  dispatchSystemNotification: vi.fn().mockResolvedValue(undefined),
  decryptString: vi.fn(),
  encryptString: vi.fn((plain: string) => `enc(${plain})`),
  generateTotpSecret: vi.fn().mockReturnValue('JBSWY3DPEHPK3PXP'),
  generateTotpUri: vi.fn().mockReturnValue('otpauth://totp/EVtivity:op@example.com'),
  verifyTotpCode: vi.fn(),
  matchTotpStep: vi.fn(),
  createMfaChallenge: vi.fn(),
  createCappedMfaChallenge: vi.fn(async (c: unknown, o: unknown) =>
    (await import('@evtivity/lib')).createMfaChallenge(c as never, o as never),
  ),
  isMfaChallengeLimited: (r: object) => 'limited' in r,
  verifyMfaChallenge: vi.fn(),
  verifyRecaptcha: vi.fn().mockResolvedValue({ success: true }),
  redactSensitiveNotificationContent: vi.fn((s: string) => `redacted(${s})`),
  recordNotificationAttempt: vi.fn().mockResolvedValue(undefined),
  isSubsetOf: (subset: string[], superset: string[]): boolean =>
    subset.every((p) => superset.includes(p)),
  AI_EFFORTS: ['low', 'medium', 'high'],
  AI_PROVIDER_IDS: ['anthropic', 'openai', 'gemini', 'deepseek'],
  isAiEffort: (v: unknown): boolean => v === 'low' || v === 'medium' || v === 'high',
  fleetUserPermissionsOutside: (perms: string[]): string[] =>
    perms.filter(
      (p) =>
        ![
          'fleets:read',
          'sessions:read',
          'payments:read',
          'fleetCards:read',
          'fleetCards:write',
        ].includes(p),
    ),
  permissionCatalog: {
    defaultsFor: (role: string | undefined): string[] =>
      role === 'admin'
        ? ['users:read', 'users:write', 'stations:read']
        : role === 'viewer'
          ? ['stations:read']
          : role === 'fleet_manager'
            ? [
                'fleets:read',
                'sessions:read',
                'payments:read',
                'fleetCards:read',
                'fleetCards:write',
              ]
            : ['stations:read', 'stations:write'],
    isKnown: (p: string): boolean =>
      [
        'users:read',
        'users:write',
        'stations:read',
        'stations:write',
        'fleets:read',
        'sessions:read',
        'payments:read',
        'fleetCards:read',
        'fleetCards:write',
      ].includes(p),
    groups: () => [
      {
        resource: 'users',
        kind: 'page',
        labelKey: 'users.permissionGroups.users',
        permissions: ['users:read', 'users:write'],
      },
      {
        resource: 'settings.system',
        kind: 'settings',
        labelKey: 'users.permissionGroups.settings.system',
        permissions: ['settings.system:read', 'settings.system:write'],
      },
    ],
  },
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({
    publish: (channel: string, message: string) =>
      state.publish != null ? state.publish(channel, message) : Promise.resolve(),
  }),
}));

vi.mock('../services/session-renewal.service.js', () => ({
  renewableTokenOwner: vi.fn().mockResolvedValue(null),
  renewSession: vi.fn().mockResolvedValue({ status: 'refused' }),
}));
vi.mock('../services/refresh-token.service.js', () => ({
  createRefreshToken: vi.fn(),
  revokeRefreshToken: vi.fn().mockResolvedValue(undefined),
  revokeAllUserRefreshTokens: vi.fn().mockResolvedValue(undefined),
  revokeAllUserSessions: vi.fn().mockResolvedValue(undefined),
}));

const ALL_MOCK_PERMISSIONS = ['users:read', 'users:write', 'stations:read', 'stations:write'];
const actorPermissions = vi.hoisted(() => ({
  value: ['users:read', 'users:write', 'stations:read', 'stations:write'],
}));

vi.mock('../middleware/rbac.js', async () => {
  const lib = await vi.importActual<typeof import('@evtivity/lib')>('@evtivity/lib');
  return {
    authorize:
      () =>
      async (
        request: { jwtVerify: () => Promise<void> },
        reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
      ) => {
        try {
          await request.jwtVerify();
        } catch {
          await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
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
          await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
          return;
        }
        if (request.user?.isApiKey === true && opts?.allowApiKey !== true) {
          await reply.status(403).send({ error: 'Session required', code: 'SESSION_REQUIRED' });
        }
      },
    invalidatePermissionCache: vi.fn(),
    // The acting user's permissions: every actor grants only what it holds.
    // All-site tests act with every permission of the mocked catalog; the
    // site-restricted actor holds less (set in its describe block).
    getEffectivePermissions: vi.fn(() => Promise.resolve(actorPermissions.value)),
    withinFleetUserCeiling: (perms: string[]) => {
      const outside = new Set(lib.fleetUserPermissionsOutside(perms));
      return perms.filter((p) => !outside.has(p));
    },
  };
});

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
    recordAttemptFailure: vi.fn(async () => null),
    clearSignInFailures: vi.fn().mockResolvedValue(undefined),
    acceptTotpStep: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('../services/user-status.service.js', () => ({
  USER_EMAIL_LINK_TYPES: ['password_reset'],
  applyUserDeactivation: vi.fn().mockResolvedValue(undefined),
  revokeUserEmailLinks: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/user-avatar.service.js', () => ({
  userAvatarColumns: {},
  purgeUserAvatarOnDelete: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/password-changed-notice.js', () => ({
  sendPasswordChangedNotice: vi.fn(),
}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  invalidateSiteAccessCache: vi.fn(),
  assertSitesWithinScope: vi.fn().mockResolvedValue(true),
}));

vi.mock('../lib/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/config.js')>();
  Object.assign(state.cfg, actual.config, {
    SETTINGS_ENCRYPTION_KEY: 'test-encryption-key',
    CSMS_URL: 'https://csms.example.com',
  });
  return { ...actual, config: state.cfg };
});
// The proof checks are covered in mfa-factor-proof.test.ts; here only the routes' use of them.
vi.mock('../lib/mfa-factor-proof.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/mfa-factor-proof.js')>()),
  checkFactorProof: vi.fn(async () => null),
  factorProofKinds: vi.fn(async () => []),
  proofAccountOf: vi.fn(async () => null),
}));
// The ceremony itself is covered in webauthn-routes.test.ts; here only its outcome matters.
vi.mock('../lib/webauthn-http.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/webauthn-http.js')>()),
  verifyRecoveryCodesPasskey: vi.fn(async () => 'failed'),
}));

import argon2 from 'argon2';
import { verifyRecoveryCodesPasskey } from '../lib/webauthn-http.js';
import { checkFactorProof } from '../lib/mfa-factor-proof.js';
import {
  consumeRecoveryCode,
  countRecoveryCodes,
  deleteRecoveryCodes,
  deleteWebauthnCredentials,
  issueRecoveryCodes,
  mfaFactorCounts,
} from '../services/mfa-factor.service.js';
import {
  client,
  getMfaConfig,
  getPasswordPolicy,
  getRecaptchaConfig,
  isFleetEnabled,
  writeAudit,
} from '@evtivity/database';
import { DEFAULT_PASSWORD_POLICY } from '@evtivity/lib/password-policy';
import {
  getNotificationSettings,
  sendEmail,
  renderTemplate,
  dispatchSystemNotification,
  decryptString,
  verifyTotpCode,
  matchTotpStep,
  createMfaChallenge,
  createCappedMfaChallenge,
  verifyMfaChallenge,
  recordNotificationAttempt,
} from '@evtivity/lib';
import {
  acceptTotpStep,
  clearSignInFailures,
  recordAttemptFailure,
  takeSignInAttempt,
} from '../lib/sign-in-backoff.js';
import {
  announceSessionChange,
  bumpSessionVersion,
  endUserSessions,
  passwordAuthBlocked,
  ssoManagedUser,
} from '../lib/operator-session.js';
import { applyUserDeactivation, revokeUserEmailLinks } from '../services/user-status.service.js';
import { purgeUserAvatarOnDelete } from '../services/user-avatar.service.js';
import { sendPasswordChangedNotice } from '../lib/password-changed-notice.js';
import {
  createRefreshToken,
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
  revokeAllUserSessions,
} from '../services/refresh-token.service.js';
import { renewableTokenOwner, renewSession } from '../services/session-renewal.service.js';
import { invalidatePermissionCache } from '../middleware/rbac.js';
import {
  assertSitesWithinScope,
  getUserSiteIds,
  invalidateSiteAccessCache,
} from '../lib/site-access.js';
import { hashUserToken } from '../lib/user-token.js';
import { registerAuth } from '../plugins/auth.js';
import { userRoutes } from '../routes/users.js';
import { checkPhoneChange } from '../lib/phone-change.js';
import { DEFAULT_SESSION_LIFETIMES } from '@evtivity/lib/session-lifetimes';
import { defaultSystemPrompt } from '../services/ai/engine/prompt-defaults.js';

// postgres.js Sql type is too deep for vi.mocked(); treat the tag function as a plain mock.
const clientMock = client as unknown as Mock;

const ME = 'usr_000000000001';
const OTHER = 'usr_000000000002';
const ROLE = 'rol_000000000001';
const ROLE2 = 'rol_000000000002';

function userRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: OTHER,
    email: 'op@example.com',
    firstName: 'Op',
    lastName: 'Erator',
    phone: '+12015550111',
    roleId: ROLE,
    isActive: true,
    mustResetPassword: false,
    hasAllSiteAccess: false,
    accessScope: 'sites',
    language: 'de',
    timezone: 'UTC',
    themePreference: 'light',
    uiTheme: 'default',
    lastLoginAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

function fullUser(over: Record<string, unknown> = {}): Record<string, unknown> {
  return userRow({
    passwordHash: '$argon2id$stored',
    mfaEnabled: false,
    mfaMethod: null,
    totpSecretEnc: null,
    sessionVersion: 0,
    authSource: 'password',
    loginLockedUntil: null,
    mfaLockedUntil: null,
    ...over,
  });
}

function cookieNames(res: { cookies: Array<{ name: string; value: string }> }): string[] {
  return res.cookies.map((c) => c.name);
}

function auditCall(index = 0): Record<string, unknown> {
  const call = vi.mocked(writeAudit).mock.calls[index];
  if (call == null) throw new Error(`writeAudit call ${String(index)} missing`);
  return call[1] as unknown as Record<string, unknown>;
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie, { secret: 'test-cookie-secret-12345' });
  await registerAuth(app);
  userRoutes(app);
  await app.ready();
  return app;
}

describe('User routes (extended coverage)', () => {
  let app: FastifyInstance;
  let token: string;
  let auth: { authorization: string };
  const published: Array<{ channel: string; message: string }> = [];

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: ME, roleId: ROLE });
    auth = { authorization: `Bearer ${token}` };
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    state.ops = [];
    published.length = 0;
    state.publish = (channel, message) => {
      published.push({ channel, message });
      return Promise.resolve();
    };
    state.cfg['SETTINGS_ENCRYPTION_KEY'] = 'test-encryption-key';
    vi.mocked(argon2.verify).mockReset().mockResolvedValue(true);
    vi.mocked(countRecoveryCodes).mockReset().mockResolvedValue(0);
    vi.mocked(consumeRecoveryCode).mockReset().mockResolvedValue({ used: false, remaining: 0 });
    vi.mocked(issueRecoveryCodes).mockReset().mockResolvedValue(['abcde-fghjk']);
    vi.mocked(getRecaptchaConfig).mockReset().mockResolvedValue(null);
    vi.mocked(getPasswordPolicy)
      .mockReset()
      .mockResolvedValue({ ...DEFAULT_PASSWORD_POLICY });
    vi.mocked(getMfaConfig)
      .mockReset()
      .mockResolvedValue({
        emailEnabled: true,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
    vi.mocked(decryptString)
      .mockReset()
      .mockImplementation((v: string) => `dec(${v})`);
    vi.mocked(verifyTotpCode).mockReset().mockReturnValue(true);
    vi.mocked(verifyMfaChallenge).mockReset().mockResolvedValue('verified');
    vi.mocked(createMfaChallenge)
      .mockReset()
      .mockResolvedValue({ challengeId: 42, code: '654321' });
    vi.mocked(matchTotpStep).mockReset().mockReturnValue(1);
    vi.mocked(createRefreshToken)
      .mockReset()
      .mockResolvedValue({ id: 1, rawToken: 'new-refresh', expiresAt: new Date() });
    vi.mocked(renewSession).mockReset().mockResolvedValue({ status: 'refused' });
    vi.mocked(renewableTokenOwner).mockReset().mockResolvedValue(null);
    mfaRead.fails = false;
    vi.mocked(getNotificationSettings)
      .mockReset()
      .mockResolvedValue({
        smtp: { host: 'smtp.test', port: 587, username: 'u', password: 'p', from: 'f@x.com' },
        twilio: null,
        emailWrapperTemplate: null,
      });
    vi.mocked(sendEmail).mockReset().mockResolvedValue(true);
    vi.mocked(renderTemplate)
      .mockReset()
      .mockResolvedValue({ subject: 'Reset', body: 'Body text', html: '<p>Reset</p>' });
    clientMock.mockReset().mockResolvedValue([] as never);
  });

  afterEach(() => {
    state.publish = null;
  });

  // ---------------------------------------------------------------- login

  describe('POST /auth/login', () => {
    it('returns 400 RECAPTCHA_REQUIRED before any user lookup when reCAPTCHA is on', async () => {
      vi.mocked(getRecaptchaConfig).mockResolvedValue({
        secretKeyEnc: 'x',
        threshold: 0.5,
      } as never);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Whatever1' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('RECAPTCHA_REQUIRED');
      expect(state.ops).toHaveLength(0);
    });

    it('returns 401 INVALID_CREDENTIALS on a wrong password without issuing a session', async () => {
      setupDbResults([fullUser()]);
      vi.mocked(argon2.verify).mockResolvedValue(false);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'WrongPass1' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_CREDENTIALS');
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(cookieNames(res)).not.toContain('csms_token');
    });

    it('answers a wrong password before its audit row is written', async () => {
      const { writeAudit } = await import('@evtivity/database');
      let release: () => void = () => undefined;
      vi.mocked(writeAudit).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      setupDbResults([fullUser()]);
      vi.mocked(argon2.verify).mockResolvedValue(false);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'WrongPass1' },
      });
      expect(res.statusCode).toBe(401);
      release();
    });

    it('runs the backoff UPDATE for an unknown email too, matching no row', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'nobody@example.com', password: 'WrongPass1' },
      });
      expect(res.statusCode).toBe(401);
      const dummy = opsFor('update', 'users');
      expect(dummy).toHaveLength(1);
      expect(argOf(dummy[0], 'where')).toEqual(expect.arrayContaining([['eq', 'users.id', '']]));
    });

    it('counts a wrong password toward the per-account backoff', async () => {
      setupDbResults([fullUser()]);
      vi.mocked(argon2.verify).mockResolvedValue(false);
      await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'WrongPass1' },
      });
      expect(recordAttemptFailure).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ account: { userId: OTHER }, factor: 'password' }),
      );
    });

    it('answers a locked account as a wrong password without checking it', async () => {
      const lockedUntil = new Date(Date.now() + 60_000);
      // The guarded UPDATE that takes the try matches no row while the lock holds.
      vi.mocked(takeSignInAttempt).mockResolvedValueOnce({ granted: false, lockedUntil });
      setupDbResults([fullUser({ loginLockedUntil: lockedUntil })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'RightPass1' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_CREDENTIALS');
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(recordAttemptFailure).not.toHaveBeenCalled();
      expect(auditCall()).toMatchObject({ action: 'login_failed', notes: 'locked' });
    });

    it('answers an SSO account as a wrong password while SSO is enabled', async () => {
      setupDbResults([fullUser({ authSource: 'sso', passwordHash: '' })]);
      vi.mocked(passwordAuthBlocked).mockResolvedValueOnce(true);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Anything1' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_CREDENTIALS');
      expect(auditCall()).toMatchObject({ action: 'login_failed', notes: 'sso_account' });
    });

    it('answers 401, not 500, for an account stored with an empty password hash', async () => {
      setupDbResults([fullUser({ passwordHash: '' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Anything1' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_CREDENTIALS');
    });

    it('runs a dummy argon2 verify when the email does not exist (timing equalization)', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'ghost@example.com', password: 'Whatever1' },
      });
      expect(res.statusCode).toBe(401);
      expect(argon2.verify).toHaveBeenCalledWith(expect.any(String), 'Whatever1');
    });

    it('answers an inactive user with a valid password like a wrong password', async () => {
      setupDbResults([fullUser({ isActive: false })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Correct1' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_CREDENTIALS');
      await vi.waitFor(() => {
        expect(auditCall()).toMatchObject({ action: 'login_failed', notes: 'inactive' });
      });
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('returns mustResetPassword without a token when a reset is pending', async () => {
      setupDbResults([fullUser({ mustResetPassword: true })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Correct1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ mustResetPassword: true });
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('starts an email MFA challenge and returns an mfaPending token instead of a session', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Correct1' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.mfaRequired).toBe(true);
      expect(body.mfaMethod).toBe('email');
      expect(body.challengeId).toBe(42);
      expect(body.token).toBeUndefined();
      const decoded = app.jwt.verify<Record<string, unknown>>(body.mfaToken as string);
      expect(decoded).toMatchObject({ userId: OTHER, roleId: ROLE, mfaPending: true });
      expect(createMfaChallenge).toHaveBeenCalledWith(client, {
        userId: OTHER,
        method: 'email',
        purpose: 'sign_in',
      });
      expect(dispatchSystemNotification).toHaveBeenCalledWith(
        client,
        'mfa.VerificationCode',
        // The email method sends the code by email only.
        { email: 'op@example.com', firstName: 'Op', language: 'de' },
        { code: '654321' },
        expect.any(String),
      );
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(cookieNames(res)).not.toContain('csms_token');
    });

    it('still sends the code of a switched-off email method that is the only factor', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Correct1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ mfaRequired: true, mfaMethod: 'email', challengeId: 42 });
      expect(createMfaChallenge).toHaveBeenCalledWith(client, {
        userId: OTHER,
        method: 'email',
        purpose: 'sign_in',
      });
    });

    it('sends no code for a switched-off method when the account has another factor', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      vi.mocked(countRecoveryCodes).mockResolvedValue(3);
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Correct1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().mfaRequired).toBe(true);
      expect(res.json().challengeId).toBeUndefined();
      expect(createMfaChallenge).not.toHaveBeenCalled();
      expect(dispatchSystemNotification).not.toHaveBeenCalled();
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('does not create a challenge for TOTP MFA', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', phone: null })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Correct1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().mfaMethod).toBe('totp');
      expect(res.json().challengeId).toBeUndefined();
      expect(createMfaChallenge).not.toHaveBeenCalled();
      expect(dispatchSystemNotification).not.toHaveBeenCalled();
    });

    it('issues cookies, records lastLoginAt and returns role null when the role row is gone', async () => {
      setupDbResults([fullUser()], [], []);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Correct1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().role).toBeNull();
      expect(createRefreshToken).toHaveBeenCalledWith({
        userId: OTHER,
        lifetimeDays: DEFAULT_SESSION_LIFETIMES.operatorRefreshDays,
      });
      expect(cookieNames(res)).toEqual(expect.arrayContaining(['csms_token', 'csms_refresh']));
      const update = opsFor('update', 'users')[0];
      expect(argOf(update, 'set')).toEqual({ lastLoginAt: expect.any(Date) });
      expect(argOf(update, 'where')).toEqual(['eq', 'users.id', OTHER]);
    });
  });

  // --------------------------------------------------------------- logout

  describe('POST /auth/logout', () => {
    it('revokes the refresh cookie, clears the permission cache and the auth cookies', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: auth,
        cookies: { csms_refresh: app.signCookie('raw-refresh-value') },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(revokeRefreshToken).toHaveBeenCalledWith('raw-refresh-value', {
        userId: expect.any(String),
      });
      expect(invalidatePermissionCache).toHaveBeenCalledWith(ME);
      const cleared = res.cookies.filter((c) => c.name === 'csms_token');
      expect(cleared).toHaveLength(1);
      expect(cleared[0]?.value).toBe('');
    });

    it('raises the session version so access tokens issued before stop working', async () => {
      await app.inject({ method: 'POST', url: '/auth/logout', headers: auth });
      expect(bumpSessionVersion).toHaveBeenCalledWith(ME);
      expect(announceSessionChange).toHaveBeenCalledWith(ME);
    });

    it('signs nothing out for an API key', async () => {
      const keyToken = app.jwt.sign({ userId: ME, roleId: ROLE, isApiKey: true });
      const res = await app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: { authorization: `Bearer ${keyToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(bumpSessionVersion).not.toHaveBeenCalled();
    });

    it('skips refresh revocation for a tampered refresh cookie', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: auth,
        cookies: { csms_refresh: 'raw-refresh-value.bad-signature' },
      });
      expect(res.statusCode).toBe(200);
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it('skips refresh revocation when no refresh cookie is present', async () => {
      const res = await app.inject({ method: 'POST', url: '/auth/logout', headers: auth });
      expect(res.statusCode).toBe(200);
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it('returns 401 without authentication', async () => {
      const res = await app.inject({ method: 'POST', url: '/auth/logout' });
      expect(res.statusCode).toBe(401);
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------- refresh

  describe('POST /auth/refresh', () => {
    it('returns 401 NO_REFRESH_TOKEN without a cookie', async () => {
      const res = await app.inject({ method: 'POST', url: '/auth/refresh' });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('NO_REFRESH_TOKEN');
      expect(renewSession).not.toHaveBeenCalled();
    });

    it('returns 401 INVALID_REFRESH_TOKEN and clears cookies when rotation fails', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: app.signCookie('bad') },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_REFRESH_TOKEN');
      expect(renewSession).toHaveBeenCalledWith(
        { rawToken: 'bad', realm: 'operator' },
        expect.anything(),
      );
      expect(cookieNames(res)).toContain('csms_refresh');
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('returns 401 INVALID_REFRESH_TOKEN and clears cookies for a tampered cookie', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: 'good.not-a-valid-signature' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('INVALID_REFRESH_TOKEN');
      expect(renewSession).not.toHaveBeenCalled();
      expect(cookieNames(res)).toContain('csms_refresh');
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('returns 401 ACCOUNT_DISABLED for an inactive user', async () => {
      vi.mocked(renewSession).mockResolvedValue({ status: 'account_disabled' });
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: app.signCookie('good') },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('ACCOUNT_DISABLED');
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('returns 401 ACCOUNT_DISABLED when the user row is gone', async () => {
      vi.mocked(renewSession).mockResolvedValue({
        status: 'renewed',
        accountId: OTHER,
        sessionVersion: 0,
        client: null,
        refreshToken: 'renewed-refresh',
      });
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: app.signCookie('good') },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('ACCOUNT_DISABLED');
    });

    it('issues a new access token and refresh cookie for an active user', async () => {
      vi.mocked(renewSession).mockResolvedValue({
        status: 'renewed',
        accountId: OTHER,
        sessionVersion: 0,
        client: null,
        refreshToken: 'renewed-refresh',
      });
      setupDbResults([{ id: OTHER, roleId: ROLE, isActive: true }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: app.signCookie('good') },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(createRefreshToken).not.toHaveBeenCalled();
      const refresh = res.cookies.find((c) => c.name === 'csms_refresh');
      // Cookies are signed: value is '<raw>.<signature>'.
      expect(refresh?.value).toMatch(/^renewed-refresh\./);
      expect(cookieNames(res)).toContain('csms_token');
    });
  });

  // ------------------------------------------------------ forgot-password

  describe('POST /auth/forgot-password', () => {
    const ACTIVE_RESET_USER = {
      id: OTHER,
      email: 'op@example.com',
      firstName: null,
      lastName: null,
      language: 'en',
      isActive: true,
      authSource: 'password',
    };

    it('revokes old reset tokens, stores a 1h token, emails it and logs the attempt', async () => {
      setupDbResults([
        {
          id: OTHER,
          email: 'op@example.com',
          firstName: 'Op',
          lastName: null,
          language: 'zh',
          isActive: true,
          authSource: 'password',
        },
      ]);
      clientMock.mockResolvedValue([
        { key: 'company.name', value: 'Acme Charging' },
        { key: 'company.city', value: 'Berlin' },
        { key: 'company.zip', value: 12345 },
      ] as never);
      const before = Date.now();
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });

      const revoke = opsFor('update', 'userTokens')[0];
      expect(argOf(revoke, 'set')).toEqual({ revokedAt: expect.any(Date) });
      expect(argOf(revoke, 'where')).toEqual([
        'and',
        ['eq', 'userTokens.userId', OTHER],
        ['eq', 'userTokens.type', 'password_reset'],
        ['isNull', 'userTokens.revokedAt'],
      ]);

      const inserted = argOf(opsFor('insert', 'userTokens')[0], 'values') as Record<
        string,
        unknown
      >;
      expect(inserted['userId']).toBe(OTHER);
      expect(inserted['type']).toBe('password_reset');
      const expiresMs = (inserted['expiresAt'] as Date).getTime();
      expect(expiresMs).toBeGreaterThanOrEqual(before + 60 * 60 * 1000);
      expect(expiresMs).toBeLessThanOrEqual(Date.now() + 60 * 60 * 1000);

      // The answer does not wait for the mail provider.
      await vi.waitFor(() => {
        expect(recordNotificationAttempt).toHaveBeenCalled();
      });
      const renderArgs = vi.mocked(renderTemplate).mock.calls[0];
      expect(renderArgs?.[0]).toBe('email');
      expect(renderArgs?.[1]).toBe('operator.ForgotPassword');
      expect(renderArgs?.[2]).toBe('zh');
      const vars = renderArgs?.[3] as Record<string, string>;
      expect(vars['companyName']).toBe('Acme Charging');
      expect(vars['companyCity']).toBe('Berlin');
      expect(vars['companyZip']).toBe('');
      expect(vars['firstName']).toBe('Op');
      expect(vars['lastName']).toBe('');
      const match = /^https:\/\/csms\.example\.com\/reset-password\?token=([0-9a-f]{64})$/.exec(
        vars['resetUrl'] ?? '',
      );
      expect(match).not.toBeNull();
      expect(inserted['tokenHash']).toBe(hashUserToken(match?.[1] ?? ''));

      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'smtp.test' }),
        'op@example.com',
        'Reset',
        'Body text',
        '<html>wrapped</html>',
      );
      expect(recordNotificationAttempt).toHaveBeenCalledWith(client, {
        channel: 'email',
        recipient: 'op@example.com',
        subject: 'redacted(Reset)',
        body: 'redacted(<html>wrapped</html>)',
        status: 'sent',
        eventType: 'operator.ForgotPassword',
        metadata: {},
      });
    });

    it('sends the link to the stored address, not the one typed', async () => {
      setupDbResults([{ ...ACTIVE_RESET_USER, email: 'Op.Stored@Example.com' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op.stored@example.com' },
      });
      expect(res.statusCode).toBe(200);
      await vi.waitFor(() => {
        expect(sendEmail).toHaveBeenCalled();
      });
      expect(vi.mocked(sendEmail).mock.calls[0]?.[1]).toBe('Op.Stored@Example.com');
    });

    it('answers before the reset link is stored', async () => {
      let release: (v: unknown) => void = () => undefined;
      const pendingInsert = new Promise((resolve) => {
        release = resolve;
      });
      // The user, the revoke, then an INSERT that has not finished when the answer goes out.
      state.results = [[ACTIVE_RESET_USER], [], pendingInsert as unknown as unknown[]];
      state.index = 0;
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(sendEmail).not.toHaveBeenCalled();
      release([]);
      await vi.waitFor(() => {
        expect(opsFor('insert', 'userTokens')).toHaveLength(1);
      });
    });

    it('records credentials_decrypt_failed when SMTP credentials could not be decrypted', async () => {
      setupDbResults([ACTIVE_RESET_USER]);
      vi.mocked(getNotificationSettings).mockResolvedValue({
        smtp: { host: 'h', port: 1, credentialError: 'decrypt_failed' },
        twilio: null,
        emailWrapperTemplate: null,
      } as never);
      vi.mocked(sendEmail).mockResolvedValue(false);
      vi.mocked(renderTemplate).mockResolvedValue({ subject: 'S', body: 'B', html: null } as never);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(200);
      await vi.waitFor(() => {
        expect(recordNotificationAttempt).toHaveBeenCalled();
      });
      const call = vi.mocked(recordNotificationAttempt).mock.calls[0]?.[1] as Record<
        string,
        unknown
      >;
      expect(call['status']).toBe('failed');
      expect(call['metadata']).toEqual({ failureReason: 'credentials_decrypt_failed' });
      // With no HTML, the stored body falls back to the plain text body.
      expect(call['body']).toBe('redacted(B)');
      expect(vi.mocked(sendEmail).mock.calls[0]?.[4]).toBeUndefined();
      const vars = vi.mocked(renderTemplate).mock.calls[0]?.[3] as Record<string, string>;
      expect(vars['companyName']).toBe('EVtivity CSMS');
    });

    it('records smtp_send_failed for other send failures', async () => {
      setupDbResults([ACTIVE_RESET_USER]);
      vi.mocked(sendEmail).mockResolvedValue(false);
      await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      await vi.waitFor(() => {
        expect(recordNotificationAttempt).toHaveBeenCalled();
      });
      const call = vi.mocked(recordNotificationAttempt).mock.calls[0]?.[1] as Record<
        string,
        unknown
      >;
      expect(call['metadata']).toEqual({ failureReason: 'smtp_send_failed' });
    });

    it('stores the token but sends nothing when SMTP is not configured', async () => {
      setupDbResults([ACTIVE_RESET_USER]);
      vi.mocked(getNotificationSettings).mockResolvedValue({
        smtp: null,
        twilio: null,
        emailWrapperTemplate: null,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('insert', 'userTokens')).toHaveLength(1);
      await vi.waitFor(() => {
        expect(getNotificationSettings).toHaveBeenCalled();
      });
      expect(sendEmail).not.toHaveBeenCalled();
      expect(recordNotificationAttempt).not.toHaveBeenCalled();
    });

    it('still returns success when the email pipeline throws', async () => {
      setupDbResults([ACTIVE_RESET_USER]);
      vi.mocked(getNotificationSettings).mockRejectedValue(new Error('db down'));
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
    });

    it('creates no token for an inactive user and answers the same', async () => {
      setupDbResults([{ ...ACTIVE_RESET_USER, isActive: false }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(opsFor('insert', 'userTokens')).toHaveLength(0);
    });

    it('creates no token for an SSO account while SSO is enabled', async () => {
      setupDbResults([{ ...ACTIVE_RESET_USER, authSource: 'sso' }]);
      vi.mocked(passwordAuthBlocked).mockResolvedValueOnce(true);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('insert', 'userTokens')).toHaveLength(0);
    });

    it('does not create a token for an unknown email', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'ghost@example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('insert', 'userTokens')).toHaveLength(0);
      expect(getNotificationSettings).not.toHaveBeenCalled();
    });

    it('requires reCAPTCHA when enabled', async () => {
      vi.mocked(getRecaptchaConfig).mockResolvedValue({
        secretKeyEnc: 'x',
        threshold: 0.5,
      } as never);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/forgot-password',
        payload: { email: 'op@example.com' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('RECAPTCHA_REQUIRED');
      expect(state.ops).toHaveLength(0);
    });
  });

  // -------------------------------------------------------- reset-password

  describe('POST /auth/reset-password', () => {
    it('rejects a password without an uppercase letter with WEAK_PASSWORD', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/reset-password',
        payload: { token: 'abc', password: 'alllowercase123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('WEAK_PASSWORD');
      expect(state.ops).toHaveLength(0);
    });

    it('consumes the link, sets the password and ends every session and API key', async () => {
      setupDbResults(
        [{ userId: OTHER }],
        [{ isActive: true, authSource: 'password' }],
        [{ id: OTHER }],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/auth/reset-password',
        payload: { token: 'raw-token', password: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(200);
      const consume = opsFor('update', 'userTokens')[0];
      expect(argOf(consume, 'set')).toEqual({ revokedAt: expect.any(Date) });
      expect(argOf(consume, 'where')).toEqual([
        'and',
        ['eq', 'userTokens.tokenHash', hashUserToken('raw-token')],
        ['eq', 'userTokens.type', 'password_reset'],
        ['isNull', 'userTokens.revokedAt'],
        'sql',
      ]);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        passwordHash: '$argon2id$hashed',
        mustResetPassword: false,
        failedLoginCount: 0,
        loginLockedUntil: null,
        sessionVersion: 'sql',
        updatedAt: expect.any(Date),
      });
      expect(revokeUserEmailLinks).toHaveBeenCalledWith(OTHER, expect.anything());
      // The session version moved in the transaction; every refresh token and
      // API key ends after the commit.
      expect(revokeAllUserRefreshTokens).toHaveBeenCalledWith(OTHER, expect.anything());
      expect(announceSessionChange).toHaveBeenCalledWith(OTHER);
      expect(sendPasswordChangedNotice).toHaveBeenCalledWith(OTHER, expect.anything());
    });

    it('returns 400 INVALID_TOKEN for a used, expired or unknown link', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/reset-password',
        payload: { token: 'raw-token', password: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_TOKEN');
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(endUserSessions).not.toHaveBeenCalled();
    });

    it('returns 400 INVALID_TOKEN for a token row without a user', async () => {
      setupDbResults([{ userId: null }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/reset-password',
        payload: { token: 'raw-token', password: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_TOKEN');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('uses up the link of a deactivated user and sets nothing', async () => {
      setupDbResults([{ userId: OTHER }], [{ isActive: false, authSource: 'password' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/reset-password',
        payload: { token: 'raw-token', password: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_TOKEN');
      expect(opsFor('update', 'userTokens')).toHaveLength(1);
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(sendPasswordChangedNotice).not.toHaveBeenCalled();
    });

    it('refuses the link of an SSO account while SSO is enabled', async () => {
      setupDbResults([{ userId: OTHER }], [{ isActive: true, authSource: 'sso' }]);
      vi.mocked(passwordAuthBlocked).mockResolvedValueOnce(true);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/reset-password',
        payload: { token: 'raw-token', password: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_TOKEN');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });
  });

  // ------------------------------------------------- force-change-password

  describe('POST /auth/force-change-password', () => {
    it('rejects a weak new password after verifying the current one', async () => {
      setupDbResults([fullUser({ mustResetPassword: true })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/force-change-password',
        payload: {
          email: 'op@example.com',
          currentPassword: 'Temp1',
          newPassword: 'NOLOWERCASE123',
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('WEAK_PASSWORD');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('routes MFA users through the SMS challenge instead of issuing a session', async () => {
      setupDbResults([fullUser({ mustResetPassword: true, mfaEnabled: true, mfaMethod: 'sms' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/force-change-password',
        payload: {
          email: 'op@example.com',
          currentPassword: 'Temp1',
          newPassword: 'NewPassword123',
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.mfaRequired).toBe(true);
      expect(body.mfaMethod).toBe('sms');
      expect(body.challengeId).toBe(42);
      expect(body.token).toBeUndefined();
      expect(argOf(opsFor('update', 'users')[0], 'set')).toMatchObject({
        passwordHash: '$argon2id$hashed',
        mustResetPassword: false,
      });
      expect(endUserSessions).toHaveBeenCalledWith(OTHER, { apiKeys: false });
      expect(sendPasswordChangedNotice).toHaveBeenCalledWith(OTHER, expect.anything());
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'password_reset',
        notes: 'User changed own password (forced reset)',
      });
      // A sign-in code is bound to the account's confirmed number.
      expect(createMfaChallenge).toHaveBeenCalledWith(client, {
        userId: OTHER,
        method: 'sms',
        purpose: 'sign_in',
        destination: '+12015550111',
      });
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('returns mfaRequired without a challenge for TOTP users', async () => {
      setupDbResults([
        fullUser({
          mustResetPassword: true,
          mfaEnabled: true,
          mfaMethod: 'totp',
          firstName: null,
          phone: null,
        }),
      ]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/force-change-password',
        payload: {
          email: 'op@example.com',
          currentPassword: 'Temp1',
          newPassword: 'NewPassword123',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().mfaMethod).toBe('totp');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });
  });

  // ------------------------------------------------------------ users/me

  describe('GET /users/me', () => {
    it('returns role null and the stored permissions when the role row is missing', async () => {
      setupDbResults([userRow({ id: ME })], [], [{ permission: 'stations:read' }]);
      const res = await app.inject({ method: 'GET', url: '/users/me', headers: auth });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.role).toBeNull();
      expect(body.permissions).toEqual(['stations:read']);
      expect(argOf(opsFor('select', 'users')[0], 'where')).toEqual(['eq', 'users.id', ME]);
    });

    it('cuts a fleet user to the fleet user permissions, as /users/me/permissions does', async () => {
      setupDbResults(
        [userRow({ id: ME, accessScope: 'fleets', hasAllSiteAccess: false })],
        [{ id: ROLE, name: 'fleet_manager' }],
        [
          { permission: 'fleets:read' },
          { permission: 'stations:read' },
          { permission: 'payments:write' },
          { permission: 'settings.apiKeys:write' },
        ],
        [{ fleetId: 'flt_000000000001' }],
      );
      const res = await app.inject({ method: 'GET', url: '/users/me', headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json().permissions).toEqual(['fleets:read', 'settings.apiKeys:write']);
      expect(res.json().fleetIds).toEqual(['flt_000000000001']);
    });
  });

  describe('PATCH /users/me', () => {
    it('checks a phone change with its proof and refuses what the check refuses', async () => {
      vi.mocked(checkPhoneChange).mockResolvedValueOnce({
        status: 400,
        body: { error: 'Confirm', code: 'VALIDATION_ERROR', proofKinds: ['totp'] },
      });
      setupDbResults([{ phone: '+12015550111' }]);
      const proof = { kind: 'totp', code: '123456' };
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { phone: ' +12015550122 ', proof },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', proofKinds: ['totp'] });
      expect(checkPhoneChange).toHaveBeenCalledWith(
        expect.anything(),
        { userId: ME },
        { current: '+12015550111', next: '+12015550122', proof, verification: undefined },
      );
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('updates only the supplied profile fields and writes an audit row', async () => {
      const before = userRow({ id: ME, firstName: 'Old' });
      const after = userRow({ id: ME, firstName: 'New', phone: null, language: 'zh-TW' });
      // 1: the SMS factor check of the phone removal, 2: the current phone
      setupDbResults(
        [{ mfaEnabled: false, mfaMethod: null }],
        [{ phone: '+12015550111' }],
        [before],
        [after],
        [{ id: ROLE, name: 'operator' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: {
          firstName: 'New',
          lastName: 'Last',
          phone: null,
          language: 'zh-TW',
          timezone: 'Asia/Taipei',
          themePreference: 'dark',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().role).toEqual({ id: ROLE, name: 'operator' });
      expect(res.json().firstName).toBe('New');
      const set = argOf(opsFor('update', 'users')[0], 'set');
      expect(set).toEqual({
        updatedAt: expect.any(Date),
        firstName: 'New',
        lastName: 'Last',
        phone: null,
        language: 'zh-TW',
        timezone: 'Asia/Taipei',
        themePreference: 'dark',
      });
      expect(auditCall()).toMatchObject({
        entityId: ME,
        action: 'updated',
        actor: 'operator',
        actorUserId: ME,
        before,
        after,
      });
    });

    it('refuses an unknown timezone with 400 VALIDATION_ERROR and writes nothing', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { timezone: 'Mars/Olympus_Mons' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('leaves untouched fields out of the update', async () => {
      setupDbResults([userRow({ id: ME })], [userRow({ id: ME })], [{ id: ROLE, name: 'x' }]);
      await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { themePreference: 'light' },
      });
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        updatedAt: expect.any(Date),
        themePreference: 'light',
      });
    });

    it('stores the theme of the own account and audits it', async () => {
      const before = userRow({ id: ME, uiTheme: 'default' });
      const after = userRow({ id: ME, uiTheme: 'soft' });
      setupDbResults([before], [after], [{ id: ROLE, name: 'x' }]);
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { uiTheme: 'soft' },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        updatedAt: expect.any(Date),
        uiTheme: 'soft',
      });
      expect(auditCall()).toMatchObject({ action: 'updated', before, after });
    });

    it('refuses a theme that does not exist and writes nothing', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { uiTheme: 'system' },
      });
      expect(res.statusCode).toBe(400);
      expect(state.ops).toHaveLength(0);
    });

    it.each(['fr', 'ko'])(
      'rejects a language outside the five supported locales (%s)',
      async (language) => {
        const res = await app.inject({
          method: 'PATCH',
          url: '/users/me',
          headers: auth,
          payload: { language },
        });
        expect(res.statusCode).toBe(400);
        expect(state.ops).toHaveLength(0);
      },
    );

    it('returns 404 USER_NOT_FOUND when the update matches no row', async () => {
      setupDbResults([], []);
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { firstName: 'X' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('returns role null without a role lookup when the user has no role', async () => {
      setupDbResults([userRow({ id: ME })], [userRow({ id: ME, roleId: '' })]);
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { firstName: 'X' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().role).toBeNull();
      expect(opsFor('select', 'roles')).toHaveLength(0);
    });

    it('returns 401 without authentication', async () => {
      const res = await app.inject({ method: 'PATCH', url: '/users/me', payload: {} });
      expect(res.statusCode).toBe(401);
    });
  });

  // ------------------------------------------------------------ GET /users

  describe('GET /users', () => {
    it('applies search, role and status filters and enriches site counts', async () => {
      setupDbResults(
        [
          userRow({ id: OTHER, hasAllSiteAccess: false }),
          userRow({ id: 'usr_000000000003', hasAllSiteAccess: true }),
          userRow({ id: 'usr_000000000004', hasAllSiteAccess: false }),
        ],
        [{ count: 3 }],
        [{ userId: OTHER, count: 2 }],
      );
      const res = await app.inject({
        method: 'GET',
        url: `/users?search=op&roleId=${ROLE}&status=inactive&page=2&limit=10`,
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.total).toBe(3);
      expect(body.data.map((u: { siteCount: number | null }) => u.siteCount)).toEqual([2, null, 0]);
      const list = opsFor('select', 'users')[0];
      expect(argOf(list, 'where')).toEqual([
        'and',
        [
          'or',
          ['ilike', 'users.id', '%op%'],
          ['ilike', 'users.email', '%op%'],
          ['ilike', 'users.firstName', '%op%'],
          ['ilike', 'users.lastName', '%op%'],
          // The full name.
          expect.anything(),
        ],
        ['eq', 'users.roleId', ROLE],
        ['eq', 'users.isActive', false],
      ]);
      expect(argOf(list, 'limit')).toBe(10);
      expect(argOf(list, 'offset')).toBe(10);
      expect(argOf(opsFor('select', 'userSiteAssignments')[0], 'where')).toEqual([
        'inArray',
        'userSiteAssignments.userId',
        [OTHER, 'usr_000000000003', 'usr_000000000004'],
      ]);
    });

    it('maps status=active to isActive true and skips the site count query for no rows', async () => {
      setupDbResults([], []);
      const res = await app.inject({ method: 'GET', url: '/users?status=active', headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [], total: 0 });
      expect(argOf(opsFor('select', 'users')[0], 'where')).toEqual([
        'and',
        ['eq', 'users.isActive', true],
      ]);
      expect(opsFor('select', 'userSiteAssignments')).toHaveLength(0);
    });
  });

  // ----------------------------------------------------------- POST /users

  describe('POST /users', () => {
    it('returns 409 DUPLICATE_EMAIL using a case-insensitive email match', async () => {
      setupDbResults([{ id: OTHER }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'op@example.com', roleId: ROLE },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('DUPLICATE_EMAIL');
      // Exact match on lower(email): ilike would treat _ and % as wildcards.
      expect(argOf(opsFor('select', 'users')[0], 'where')).toEqual(['eq', 'sql', 'op@example.com']);
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('stores a new user email lowercased and trimmed', async () => {
      setupDbResults([], [{ id: ROLE }], [{ id: OTHER, email: 'op@example.com', roleId: ROLE }]);
      await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'Op@Example.COM', roleId: ROLE },
      });
      expect(argOf(opsFor('select', 'users')[0], 'where')).toEqual(['eq', 'sql', 'op@example.com']);
      expect(argOf(opsFor('insert', 'users')[0], 'values')).toMatchObject({
        email: 'op@example.com',
      });
    });

    it('returns 400 ROLE_NOT_FOUND for an unknown role', async () => {
      setupDbResults([], []);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'new@example.com', roleId: ROLE2 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('ROLE_NOT_FOUND');
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('returns 400 INVALID_SITE_IDS when a deduped site id does not exist', async () => {
      setupDbResults([], [{ id: ROLE }], [{ id: 'site-a' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'new@example.com', roleId: ROLE, siteIds: ['site-a', 'site-b'] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_SITE_IDS');
      expect(argOf(opsFor('select', 'sites')[0], 'where')).toEqual([
        'inArray',
        'sites.id',
        ['site-a', 'site-b'],
      ]);
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('creates a user with deduped site assignments, admin defaults and an invite token', async () => {
      const created = {
        id: OTHER,
        email: 'new@example.com',
        firstName: 'New',
        lastName: null,
        phone: null,
        roleId: ROLE,
      };
      setupDbResults(
        [],
        [{ id: ROLE, name: 'admin' }],
        [{ id: 'site-a' }, { id: 'site-b' }],
        [created],
      );
      const before = Date.now();
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: {
          email: 'new@example.com',
          firstName: 'New',
          roleId: ROLE,
          siteIds: ['site-a', 'site-b', 'site-a'],
        },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({
        id: OTHER,
        hasAllSiteAccess: false,
        siteIds: ['site-a', 'site-b', 'site-a'],
      });

      const userInsert = argOf(opsFor('insert', 'users')[0], 'values') as Record<string, unknown>;
      expect(userInsert).toMatchObject({
        email: 'new@example.com',
        firstName: 'New',
        roleId: ROLE,
        mustResetPassword: true,
        passwordHash: '$argon2id$hashed',
      });
      expect(argOf(opsFor('insert', 'userSiteAssignments')[0], 'values')).toEqual([
        { userId: OTHER, siteId: 'site-a' },
        { userId: OTHER, siteId: 'site-b' },
      ]);
      expect(argOf(opsFor('insert', 'userPermissions')[0], 'values')).toEqual([
        { userId: OTHER, permission: 'users:read' },
        { userId: OTHER, permission: 'users:write' },
        { userId: OTHER, permission: 'stations:read' },
      ]);

      const tokenInsert = argOf(opsFor('insert', 'userTokens')[0], 'values') as Record<
        string,
        unknown
      >;
      expect(tokenInsert['type']).toBe('password_reset');
      const expires = (tokenInsert['expiresAt'] as Date).getTime();
      expect(expires).toBeGreaterThanOrEqual(before + 24 * 60 * 60 * 1000);
      expect(expires).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60 * 1000);

      const notify = vi.mocked(dispatchSystemNotification).mock.calls[0];
      expect(notify?.[1]).toBe('operator.UserCreated');
      expect(notify?.[2]).toEqual({
        email: 'new@example.com',
        phone: undefined,
        userId: OTHER,
        language: 'en',
      });
      const vars = notify?.[3] as Record<string, string>;
      const raw = /token=([0-9a-f]{64})$/.exec(vars['setPasswordUrl'] ?? '')?.[1] ?? '';
      expect(tokenInsert['tokenHash']).toBe(hashUserToken(raw));
      expect(vars['lastName']).toBe('');

      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'created',
        after: { hasAllSiteAccess: false, siteIds: ['site-a', 'site-b'] },
      });
    });

    it('sets hasAllSiteAccess, ignores siteIds and applies viewer defaults', async () => {
      const created = {
        id: OTHER,
        email: 'v@example.com',
        firstName: null,
        lastName: null,
        phone: '+1',
        roleId: ROLE,
      };
      setupDbResults([], [{ id: ROLE, name: 'viewer' }], [created]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: {
          email: 'v@example.com',
          roleId: ROLE,
          hasAllSiteAccess: true,
          siteIds: ['site-a'],
        },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ hasAllSiteAccess: true, siteIds: [] });
      expect(opsFor('select', 'sites')).toHaveLength(0);
      expect(opsFor('insert', 'userSiteAssignments')).toHaveLength(0);
      // Site access is part of the user insert, in the same transaction.
      expect(argOf(opsFor('insert', 'users')[0], 'values')).toMatchObject({
        hasAllSiteAccess: true,
      });
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(argOf(opsFor('insert', 'userPermissions')[0], 'values')).toEqual([
        { userId: OTHER, permission: 'stations:read' },
      ]);
      expect(vi.mocked(dispatchSystemNotification).mock.calls[0]?.[2]).toMatchObject({
        phone: '+1',
      });
    });

    it('falls back to operator defaults for any other role name', async () => {
      const created = {
        id: OTHER,
        email: 'o@example.com',
        firstName: null,
        lastName: null,
        phone: null,
        roleId: ROLE,
      };
      setupDbResults([], [{ id: ROLE }], [created], [{ name: 'custom' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'o@example.com', roleId: ROLE },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().siteIds).toEqual([]);
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(argOf(opsFor('insert', 'userPermissions')[0], 'values')).toEqual([
        { userId: OTHER, permission: 'stations:read' },
        { userId: OTHER, permission: 'stations:write' },
      ]);
    });
  });

  // ------------------------------------------------------- PATCH /users/:id

  describe('PATCH /users/:id', () => {
    it('sends the own phone and email to the profile route, which asks for the proof', async () => {
      for (const payload of [{ phone: '+12015550122' }, { email: 'me@example.com' }]) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/users/${ME}`,
          headers: auth,
          payload,
        });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('SELF_EDIT_FORBIDDEN');
      }
      expect(state.ops).toHaveLength(0);
    });

    it('blocks self-edit of siteIds', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${ME}`,
        headers: auth,
        payload: { siteIds: [] },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SELF_EDIT_FORBIDDEN');
      expect(state.ops).toHaveLength(0);
    });

    it('returns 400 ROLE_NOT_FOUND for an unknown roleId', async () => {
      setupDbResults([userRow()], []);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: ROLE2 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('ROLE_NOT_FOUND');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('returns 400 INVALID_SITE_IDS before any write', async () => {
      setupDbResults([userRow()], []);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { siteIds: ['site-x'] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_SITE_IDS');
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(opsFor('delete', 'userSiteAssignments')).toHaveLength(0);
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('replaces site assignments, invalidates site access and audits site_access_changed', async () => {
      setupDbResults(
        [userRow()],
        [], // the target's permissions (subset of the actor's)
        [{ name: 'operator' }], // the role: not one that needs every site
        [{ id: 'site-a' }, { id: 'site-b' }],
        // The sites and permissions before the change, kept in the audit row.
        [{ siteId: 'site-old' }],
        [{ permission: 'stations:read' }],
        [userRow()],
        [{ siteId: 'site-old' }], // the sites under the lock
        [],
        [],
        // The locked row: role and access still match after the change.
        [{ accessScope: 'sites', hasAllSiteAccess: false, roleName: 'operator' }],
        [{ siteId: 'site-a' }, { siteId: 'site-b' }],
        [{ permission: 'stations:read' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { siteIds: ['site-a', 'site-b', 'site-b'], hasAllSiteAccess: false },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        siteIds: ['site-a', 'site-b'],
        permissions: ['stations:read'],
      });
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        updatedAt: expect.any(Date),
        hasAllSiteAccess: false,
      });
      expect(argOf(opsFor('delete', 'userSiteAssignments')[0], 'where')).toEqual([
        'eq',
        'userSiteAssignments.userId',
        OTHER,
      ]);
      expect(argOf(opsFor('insert', 'userSiteAssignments')[0], 'values')).toEqual([
        { userId: OTHER, siteId: 'site-a' },
        { userId: OTHER, siteId: 'site-b' },
      ]);
      expect(invalidateSiteAccessCache).toHaveBeenCalledWith(OTHER);
      expect(revokeAllUserRefreshTokens).not.toHaveBeenCalled();
      expect(auditCall()).toMatchObject({
        action: 'site_access_changed',
        before: { siteIds: ['site-old'], permissions: ['stations:read'] },
        after: { siteIds: ['site-a', 'site-b'], permissions: ['stations:read'] },
      });
    });

    describe('the site access with `base`', () => {
      const PRE = [{ siteId: 'site-a' }, { siteId: 'site-b' }];
      const patchSites = async (
        locked: { siteId: string }[],
        siteIds: string[],
        base: string[],
      ) => {
        setupDbResults(
          [userRow()],
          [], // the target's permissions (subset of the actor's)
          PRE, // the sites the edit is checked on
          [{ name: 'operator' }],
          siteIds.map((id) => ({ id })), // the sites exist
          PRE,
          [{ permission: 'stations:read' }],
          [userRow()],
          locked,
        );
        const res = await app.inject({
          method: 'PATCH',
          url: `/users/${OTHER}`,
          headers: auth,
          payload: { siteIds, base: { siteIds: base } },
        });
        expect(res.statusCode, res.body).toBe(200);
        const written = argOf(opsFor('insert', 'userSiteAssignments')[0], 'values') as
          | { siteId: string }[]
          | undefined;
        return (written ?? []).map((row) => row.siteId);
      };

      it('keeps a site somebody else gave, and never gives back one somebody took', async () => {
        // Loaded a and b, adds c. Meanwhile b went and d came.
        expect(
          await patchSites(
            [{ siteId: 'site-a' }, { siteId: 'site-d' }],
            ['site-a', 'site-b', 'site-c'],
            ['site-a', 'site-b'],
          ),
        ).toEqual(['site-a', 'site-d', 'site-c']);
        expect(auditCall()).toMatchObject({ before: { siteIds: ['site-a', 'site-d'] } });
      });

      it('gives nothing back that was held at the check and taken before the write', async () => {
        // The base leaves out site-b, which the user holds: sent as new, it is no addition.
        expect(await patchSites([{ siteId: 'site-a' }], ['site-a', 'site-b'], ['site-a'])).toEqual([
          'site-a',
        ]);
      });
    });

    it('clears all assignments for an empty siteIds list without a site lookup', async () => {
      setupDbResults([userRow()], [], [{ name: 'operator' }], [], [], [userRow()], [], [], [], []);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { siteIds: [] },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('select', 'sites')).toHaveLength(0);
      expect(opsFor('delete', 'userSiteAssignments')).toHaveLength(1);
      expect(opsFor('insert', 'userSiteAssignments')).toHaveLength(0);
    });

    it('deactivation revokes refresh tokens and broadcasts the isActive cache drop', async () => {
      setupDbResults([userRow()], [], [userRow({ isActive: false })], [], []);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { isActive: false },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        updatedAt: expect.any(Date),
        isActive: false,
      });
      expect(applyUserDeactivation).toHaveBeenCalledWith(OTHER, { log: expect.anything() });
      expect(auditCall()).toMatchObject({ action: 'updated' });
    });

    it('a role change resets permissions to the new role defaults and revokes sessions', async () => {
      setupDbResults(
        [userRow({ roleId: ROLE })],
        [],
        [{ id: ROLE2, name: 'viewer' }], // The stored permissions, read to tell what the role change grants.
        [],
        [],
        [],
        [userRow({ roleId: ROLE2 })],
        [],
        [],
        [], // the locked row check
        [],
        [{ permission: 'stations:read' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: ROLE2 },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('delete', 'userPermissions')[0], 'where')).toEqual([
        'eq',
        'userPermissions.userId',
        OTHER,
      ]);
      expect(argOf(opsFor('insert', 'userPermissions')[0], 'values')).toEqual([
        { userId: OTHER, permission: 'stations:read' },
      ]);
      expect(invalidatePermissionCache).toHaveBeenCalledWith(OTHER);
      expect(revokeAllUserSessions).toHaveBeenCalledWith(OTHER, expect.anything());
      expect(auditCall()).toMatchObject({
        action: 'role_changed',
        before: { roleId: ROLE },
        after: { roleId: ROLE2, siteIds: [] },
      });
    });

    it('audits as updated when the roleId equals the current role', async () => {
      setupDbResults(
        [userRow({ roleId: ROLE })],
        [],
        [{ id: ROLE, name: 'admin' }],
        [],
        [],
        [],
        [userRow({ roleId: ROLE })],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: ROLE },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('insert', 'userPermissions')[0], 'values')).toEqual([
        { userId: OTHER, permission: 'users:read' },
        { userId: OTHER, permission: 'users:write' },
        { userId: OTHER, permission: 'stations:read' },
      ]);
      expect(auditCall()).toMatchObject({ action: 'updated' });
    });

    it('returns 404 for an unknown user without a write', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { lastName: 'Z' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('writes the user, sites and permissions in one transaction', async () => {
      setupDbResults(
        [userRow({ roleId: ROLE })],
        [],
        [{ id: ROLE2, name: 'viewer' }],
        [{ id: 'site-a' }],
        [],
        [],
        [],
        [userRow({ roleId: ROLE2 })],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: ROLE2, siteIds: ['site-a'], lastName: 'Z' },
      });
      expect(res.statusCode).toBe(200);
      const { db } = await import('@evtivity/database');
      expect(vi.mocked(db.transaction)).toHaveBeenCalledTimes(1);
    });
  });

  // ------------------------------------------- site-restricted user admin

  describe('site-restricted actor', () => {
    beforeEach(() => {
      vi.mocked(getUserSiteIds).mockResolvedValue(['site-a']);
      actorPermissions.value = ['users:read', 'users:write', 'stations:read'];
    });
    afterEach(() => {
      vi.mocked(getUserSiteIds).mockResolvedValue(null);
      actorPermissions.value = ALL_MOCK_PERMISSIONS;
      vi.mocked(assertSitesWithinScope).mockResolvedValue(true);
    });

    it('lists only users within its sites', async () => {
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({ method: 'GET', url: '/users', headers: auth });
      expect(res.statusCode).toBe(200);
      const where = argOf(opsFor('select', 'users')[0], 'where') as unknown[];
      expect(JSON.stringify(where)).toContain('notExists');
      // A user without any site is not the restricted actor's to manage.
      expect(JSON.stringify(where)).toContain('"exists"');
      expect(JSON.stringify(where)).toContain('["eq","users.hasAllSiteAccess",false]');
    });

    it('answers 404 for an all-site user', async () => {
      setupDbResults([userRow({ hasAllSiteAccess: true })], [{ hasAllSiteAccess: true }]);
      const res = await app.inject({ method: 'GET', url: `/users/${OTHER}`, headers: auth });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
    });

    it.each([
      ['GET', `/users/${OTHER}`, undefined],
      ['DELETE', `/users/${OTHER}`, undefined],
      ['POST', `/users/${OTHER}/reset-password`, { password: 'Str0ng!Passw0rd#1' }],
      ['POST', `/users/${OTHER}/resend-invite`, undefined],
      ['GET', `/users/${OTHER}/permissions`, undefined],
      ['PUT', `/users/${OTHER}/permissions`, { permissions: ['stations:read'] }],
      ['PATCH', `/users/${OTHER}`, { lastName: 'Z' }],
    ])(
      'refuses %s %s on a user without any site with 404 and no write',
      async (method, url, payload) => {
        setupDbResults([userRow()], [{ hasAllSiteAccess: false }], []);
        const res = await app.inject({
          method: method as 'GET',
          url,
          headers: auth,
          ...(payload != null ? { payload } : {}),
        });
        expect(res.statusCode).toBe(404);
        expect(res.json().code).toBe('USER_NOT_FOUND');
        expect(state.ops.filter((o) => o.kind !== 'select')).toHaveLength(0);
      },
    );

    it('answers 404 for a user with a site outside its own', async () => {
      setupDbResults(
        [userRow()],
        [{ hasAllSiteAccess: false }],
        [{ siteId: 'site-a' }, { siteId: 'site-b' }],
      );
      const res = await app.inject({ method: 'GET', url: `/users/${OTHER}`, headers: auth });
      expect(res.statusCode).toBe(404);
    });

    it.each([
      ['DELETE', `/users/${OTHER}`, undefined],
      ['POST', `/users/${OTHER}/reset-password`, { password: 'Str0ng!Passw0rd#1' }],
      ['POST', `/users/${OTHER}/resend-invite`, undefined],
      ['GET', `/users/${OTHER}/permissions`, undefined],
      ['PUT', `/users/${OTHER}/permissions`, { permissions: ['stations:read'] }],
      ['PATCH', `/users/${OTHER}`, { lastName: 'Z' }],
    ])('refuses %s %s on an all-site user with 404 and no write', async (method, url, payload) => {
      setupDbResults([userRow({ hasAllSiteAccess: true })], [{ hasAllSiteAccess: true }]);
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: auth,
        ...(payload != null ? { payload } : {}),
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
      expect(state.ops.filter((o) => o.kind !== 'select')).toHaveLength(0);
    });

    it('cannot grant all-site access', async () => {
      setupDbResults([userRow()], [{ hasAllSiteAccess: false }], [{ siteId: 'site-a' }], []);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { hasAllSiteAccess: true },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FORBIDDEN');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('cannot assign a site outside its own', async () => {
      vi.mocked(assertSitesWithinScope).mockResolvedValue(false);
      setupDbResults(
        [userRow()],
        [{ hasAllSiteAccess: false }],
        [{ siteId: 'site-a' }],
        [],
        [{ id: 'site-b' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { siteIds: ['site-b'] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_SITE_IDS');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('cannot pick a role whose defaults exceed its own permissions', async () => {
      setupDbResults(
        [userRow()],
        [{ hasAllSiteAccess: false }],
        [{ siteId: 'site-a' }],
        [],
        [{ id: ROLE2, name: 'operator' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: ROLE2 },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('PERMISSIONS_EXCEED_OWN');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('cannot grant a permission it does not hold', async () => {
      setupDbResults([{ id: OTHER }], [{ hasAllSiteAccess: false }], [{ siteId: 'site-a' }], []);
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: ['stations:read', 'stations:write'] },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('PERMISSIONS_EXCEED_OWN');
      expect(opsFor('delete', 'userPermissions')).toHaveLength(0);
    });

    it('may grant permissions it holds to a user within its sites', async () => {
      setupDbResults([{ id: OTHER }], [{ hasAllSiteAccess: false }], [{ siteId: 'site-a' }], []);
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: ['stations:read'] },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('delete', 'userPermissions')).toHaveLength(1);
    });

    it('cannot create a user with all-site access', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: {
          email: 'new@example.com',
          firstName: 'N',
          lastName: 'U',
          roleId: ROLE,
          hasAllSiteAccess: true,
        },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FORBIDDEN');
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it.each([
      ['without siteIds', {}],
      ['with an empty siteIds', { siteIds: [] }],
    ])('cannot create a user %s', async (_label, sitePart) => {
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'new@example.com', roleId: ROLE, ...sitePart },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_SITE_IDS');
      expect(state.ops.filter((o) => o.kind !== 'select')).toHaveLength(0);
    });

    it('cannot remove every site of a user', async () => {
      setupDbResults([userRow()], [{ hasAllSiteAccess: false }], [{ siteId: 'site-a' }], []);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { siteIds: [] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_SITE_IDS');
      expect(state.ops.filter((o) => o.kind !== 'select')).toHaveLength(0);
    });
  });

  // ------------------------------------- owner subset rule (every actor)

  describe('target with more permissions than the actor', () => {
    beforeEach(() => {
      // An all-site actor without settings permissions.
      actorPermissions.value = ['users:read', 'users:write', 'stations:read'];
    });
    afterEach(() => {
      actorPermissions.value = ALL_MOCK_PERMISSIONS;
    });

    const wider = [{ permission: 'users:write' }, { permission: 'settings.system:write' }];

    it.each([
      ['POST', `/users/${OTHER}/reset-password`, { password: 'Str0ng!Passw0rd#1' }, [wider]],
      ['POST', `/users/${OTHER}/resend-invite`, undefined, [[userRow()], wider]],
      ['DELETE', `/users/${OTHER}`, undefined, [[userRow()], wider]],
      ['PATCH', `/users/${OTHER}`, { isActive: false }, [[userRow()], wider]],
      ['PATCH', `/users/${OTHER}`, { roleId: ROLE2 }, [[userRow()], wider]],
      ['PATCH', `/users/${OTHER}`, { siteIds: [] }, [[userRow()], wider]],
      ['PATCH', `/users/${OTHER}`, { phone: '+15550100' }, [[userRow()], wider]],
      ['PATCH', `/users/${OTHER}`, { email: 'takeover@example.com' }, [[userRow()], wider]],
      ['PUT', `/users/${OTHER}/permissions`, { permissions: [] }, [[{ id: OTHER }], wider]],
    ])('refuses %s %s with 404 and no write', async (method, url, payload, results) => {
      setupDbResults(...(results as unknown[][]));
      const res = await app.inject({
        method: method as 'POST',
        url,
        headers: auth,
        ...(payload != null ? { payload } : {}),
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
      expect(state.ops.filter((o) => o.kind !== 'select')).toHaveLength(0);
      expect(revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('still lets the actor change the name of a user with more permissions', async () => {
      setupDbResults([userRow()], [userRow({ lastName: 'Z' })]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { lastName: 'Z' },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('select', 'userPermissions')).toHaveLength(1);
    });

    it('changes the email of a user whose permissions it holds and revokes its reset links', async () => {
      setupDbResults(
        [userRow()],
        [{ permission: 'stations:read' }],
        [],
        // The target's permissions: not admin-equivalent, so no proof.
        [{ permission: 'stations:read' }],
        // The target's role: not a Finance Manager, so no proof.
        [{ name: 'operator' }],
        [userRow({ email: 'moved@example.com' })],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { email: 'Moved@Example.com' },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toMatchObject({
        email: 'moved@example.com',
      });
      expect(revokeUserEmailLinks).toHaveBeenCalledWith(OTHER, expect.anything());
    });

    it('refuses an email another user holds with 409 and no write', async () => {
      setupDbResults([userRow()], [{ permission: 'stations:read' }], [{ id: 'someone-else' }]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { email: 'taken@example.com' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('DUPLICATE_EMAIL');
      expect(state.ops.filter((o) => o.kind !== 'select')).toHaveLength(0);
    });

    it('resets the password of a user whose permissions it holds', async () => {
      setupDbResults([{ permission: 'stations:read' }], [{ id: OTHER }]);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/reset-password`,
        headers: auth,
        payload: { password: 'TempPassword123' },
      });
      expect(res.statusCode).toBe(200);
    });
  });

  // ------------------------------------------------- password management

  describe('password endpoints', () => {
    it('admin reset rejects a password without a digit', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/reset-password`,
        headers: auth,
        payload: { password: 'NoDigitsHereAtAll' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('WEAK_PASSWORD');
      expect(state.ops).toHaveLength(0);
    });

    it('admin reset forces a reset, revokes sessions and audits', async () => {
      setupDbResults([], [{ id: OTHER }]);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/reset-password`,
        headers: auth,
        payload: { password: 'TempPassword123' },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        passwordHash: '$argon2id$hashed',
        mustResetPassword: true,
        failedLoginCount: 0,
        loginLockedUntil: null,
        updatedAt: expect.any(Date),
      });
      // A reset by an admin ends the sessions and API keys, and tells the user.
      expect(endUserSessions).toHaveBeenCalledWith(OTHER, { apiKeys: true });
      expect(sendPasswordChangedNotice).toHaveBeenCalledWith(OTHER, expect.anything());
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'password_reset',
        notes: 'Password reset by admin',
        actorUserId: ME,
      });
    });

    it('admin reset answers 409 USER_SSO_MANAGED for an SSO account while SSO is enabled', async () => {
      setupDbResults([]);
      vi.mocked(ssoManagedUser).mockResolvedValueOnce(true);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/reset-password`,
        headers: auth,
        payload: { password: 'TempPassword123' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('USER_SSO_MANAGED');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('change-password returns 400 INVALID_PASSWORD on a wrong current password', async () => {
      setupDbResults([{ id: ME, passwordHash: '$argon2id$h' }]);
      vi.mocked(argon2.verify).mockResolvedValue(false);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'wrong', newPassword: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_PASSWORD');
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(endUserSessions).not.toHaveBeenCalled();
    });

    it('change-password counts a wrong current password toward the password backoff', async () => {
      setupDbResults([{ id: ME, passwordHash: '$argon2id$h', loginLockedUntil: null }]);
      vi.mocked(argon2.verify).mockResolvedValue(false);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'wrong', newPassword: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(recordAttemptFailure).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ account: { userId: ME }, factor: 'password' }),
      );
    });

    it('change-password refuses the current password unchecked while the password backoff locks the user', async () => {
      setupDbResults([
        { id: ME, passwordHash: '$argon2id$h', loginLockedUntil: new Date(Date.now() + 60_000) },
      ]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Correct1', newPassword: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_PASSWORD');
      expect(argon2.verify).not.toHaveBeenCalled();
      expect(recordAttemptFailure).not.toHaveBeenCalled();
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('change-password answers INVALID_PASSWORD for an SSO account while SSO is enabled', async () => {
      setupDbResults([{ id: ME, passwordHash: '$argon2id$h', authSource: 'sso' }]);
      vi.mocked(passwordAuthBlocked).mockResolvedValueOnce(true);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Current1', newPassword: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_PASSWORD');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('change-password refuses an API key with 403 SESSION_REQUIRED', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: {
          authorization: `Bearer ${app.jwt.sign({ userId: ME, roleId: ROLE, isApiKey: true })}`,
        },
        payload: { currentPassword: 'Current1', newPassword: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SESSION_REQUIRED');
      expect(state.ops).toHaveLength(0);
    });

    it('change-password rejects a weak new password', async () => {
      setupDbResults([{ id: ME, passwordHash: '$argon2id$h' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Current1', newPassword: 'nouppercase123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('WEAK_PASSWORD');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('change-password takes the minimum length from the configured policy', async () => {
      vi.mocked(getPasswordPolicy).mockResolvedValue({ ...DEFAULT_PASSWORD_POLICY, minLength: 10 });
      setupDbResults([{ id: ME, passwordHash: '$argon2id$h' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Current1', newPassword: 'NewPass123x' },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('update', 'users')).toHaveLength(1);
    });

    it('change-password names the missing rules of the configured policy', async () => {
      vi.mocked(getPasswordPolicy).mockResolvedValue({
        ...DEFAULT_PASSWORD_POLICY,
        minLength: 16,
        requireSymbol: true,
      });
      setupDbResults([{ id: ME, passwordHash: '$argon2id$h' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Current1', newPassword: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'Password must be at least 16 characters and contain a special character',
        code: 'WEAK_PASSWORD',
        missing: ['minLength', 'symbol'],
      });
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('change-password refuses a password over 128 characters in the schema', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Current1', newPassword: `Aa1${'x'.repeat(126)}` },
      });
      expect(res.statusCode).toBe(400);
      // The schema refuses it. This test app has no error handler, so Fastify's own code shows;
      // the real app answers VALIDATION_ERROR (integration file 59 checks it).
      expect(res.json().code).toBe('FST_ERR_VALIDATION');
      expect(state.ops).toHaveLength(0);
    });

    it('change-password refuses a password under the fixed floor of 8 in the schema', async () => {
      vi.mocked(getPasswordPolicy).mockResolvedValue({ ...DEFAULT_PASSWORD_POLICY, minLength: 8 });
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Current1', newPassword: 'Abc123x' },
      });
      expect(res.statusCode).toBe(400);
      // The schema refuses it. This test app has no error handler, so Fastify's own code shows;
      // the real app answers VALIDATION_ERROR (integration file 59 checks it).
      expect(res.json().code).toBe('FST_ERR_VALIDATION');
      expect(state.ops).toHaveLength(0);
    });

    it('change-password updates the hash, revokes sessions and audits', async () => {
      setupDbResults([{ id: ME, passwordHash: '$argon2id$h' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/change-password',
        headers: auth,
        payload: { currentPassword: 'Current1', newPassword: 'NewPassword123' },
      });
      expect(res.statusCode).toBe(200);
      expect(argon2.verify).toHaveBeenCalledWith('$argon2id$h', 'Current1');
      expect(argOf(opsFor('update', 'users')[0], 'where')).toEqual(['eq', 'users.id', ME]);
      // Other sessions end, API keys stay, this browser gets a new session.
      expect(endUserSessions).toHaveBeenCalledWith(ME, { apiKeys: false });
      expect(cookieNames(res)).toEqual(expect.arrayContaining(['csms_token', 'csms_refresh']));
      expect(sendPasswordChangedNotice).toHaveBeenCalledWith(ME, expect.anything());
      expect(auditCall()).toMatchObject({ entityId: ME, notes: 'User changed own password' });
    });
  });

  // ------------------------------------------------------ DELETE /users/:id

  describe('DELETE /users/:id', () => {
    it('refuses to deactivate the caller', async () => {
      const res = await app.inject({ method: 'DELETE', url: `/users/${ME}`, headers: auth });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SELF_EDIT_FORBIDDEN');
      expect(state.ops).toHaveLength(0);
    });

    it('returns 404 for an unknown user', async () => {
      setupDbResults([]);
      const res = await app.inject({ method: 'DELETE', url: `/users/${OTHER}`, headers: auth });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('soft-deactivates, clears every cache, revokes tokens and audits', async () => {
      const row = fullUser();
      setupDbResults([row]);
      const res = await app.inject({ method: 'DELETE', url: `/users/${OTHER}`, headers: auth });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        isActive: false,
        updatedAt: expect.any(Date),
      });
      expect(opsFor('delete', 'users')).toHaveLength(0);
      // Sessions, API keys, links, caches and streams end in the user status service.
      expect(applyUserDeactivation).toHaveBeenCalledWith(OTHER, { log: expect.anything() });
      // The avatar and every stored object of the user go with it.
      expect(purgeUserAvatarOnDelete).toHaveBeenCalledWith(
        OTHER,
        expect.objectContaining({ note: 'Avatar removed with the user' }),
      );
      expect(auditCall()).toMatchObject({ entityId: OTHER, action: 'deleted', before: row });
    });
  });

  // ------------------------------------------------------- resend-invite

  describe('POST /users/:id/resend-invite', () => {
    it('returns 404 for an unknown user', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/resend-invite`,
        headers: auth,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
    });

    it('returns 403 ACCOUNT_DISABLED for an inactive user without creating a token', async () => {
      setupDbResults([{ id: OTHER, email: 'op@example.com', isActive: false, language: 'en' }]);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/resend-invite`,
        headers: auth,
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('ACCOUNT_DISABLED');
      expect(opsFor('insert', 'userTokens')).toHaveLength(0);
      expect(dispatchSystemNotification).not.toHaveBeenCalled();
    });

    it('revokes open setup tokens, stores a new one and sends it in the user language', async () => {
      setupDbResults([
        {
          id: OTHER,
          email: 'op@example.com',
          phone: '+1',
          firstName: 'Op',
          lastName: null,
          isActive: true,
          language: 'es',
        },
      ]);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/resend-invite`,
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(revokeUserEmailLinks).toHaveBeenCalledWith(OTHER);
      const inserted = argOf(opsFor('insert', 'userTokens')[0], 'values') as Record<
        string,
        unknown
      >;
      const notify = vi.mocked(dispatchSystemNotification).mock.calls[0];
      expect(notify?.[1]).toBe('operator.UserCreated');
      expect(notify?.[2]).toEqual({
        email: 'op@example.com',
        phone: '+1',
        userId: OTHER,
        language: 'es',
      });
      const vars = notify?.[3] as Record<string, string>;
      expect(vars['setPasswordUrl']).toMatch(
        /^https:\/\/csms\.example\.com\/reset-password\?token=/,
      );
      const raw = /token=([0-9a-f]{64})$/.exec(vars['setPasswordUrl'] ?? '')?.[1] ?? '';
      expect(inserted['tokenHash']).toBe(hashUserToken(raw));
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'invite_resent',
        actor: 'operator',
        after: { email: 'op@example.com' },
      });
      // The token never reaches the audit row.
      expect(JSON.stringify(auditCall())).not.toContain(raw);
    });

    it('resends the fleet manager invitation to a fleet user, naming its fleets', async () => {
      setupDbResults(
        [
          {
            id: OTHER,
            email: 'fm@example.com',
            phone: null,
            firstName: 'Fay',
            lastName: null,
            isActive: true,
            language: 'de',
            accessScope: 'fleets',
          },
        ],
        [], // the SSO account check
        [], // the setup link
        [{ name: 'Depot Vans' }],
      );
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/resend-invite`,
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      const notify = vi.mocked(dispatchSystemNotification).mock.calls[0];
      expect(notify?.[1]).toBe('operator.FleetManagerInvite');
      expect(notify?.[2]).toMatchObject({ email: 'fm@example.com', language: 'de' });
      expect(notify?.[3]).toMatchObject({
        firstName: 'Fay',
        fleetNames: 'Depot Vans',
        fleetCount: 1,
      });
      expect(notify?.[3]).not.toHaveProperty('guideUrl');
    });

    it('writes no audit row when the user is disabled', async () => {
      setupDbResults([{ id: OTHER, email: 'op@example.com', isActive: false, language: 'en' }]);
      await app.inject({ method: 'POST', url: `/users/${OTHER}/resend-invite`, headers: auth });
      expect(writeAudit).not.toHaveBeenCalled();
    });
  });

  // --------------------------------------------------------- MFA verify

  describe('POST /auth/mfa/verify', () => {
    function mfaToken(extra: Record<string, unknown> = { mfaPending: true, sv: 0 }): string {
      return app.jwt.sign({ userId: OTHER, roleId: ROLE, ...extra });
    }

    it('returns 401 MFA_TOKEN_EXPIRED for an invalid token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: 'not-a-jwt', code: '123456' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('MFA_TOKEN_EXPIRED');
    });

    it('returns 400 MFA_TOKEN_INVALID for a regular access token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken({}), code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_TOKEN_INVALID');
      expect(state.ops).toHaveLength(0);
    });

    it('returns 400 MFA_TOKEN_INVALID for a driver MFA-pending token', async () => {
      // The realms share a signing key: a driver token carries no userId to look up.
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: {
          mfaToken: app.jwt.sign({
            driverId: 'drv_000000000001',
            type: 'driver',
            mfaPending: true,
          }),
          code: '123456',
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_TOKEN_INVALID');
      expect(state.ops).toHaveLength(0);
    });

    it('returns 400 MFA_CHALLENGE_EXHAUSTED when the challenge has no tries left', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      vi.mocked(verifyMfaChallenge).mockResolvedValue('exhausted');
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456', challengeId: 9 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CHALLENGE_EXHAUSTED');
      expect(verifyMfaChallenge).toHaveBeenCalledWith(client, 9, '123456', {
        userId: OTHER,
        method: 'email',
        purpose: 'sign_in',
        destination: undefined,
      });
      expect(recordAttemptFailure).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ account: { userId: OTHER }, factor: 'mfa' }),
      );
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('returns 429 MFA_LOCKED with Retry-After while the account is locked', async () => {
      // The guarded UPDATE that takes the try matches no row while the lock holds.
      vi.mocked(takeSignInAttempt).mockResolvedValueOnce({
        granted: false,
        lockedUntil: new Date(Date.now() + 60_000),
      });
      setupDbResults([
        fullUser({
          mfaEnabled: true,
          mfaMethod: 'email',
          mfaLockedUntil: new Date(Date.now() + 60_000),
        }),
      ]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456', challengeId: 9 },
      });
      expect(res.statusCode).toBe(429);
      expect(res.json().code).toBe('MFA_LOCKED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(verifyMfaChallenge).not.toHaveBeenCalled();
    });

    it('refuses a replayed TOTP code', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'cipher' })]);
      vi.mocked(acceptTotpStep).mockResolvedValueOnce(false);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(acceptTotpStep).toHaveBeenCalledWith({ userId: OTHER }, 1);
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('refuses a pending token of an earlier session version (password changed since)', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', sessionVersion: 1 })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('MFA_TOKEN_EXPIRED');
      expect(res.cookies.find((c) => c.name === 'csms_token')).toBeUndefined();
    });

    it('refuses a pending token without a session version', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken({ mfaPending: true }), code: '123456' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('MFA_TOKEN_EXPIRED');
    });

    it('returns 400 MFA_NOT_CONFIGURED when the user has MFA off', async () => {
      setupDbResults([fullUser({ mfaEnabled: false })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_NOT_CONFIGURED');
    });

    it('returns 403 ACCOUNT_DISABLED for an inactive MFA user', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', isActive: false })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('ACCOUNT_DISABLED');
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'login_failed',
        actor: 'system',
        notes: 'inactive',
        after: { method: 'mfa' },
      });
    });

    it('returns 400 TOTP_NOT_CONFIGURED when no TOTP secret is stored', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: null })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('TOTP_NOT_CONFIGURED');
    });

    it('treats an undecryptable TOTP secret as an invalid code', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'bad' })]);
      vi.mocked(decryptString).mockImplementation(() => {
        throw new Error('bad key');
      });
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(matchTotpStep).not.toHaveBeenCalled();
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'login_failed',
        notes: 'mfa_code_invalid',
      });
    });

    it('completes login with a valid TOTP code', async () => {
      setupDbResults(
        [fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'cipher' })],
        [{ id: ROLE, name: 'admin' }],
        [],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.role).toEqual({ id: ROLE, name: 'admin' });
      expect(body.user).toMatchObject({ id: OTHER, email: 'op@example.com' });
      const decoded = app.jwt.verify<Record<string, unknown>>(body.token as string);
      expect(decoded['mfaPending']).toBeUndefined();
      expect(decoded['userId']).toBe(OTHER);
      expect(decryptString).toHaveBeenCalledWith('cipher', 'test-encryption-key');
      expect(matchTotpStep).toHaveBeenCalledWith('dec(cipher)', '123456');
      expect(acceptTotpStep).toHaveBeenCalledWith({ userId: OTHER }, 1);
      expect(decoded['sv']).toBe(0);
      expect(cookieNames(res)).toEqual(expect.arrayContaining(['csms_token', 'csms_refresh']));
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        lastLoginAt: expect.any(Date),
      });
      expect(clearSignInFailures).toHaveBeenCalledWith({ userId: OTHER }, 'mfa');
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'login_succeeded',
        actor: 'operator',
        actorUserId: OTHER,
        after: { method: 'mfa' },
      });
    });

    it('records a failed attempt for a wrong email code', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      vi.mocked(verifyMfaChallenge).mockResolvedValue('invalid');
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '000000', challengeId: 5 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(verifyMfaChallenge).toHaveBeenCalledWith(client, 5, '000000', {
        userId: OTHER,
        method: 'email',
        purpose: 'sign_in',
        destination: undefined,
      });
      expect(recordAttemptFailure).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ account: { userId: OTHER }, factor: 'mfa' }),
      );
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('rejects an email-method code sent without a challengeId', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(verifyMfaChallenge).not.toHaveBeenCalled();
      expect(recordAttemptFailure).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ account: { userId: OTHER }, factor: 'mfa' }),
      );
    });

    it('verifies a switched-off TOTP method that is the only factor, then hands out the enrollment token', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: false,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults(
        [fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'cipher' })],
        [{ id: ROLE, name: 'admin' }],
        [],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.mfaEnrollmentRequired).toBe(true);
      expect(body.availableMethods).toEqual(expect.arrayContaining(['email']));
      expect(body.availableMethods).not.toContain('totp');
      expect(body.token).toBeUndefined();
      expect(body.user).toBeUndefined();
      expect(cookieNames(res)).not.toContain('csms_token');
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(app.jwt.verify<Record<string, unknown>>(body.enrollmentToken)).toMatchObject({
        userId: OTHER,
        mfaEnrollment: true,
      });
    });

    it('refuses a wrong code of a switched-off only factor without an enrollment token', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: false,
        smsEnabled: false,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      vi.mocked(matchTotpStep).mockReturnValueOnce(null);
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'cipher' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '000000' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(res.json().enrollmentToken).toBeUndefined();
    });

    it('does not flag enrollment while the method is switched on', async () => {
      setupDbResults(
        [fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'cipher' })],
        [{ id: ROLE, name: 'admin' }],
        [],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().mfaEnrollmentRequired).toBeUndefined();
    });

    it('refuses a switched-off method with 403 MFA_METHOD_DISABLED when another factor exists', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      vi.mocked(countRecoveryCodes).mockResolvedValue(3);
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456', challengeId: 5 },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('MFA_METHOD_DISABLED');
      expect(countRecoveryCodes).toHaveBeenCalledWith({ userId: OTHER });
      expect(verifyMfaChallenge).not.toHaveBeenCalled();
      expect(recordAttemptFailure).not.toHaveBeenCalled();
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'login_failed',
        notes: 'mfa_method_disabled',
      });
    });

    it('clears the failure counter and returns role null after a valid SMS code', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'sms' })], [], []);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456', challengeId: 5 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().role).toBeNull();
      expect(clearSignInFailures).toHaveBeenCalledWith({ userId: OTHER }, 'mfa');
      expect(createRefreshToken).toHaveBeenCalledWith({
        userId: OTHER,
        lifetimeDays: DEFAULT_SESSION_LIFETIMES.operatorRefreshDays,
      });
    });

    it.each([
      ['neither', {}],
      ['both', { code: '123456', recoveryCode: 'abcde-fghjk' }],
    ] as [string, Record<string, string>][])(
      'answers 400 VALIDATION_ERROR when the body has %s',
      async (_label, extra) => {
        const res = await app.inject({
          method: 'POST',
          url: '/auth/mfa/verify',
          payload: { mfaToken: mfaToken(), ...extra },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe('VALIDATION_ERROR');
        expect(consumeRecoveryCode).not.toHaveBeenCalled();
      },
    );

    it('asks for a new method after a recovery code while the method is switched off, with the count left', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      vi.mocked(countRecoveryCodes).mockResolvedValue(3);
      vi.mocked(consumeRecoveryCode).mockResolvedValue({ used: true, remaining: 2 });
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })], [], []);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), recoveryCode: 'abcde-fghjk' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().recoveryCodesRemaining).toBe(2);
      expect(res.json().mfaEnrollmentRequired).toBe(true);
      expect(res.json().token).toBeUndefined();
      expect(consumeRecoveryCode).toHaveBeenCalledWith(
        { userId: OTHER },
        'abcde-fghjk',
        expect.objectContaining({
          actor: expect.objectContaining({ actor: 'operator', actorUserId: OTHER }),
        }),
      );
      expect(verifyMfaChallenge).not.toHaveBeenCalled();
      expect(clearSignInFailures).toHaveBeenCalledWith({ userId: OTHER }, 'mfa');
      expect(cookieNames(res)).not.toContain('csms_token');
    });

    it('takes a recovery code from an account whose only factor is a passkey, and refuses a code', async () => {
      vi.mocked(mfaFactorCounts).mockResolvedValue({ recoveryCodesRemaining: 4, passkeyCount: 1 });
      vi.mocked(consumeRecoveryCode).mockResolvedValue({ used: true, remaining: 3 });
      setupDbResults([fullUser({ mfaEnabled: false, mfaMethod: null })], [], []);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), recoveryCode: 'abcde-fghjk' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().recoveryCodesRemaining).toBe(3);

      setupDbResults([fullUser({ mfaEnabled: false, mfaMethod: null })]);
      const code = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), code: '123456', challengeId: 1 },
      });
      expect(code.statusCode).toBe(400);
      expect(code.json().code).toBe('MFA_NOT_CONFIGURED');
      vi.mocked(mfaFactorCounts).mockReset();
      vi.mocked(mfaFactorCounts).mockImplementation(async (account) => ({
        recoveryCodesRemaining: await countRecoveryCodes(account),
        passkeyCount: 0,
      }));
    });

    it('asks for enrollment after the last recovery code of a switched-off method', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      vi.mocked(countRecoveryCodes).mockResolvedValue(1);
      vi.mocked(consumeRecoveryCode).mockResolvedValue({ used: true, remaining: 0 });
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })], [], []);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), recoveryCode: 'abcde-fghjk' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ recoveryCodesRemaining: 0, mfaEnrollmentRequired: true });
    });

    it('counts a wrong recovery code toward the backoff and issues no session', async () => {
      vi.mocked(countRecoveryCodes).mockResolvedValue(3);
      vi.mocked(consumeRecoveryCode).mockResolvedValue({ used: false, remaining: 3 });
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/verify',
        payload: { mfaToken: mfaToken(), recoveryCode: 'wrong-codes' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(recordAttemptFailure).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ account: { userId: OTHER }, factor: 'mfa' }),
      );
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(auditCall()).toMatchObject({
        action: 'login_failed',
        after: expect.objectContaining({ method: 'recovery_code' }),
        notes: 'mfa_code_invalid',
      });
    });
  });

  // --------------------------------------------------------- MFA resend

  describe('POST /auth/mfa/resend', () => {
    function mfaToken(extra: Record<string, unknown> = { mfaPending: true, sv: 0 }): string {
      return app.jwt.sign({ userId: OTHER, roleId: ROLE, ...extra });
    }

    it('returns 401 MFA_TOKEN_EXPIRED for an invalid token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: 'garbage' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('MFA_TOKEN_EXPIRED');
    });

    it('returns 400 MFA_TOKEN_INVALID for a token without mfaPending', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken({}) },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_TOKEN_INVALID');
    });

    it('returns 400 MFA_TOKEN_INVALID for a driver MFA-pending token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: {
          mfaToken: app.jwt.sign({
            driverId: 'drv_000000000001',
            type: 'driver',
            mfaPending: true,
          }),
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_TOKEN_INVALID');
    });

    it('returns 400 MFA_NOT_CONFIGURED for an unknown user', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken() },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_NOT_CONFIGURED');
    });

    it('returns 400 MFA_TOTP_NO_RESEND for TOTP users', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken() },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_TOTP_NO_RESEND');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('returns 403 ACCOUNT_DISABLED for a user deactivated after the password step', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email', isActive: false })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken() },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('ACCOUNT_DISABLED');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('returns 429 MFA_RESEND_LIMITED with Retry-After over the cap', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      vi.mocked(createCappedMfaChallenge).mockResolvedValueOnce({
        limited: true,
        retryAfterSeconds: 120,
        openChallengeId: null,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken() },
      });
      expect(res.statusCode).toBe(429);
      expect(res.json()).toMatchObject({ code: 'MFA_RESEND_LIMITED', retryAfterSeconds: 120 });
      expect(res.headers['retry-after']).toBe('120');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('refuses to resend for a switched-off SMS method when another factor exists', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: true,
        smsEnabled: false,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      vi.mocked(countRecoveryCodes).mockResolvedValue(3);
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'sms', phone: '+12015550111' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken() },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('MFA_METHOD_DISABLED');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('still resends for a switched-off email method that is the only factor', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'email' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken() },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ challengeId: 42 });
    });

    it('creates a new challenge and sends the code', async () => {
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'sms', phone: '+12015550111' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/mfa/resend',
        payload: { mfaToken: mfaToken() },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ challengeId: 42 });
      expect(createMfaChallenge).toHaveBeenCalledWith(client, {
        userId: OTHER,
        method: 'sms',
        purpose: 'sign_in',
        destination: '+12015550111',
      });
      // The account's own confirmed number: only other accounts count toward its cap.
      expect(createCappedMfaChallenge).toHaveBeenCalledWith(
        client,
        expect.anything(),
        expect.objectContaining({ destinationScope: 'other_accounts' }),
      );
      // The SMS method sends the code by SMS only.
      expect(dispatchSystemNotification).toHaveBeenCalledWith(
        client,
        'mfa.VerificationCode',
        { phone: '+12015550111', firstName: 'Op', language: 'de' },
        { code: '654321' },
        expect.any(String),
      );
    });
  });

  // ------------------------------------------------------ admin MFA reset

  describe('POST /users/me/mfa/recovery-codes', () => {
    const totpUser = {
      mfaEnabled: true,
      mfaMethod: 'totp',
      totpSecretEnc: 'enc',
      email: 'op@example.com',
      phone: null,
      firstName: 'Op',
      language: 'en',
    };

    it('answers 400 MFA_NOT_CONFIGURED without MFA', async () => {
      setupDbResults([{ ...totpUser, mfaEnabled: false, mfaMethod: null }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: { code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_NOT_CONFIGURED');
      expect(issueRecoveryCodes).not.toHaveBeenCalled();
    });

    it('replaces the codes after a valid TOTP code, once per time step', async () => {
      setupDbResults([totpUser]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: { code: '123456' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ recoveryCodes: ['abcde-fghjk'] });
      expect(acceptTotpStep).toHaveBeenCalledWith({ userId: ME }, 1);
      expect(issueRecoveryCodes).toHaveBeenCalledWith(
        { userId: ME },
        'regenerated',
        expect.objectContaining({ actor: expect.objectContaining({ actorUserId: ME }) }),
      );
    });

    it('refuses a TOTP code already used and a TOTP call without a code', async () => {
      vi.mocked(acceptTotpStep).mockResolvedValueOnce(false);
      setupDbResults([totpUser], [totpUser]);
      const replay = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: { code: '123456' },
      });
      expect(replay.statusCode).toBe(400);
      expect(replay.json().code).toBe('MFA_CODE_INVALID');
      const noCode = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: {},
      });
      expect(noCode.statusCode).toBe(400);
      expect(noCode.json().code).toBe('VALIDATION_ERROR');
      expect(issueRecoveryCodes).not.toHaveBeenCalled();
    });

    it('sends an email code first, then replaces the codes with it', async () => {
      const emailUser = { ...totpUser, mfaMethod: 'email', totpSecretEnc: null };
      setupDbResults([emailUser], [emailUser]);
      const first = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: {},
      });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({ challengeId: 42 });
      expect(createMfaChallenge).toHaveBeenCalledWith(client, {
        userId: ME,
        method: 'email',
        purpose: 'proof',
      });
      expect(issueRecoveryCodes).not.toHaveBeenCalled();

      const second = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: { code: '654321', challengeId: 42 },
      });
      expect(second.statusCode).toBe(200);
      expect(verifyMfaChallenge).toHaveBeenCalledWith(client, 42, '654321', {
        userId: ME,
        method: 'email',
        purpose: 'proof',
        destination: undefined,
      });
      expect(second.json().recoveryCodes).toEqual(['abcde-fghjk']);
    });

    it('counts a wrong code toward the proof backoff, apart from sign-in', async () => {
      const emailUser = { ...totpUser, mfaMethod: 'email', totpSecretEnc: null };
      vi.mocked(verifyMfaChallenge).mockResolvedValueOnce('invalid');
      setupDbResults([emailUser]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: { code: '111111', challengeId: 42 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(recordAttemptFailure).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ account: { userId: ME }, factor: 'proof' }),
      );
      expect(issueRecoveryCodes).not.toHaveBeenCalled();
    });

    it('refuses even a right code while the MFA backoff locks the account', async () => {
      const lockedUntil = new Date(Date.now() + 60_000);
      const emailUser = { ...totpUser, mfaMethod: 'email', totpSecretEnc: null };
      // The guarded UPDATE that takes the try matches no row while the lock holds.
      vi.mocked(takeSignInAttempt)
        .mockResolvedValueOnce({ granted: false, lockedUntil })
        .mockResolvedValueOnce({ granted: false, lockedUntil });
      setupDbResults(
        [{ ...emailUser, mfaLockedUntil: lockedUntil }],
        [{ ...totpUser, mfaLockedUntil: lockedUntil }],
      );
      for (const payload of [{ code: '654321', challengeId: 42 }, { code: '123456' }]) {
        const res = await app.inject({
          method: 'POST',
          url: '/users/me/mfa/recovery-codes',
          headers: auth,
          payload,
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({
          error: 'Invalid verification code',
          code: 'MFA_CODE_INVALID',
        });
      }
      expect(verifyMfaChallenge).not.toHaveBeenCalled();
      expect(acceptTotpStep).not.toHaveBeenCalled();
      expect(recordAttemptFailure).not.toHaveBeenCalled();
      expect(issueRecoveryCodes).not.toHaveBeenCalled();
    });

    it('answers 429 MFA_RESEND_LIMITED beyond the code cap', async () => {
      vi.mocked(createCappedMfaChallenge).mockResolvedValueOnce({
        limited: true,
        retryAfterSeconds: 120,
        openChallengeId: null,
      });
      setupDbResults([{ ...totpUser, mfaMethod: 'sms', phone: '+12015550111' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/recovery-codes',
        headers: auth,
        payload: {},
      });
      expect(res.statusCode).toBe(429);
      expect(res.json().code).toBe('MFA_RESEND_LIMITED');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    describe('with a passkey as the proof', () => {
      const credential = {
        id: 'cred1',
        rawId: 'cred1',
        type: 'public-key',
        response: { clientDataJSON: 'abc', authenticatorData: 'def', signature: 'ghi' },
        clientExtensionResults: {},
      };

      it('replaces the codes of a passkey-only account after its passkey verifies', async () => {
        vi.mocked(verifyRecoveryCodesPasskey).mockResolvedValueOnce('verified');
        const res = await app.inject({
          method: 'POST',
          url: '/users/me/mfa/recovery-codes',
          headers: auth,
          payload: { credential },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().recoveryCodes).toEqual(['abcde-fghjk']);
        expect(verifyRecoveryCodesPasskey).toHaveBeenCalledWith(
          expect.anything(),
          { userId: ME },
          expect.objectContaining({ id: 'cred1' }),
        );
        expect(issueRecoveryCodes).toHaveBeenCalledWith(
          { userId: ME },
          'regenerated',
          expect.anything(),
        );
      });

      it('refuses an expired challenge and an assertion that does not verify', async () => {
        vi.mocked(verifyRecoveryCodesPasskey).mockResolvedValueOnce('challenge_expired');
        const expired = await app.inject({
          method: 'POST',
          url: '/users/me/mfa/recovery-codes',
          headers: auth,
          payload: { credential },
        });
        expect(expired.statusCode).toBe(400);
        expect(expired.json().code).toBe('WEBAUTHN_CHALLENGE_EXPIRED');

        vi.mocked(verifyRecoveryCodesPasskey).mockResolvedValueOnce('failed');
        const failed = await app.inject({
          method: 'POST',
          url: '/users/me/mfa/recovery-codes',
          headers: auth,
          payload: { credential },
        });
        expect(failed.statusCode).toBe(400);
        expect(failed.json().code).toBe('WEBAUTHN_VERIFICATION_FAILED');
        expect(issueRecoveryCodes).not.toHaveBeenCalled();
      });

      it('refuses a code and a passkey together', async () => {
        const res = await app.inject({
          method: 'POST',
          url: '/users/me/mfa/recovery-codes',
          headers: auth,
          payload: { code: '123456', credential },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe('VALIDATION_ERROR');
        expect(verifyRecoveryCodesPasskey).not.toHaveBeenCalled();
        expect(issueRecoveryCodes).not.toHaveBeenCalled();
      });
    });
  });

  describe('POST /users/:id/mfa/reset', () => {
    it('turns off the MFA of a user, ends the sessions and audits mfa_reset', async () => {
      setupDbResults([{ id: OTHER, mfaEnabled: true, mfaMethod: 'totp' }]);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/mfa/reset`,
        headers: auth,
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        mfaEnabled: false,
        mfaMethod: null,
        totpSecretEnc: null,
        totpLastStep: null,
        mfaFailedCount: 0,
        mfaLockedUntil: null,
        updatedAt: expect.any(Date),
      });
      expect(endUserSessions).toHaveBeenCalledWith(OTHER, { apiKeys: false });
      expect(deleteRecoveryCodes).toHaveBeenCalledWith({ userId: OTHER }, expect.anything());
      expect(deleteWebauthnCredentials).toHaveBeenCalledWith({ userId: OTHER }, expect.anything());
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'mfa_reset',
        actorUserId: ME,
        before: { mfaEnabled: true, mfaMethod: 'totp' },
        after: { mfaEnabled: false, mfaMethod: null },
      });
    });

    it('refuses the caller own account with 403 SELF_EDIT_FORBIDDEN', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/users/${ME}/mfa/reset`,
        headers: auth,
        payload: {},
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SELF_EDIT_FORBIDDEN');
      expect(state.ops).toHaveLength(0);
    });

    it('answers 404 for an unknown user without a write', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: `/users/${OTHER}/mfa/reset`,
        headers: auth,
        payload: {},
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });
  });

  // ------------------------------------------- API keys on /users/me routes

  describe('API keys on the self-service routes', () => {
    function keyAuth(): { authorization: string } {
      return {
        authorization: `Bearer ${app.jwt.sign({ userId: ME, roleId: ROLE, isApiKey: true })}`,
      };
    }

    for (const [method, url, payload] of [
      ['GET', '/users/me/chatbot-ai-config', undefined],
      ['PUT', '/users/me/chatbot-ai-config', { provider: 'anthropic' }],
      ['DELETE', '/users/me/chatbot-ai-config', undefined],
      ['GET', '/users/me/support-ai-config', undefined],
      ['PUT', '/users/me/support-ai-config', { provider: 'anthropic' }],
      ['DELETE', '/users/me/support-ai-config', undefined],
      ['PATCH', '/users/me', { firstName: 'X' }],
      ['GET', '/users/me/mfa', undefined],
      ['POST', '/users/me/mfa/setup', { method: 'totp' }],
      ['POST', '/users/me/mfa/confirm', { method: 'totp', code: '123456' }],
      ['DELETE', '/users/me/mfa', { password: 'x' }],
      ['PUT', '/users/me/notification-preferences', { smsEnabled: true }],
    ] as const) {
      it(`refuses ${method} ${url} with 403 SESSION_REQUIRED`, async () => {
        const res = await app.inject({
          method,
          url,
          headers: keyAuth(),
          ...(payload != null ? { payload } : {}),
        });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('SESSION_REQUIRED');
        expect(state.ops).toHaveLength(0);
      });
    }

    it('lets an API key read the profile without users:read', async () => {
      setupDbResults([userRow({ id: ME })], [{ id: ROLE, name: 'admin' }], []);
      const res = await app.inject({ method: 'GET', url: '/users/me', headers: keyAuth() });
      expect(res.statusCode).toBe(200);
    });

    it('leaves out how the user signs in for an API key, never for a session', async () => {
      const signIn = {
        mustResetPassword: false,
        mfaEnabled: true,
        mfaMethod: 'totp',
        authSource: 'password',
        ssoLinkAllowed: false,
        ssoLinked: false,
        lastLoginAt: '2026-01-01T00:00:00.000Z',
      };
      const row = userRow({ id: ME, ...signIn });
      setupDbResults([row], [{ id: ROLE, name: 'admin' }], []);
      const key = await app.inject({ method: 'GET', url: '/users/me', headers: keyAuth() });
      expect(key.json()).toMatchObject({ id: ME, permissions: [] });
      for (const field of Object.keys(signIn)) expect(key.json()).not.toHaveProperty(field);

      setupDbResults([row], [{ id: ROLE, name: 'admin' }], []);
      const session = await app.inject({ method: 'GET', url: '/users/me', headers: auth });
      expect(session.json()).toMatchObject({ mfaEnabled: true, mfaMethod: 'totp' });
    });
  });

  // ------------------------------------------------------ MFA profile

  describe('required MFA', () => {
    const REQUIRED_ALL = {
      emailEnabled: true,
      totpEnabled: true,
      smsEnabled: false,
      required: 'all' as const,
      requiredRoles: [] as string[],
      webauthnEnabled: true,
      passkeyLoginEnabled: false,
      requireDrivers: false,
    };

    function enrollmentToken(sv = 0): string {
      return app.jwt.sign({ userId: OTHER, roleId: ROLE, mfaEnrollment: true, sv });
    }

    it('login of a required operator without MFA hands out the enrollment token and no session', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue(REQUIRED_ALL);
      setupDbResults([fullUser()], [{ name: 'viewer' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Whatever1' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toEqual({
        mfaEnrollmentRequired: true,
        enrollmentToken: expect.any(String),
        availableMethods: ['email', 'totp'],
        webauthnAvailable: true,
      });
      expect(cookieNames(res)).not.toContain('csms_token');
      expect(createRefreshToken).not.toHaveBeenCalled();
      const decoded = app.jwt.verify<Record<string, unknown>>(body.enrollmentToken);
      expect(decoded).toMatchObject({ userId: OTHER, mfaEnrollment: true, sv: 0 });
      // 10 minutes.
      expect(Number(decoded['exp']) - Number(decoded['iat'])).toBe(600);
    });

    it('login of a role outside the required list signs in as before', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        ...REQUIRED_ALL,
        required: 'roles',
        requiredRoles: ['admin'],
      });
      setupDbResults([fullUser()], [{ name: 'operator' }], [{ id: ROLE, name: 'operator' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Whatever1' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().mfaEnrollmentRequired).toBeUndefined();
      expect(res.json().token).toEqual(expect.any(String));
      expect(cookieNames(res)).toEqual(expect.arrayContaining(['csms_token', 'csms_refresh']));
    });

    it('login of a listed role without MFA gets the enrollment token', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        ...REQUIRED_ALL,
        required: 'roles',
        requiredRoles: ['admin'],
      });
      setupDbResults([fullUser()], [{ name: 'admin' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Whatever1' },
      });
      expect(res.json().mfaEnrollmentRequired).toBe(true);
      expect(cookieNames(res)).not.toContain('csms_token');
    });

    it('a user with MFA gets the MFA step, not enrollment', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue(REQUIRED_ALL);
      setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'c' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Whatever1' },
      });
      expect(res.json().mfaRequired).toBe(true);
      expect(res.json().mfaEnrollmentRequired).toBeUndefined();
    });

    it('setup takes the enrollment token as the subject', async () => {
      setupDbResults([{ mfaEnabled: false, mfaMethod: null }], [userRow({ mfaEnabled: false })]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: { authorization: `Bearer ${enrollmentToken()}` },
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        challengeId: 42,
        // The setup says where the code went, as the sign-in does.
        sentTo: expect.stringMatching(/^.\*{3}@/),
      });
      expect(createMfaChallenge).toHaveBeenCalledWith(client, {
        userId: OTHER,
        method: 'email',
        purpose: 'setup',
      });
    });

    it('setup answers 429 and sends no code over the resend cap', async () => {
      vi.mocked(createCappedMfaChallenge).mockResolvedValueOnce({
        limited: true,
        retryAfterSeconds: 300,
        openChallengeId: null,
      });
      setupDbResults([{ mfaEnabled: false, mfaMethod: null }], [userRow({ mfaEnabled: false })]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: { authorization: `Bearer ${enrollmentToken()}` },
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(429);
      expect(res.json()).toMatchObject({ code: 'MFA_RESEND_LIMITED', retryAfterSeconds: 300 });
      expect(res.headers['retry-after']).toBe('300');
      expect(dispatchSystemNotification).not.toHaveBeenCalled();
    });

    it('setup replaces a switched-off method that was the only factor', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({ ...REQUIRED_ALL, totpEnabled: false });
      setupDbResults([{ mfaEnabled: true, mfaMethod: 'totp' }], [userRow({ mfaEnabled: true })]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: { authorization: `Bearer ${enrollmentToken()}` },
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(200);
    });

    it('setup refuses the enrollment token once MFA is usable', async () => {
      setupDbResults([{ mfaEnabled: true, mfaMethod: 'totp' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: { authorization: `Bearer ${enrollmentToken()}` },
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('UNAUTHORIZED');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('setup refuses an enrollment token of an earlier session version', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: { authorization: `Bearer ${enrollmentToken(3)}` },
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'Session ended', code: 'UNAUTHORIZED' });
    });

    it('setup refuses an expired enrollment token', async () => {
      const expired = app.jwt.sign({
        userId: OTHER,
        roleId: ROLE,
        mfaEnrollment: true,
        sv: 0,
        exp: Math.floor(Date.now() / 1000) - 60,
      } as never);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: { authorization: `Bearer ${expired}` },
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(401);
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('confirm with the enrollment token signs the user in and returns the recovery codes', async () => {
      setupDbResults(
        [{ mfaEnabled: false, mfaMethod: null }],
        [{ totpSecretEnc: 'cipher', mfaEnabled: false }],
        [{ sessionVersion: 1 }],
        [],
        [
          {
            id: OTHER,
            email: 'op@example.com',
            firstName: 'Op',
            lastName: 'Erator',
            language: 'de',
            timezone: 'UTC',
            themePreference: 'light',
            roleId: ROLE,
            roleName: 'viewer',
          },
        ],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: { authorization: `Bearer ${enrollmentToken()}` },
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(body.recoveryCodes).toEqual(['abcde-fghjk']);
      expect(body.user).toMatchObject({ id: OTHER, email: 'op@example.com' });
      expect(body.role).toEqual({ id: ROLE, name: 'viewer' });
      expect(cookieNames(res)).toEqual(expect.arrayContaining(['csms_token', 'csms_refresh']));
      // One UPDATE enables MFA and raises the session version while it is still the
      // token's, which ends the enrollment token.
      const update = opsFor('update', 'users')[0];
      expect(argOf(update, 'set')).toMatchObject({ mfaEnabled: true, sessionVersion: 'sql' });
      expect(argOf(update, 'where')).toEqual([
        'and',
        ['eq', 'users.id', OTHER],
        ['eq', 'users.sessionVersion', 0],
      ]);
      expect(revokeAllUserSessions).toHaveBeenCalledWith(OTHER, expect.anything());
      expect(announceSessionChange).toHaveBeenCalledWith(OTHER);
      expect(endUserSessions).not.toHaveBeenCalled();
      const session = app.jwt.verify<Record<string, unknown>>(String(body.token));
      expect(session['mfaEnrollment']).toBeUndefined();
      expect(session['sv']).toBe(1);
      // The enrollment token is the proof: the sign-in that issued it checked the password.
      expect(checkFactorProof).not.toHaveBeenCalled();
    });

    it('of two parallel confirms with one enrollment token, the second issues no session', async () => {
      // The first confirm already raised the session version, so the guarded UPDATE
      // matches no row.
      setupDbResults(
        [{ mfaEnabled: false, mfaMethod: null }],
        [{ totpSecretEnc: 'cipher', mfaEnabled: false }],
        [],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: { authorization: `Bearer ${enrollmentToken()}` },
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'Session ended', code: 'UNAUTHORIZED' });
      expect(cookieNames(res)).not.toContain('csms_token');
      expect(createRefreshToken).not.toHaveBeenCalled();
      expect(revokeAllUserSessions).not.toHaveBeenCalled();
      expect(issueRecoveryCodes).not.toHaveBeenCalled();
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('login of a required operator answers 403 MFA_SETUP_UNAVAILABLE when no method can be set up', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        ...REQUIRED_ALL,
        emailEnabled: false,
        totpEnabled: false,
        smsEnabled: true,
      });
      // SMS only and no phone: nothing can be set up.
      setupDbResults([fullUser({ phone: null })], [{ name: 'viewer' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'op@example.com', password: 'Whatever1' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('MFA_SETUP_UNAVAILABLE');
      expect(cookieNames(res)).not.toContain('csms_token');
      expect(createRefreshToken).not.toHaveBeenCalled();
    });

    describe('fail closed when the MFA settings cannot be read', () => {
      beforeEach(() => {
        mfaRead.fails = true;
      });

      it('login of an operator without MFA answers 503 MFA_POLICY_UNAVAILABLE with no session', async () => {
        setupDbResults([fullUser()]);
        const res = await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'op@example.com', password: 'Whatever1' },
        });
        expect(res.statusCode).toBe(503);
        expect(res.json().code).toBe('MFA_POLICY_UNAVAILABLE');
        expect(cookieNames(res)).not.toContain('csms_token');
        expect(createRefreshToken).not.toHaveBeenCalled();
      });

      it('login of an operator with MFA still gets the MFA step', async () => {
        setupDbResults([fullUser({ mfaEnabled: true, mfaMethod: 'totp', totpSecretEnc: 'c' })]);
        const res = await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'op@example.com', password: 'Whatever1' },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().mfaRequired).toBe(true);
      });

      it('the forced password change keeps the new password and answers 503', async () => {
        setupDbResults([fullUser({ mustResetPassword: true })]);
        const res = await app.inject({
          method: 'POST',
          url: '/auth/force-change-password',
          payload: {
            email: 'op@example.com',
            currentPassword: 'Temp1',
            newPassword: 'NewPassword123',
          },
        });
        expect(res.statusCode).toBe(503);
        expect(res.json().code).toBe('MFA_POLICY_UNAVAILABLE');
        expect(argOf(opsFor('update', 'users')[0], 'set')).toMatchObject({
          mustResetPassword: false,
        });
        expect(createRefreshToken).not.toHaveBeenCalled();
      });

      it('disable answers 503 before any check or write', async () => {
        setupDbResults([
          { roleId: ROLE, passwordHash: '$argon2id$h', mfaEnabled: true, mfaMethod: 'totp' },
        ]);
        const res = await app.inject({
          method: 'DELETE',
          url: '/users/me/mfa',
          headers: auth,
          payload: { proof: { kind: 'totp', code: '123456' } },
        });
        expect(res.statusCode).toBe(503);
        expect(res.json().code).toBe('MFA_POLICY_UNAVAILABLE');
        expect(checkFactorProof).not.toHaveBeenCalled();
        expect(opsFor('update', 'users')).toHaveLength(0);
        expect(deleteRecoveryCodes).not.toHaveBeenCalled();
      });

      it('refresh answers 503 for a user without MFA and keeps the refresh token', async () => {
        vi.mocked(renewableTokenOwner).mockResolvedValue(OTHER);
        setupDbResults([
          { id: OTHER, roleId: ROLE, isActive: true, mfaEnabled: false, mfaMethod: null },
        ]);
        const res = await app.inject({
          method: 'POST',
          url: '/auth/refresh',
          cookies: { csms_refresh: app.signCookie('good') },
        });
        expect(res.statusCode).toBe(503);
        expect(res.json().code).toBe('MFA_POLICY_UNAVAILABLE');
        expect(renewSession).not.toHaveBeenCalled();
        expect(revokeRefreshToken).not.toHaveBeenCalled();
        expect(cookieNames(res)).not.toContain('csms_refresh');
      });

      it('refresh renews a user with MFA', async () => {
        vi.mocked(renewableTokenOwner).mockResolvedValue(OTHER);
        vi.mocked(renewSession).mockResolvedValue({
          status: 'renewed',
          accountId: OTHER,
          sessionVersion: 0,
          client: null,
          refreshToken: 'renewed-refresh',
        });
        setupDbResults(
          [{ id: OTHER, roleId: ROLE, isActive: true, mfaEnabled: true, mfaMethod: 'email' }],
          [{ id: OTHER, roleId: ROLE, isActive: true }],
        );
        const res = await app.inject({
          method: 'POST',
          url: '/auth/refresh',
          cookies: { csms_refresh: app.signCookie('good') },
        });
        expect(res.statusCode).toBe(200);
        expect(cookieNames(res)).toContain('csms_token');
      });
    });

    it('refresh of a required operator without MFA revokes the token and answers MFA_ENROLLMENT_REQUIRED', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue(REQUIRED_ALL);
      vi.mocked(renewableTokenOwner).mockResolvedValue(OTHER);
      setupDbResults(
        [{ id: OTHER, roleId: ROLE, isActive: true, mfaEnabled: false, mfaMethod: null }],
        [{ name: 'viewer' }],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: app.signCookie('good') },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('MFA_ENROLLMENT_REQUIRED');
      expect(renewableTokenOwner).toHaveBeenCalledWith({ rawToken: 'good', realm: 'operator' });
      expect(revokeRefreshToken).toHaveBeenCalledWith('good', { userId: expect.any(String) });
      expect(renewSession).not.toHaveBeenCalled();
      expect(createRefreshToken).not.toHaveBeenCalled();
      // The cookies are cleared, so the browser holds no session.
      expect(cookieNames(res)).toEqual(expect.arrayContaining(['csms_token', 'csms_refresh']));
    });

    it('refresh of a required operator with recovery codes left renews', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({ ...REQUIRED_ALL, totpEnabled: false });
      vi.mocked(countRecoveryCodes).mockResolvedValue(2);
      vi.mocked(renewableTokenOwner).mockResolvedValue(OTHER);
      vi.mocked(renewSession).mockResolvedValue({
        status: 'renewed',
        accountId: OTHER,
        sessionVersion: 0,
        client: null,
        refreshToken: 'renewed-refresh',
      });
      setupDbResults(
        [{ id: OTHER, roleId: ROLE, isActive: true, mfaEnabled: true, mfaMethod: 'totp' }],
        [{ id: OTHER, roleId: ROLE, isActive: true }],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: app.signCookie('good') },
      });
      expect(res.statusCode).toBe(200);
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it('refresh of an operator whose role required MFA does not cover renews', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        ...REQUIRED_ALL,
        required: 'roles',
        requiredRoles: ['admin'],
      });
      vi.mocked(renewableTokenOwner).mockResolvedValue(OTHER);
      vi.mocked(renewSession).mockResolvedValue({
        status: 'renewed',
        accountId: OTHER,
        sessionVersion: 0,
        client: null,
        refreshToken: 'renewed-refresh',
      });
      setupDbResults(
        [{ id: OTHER, roleId: ROLE, isActive: true, mfaEnabled: false, mfaMethod: null }],
        [{ name: 'viewer' }],
        [{ id: OTHER, roleId: ROLE, isActive: true }],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/auth/refresh',
        cookies: { csms_refresh: app.signCookie('good') },
      });
      expect(res.statusCode).toBe(200);
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it('GET /users/me/mfa reports required MFA for the role', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue(REQUIRED_ALL);
      setupDbResults(
        [
          {
            roleId: ROLE,
            mfaEnabled: true,
            mfaMethod: 'totp',
            email: 'op@example.com',
            phone: null,
          },
        ],
        [{ name: 'viewer' }],
      );
      const res = await app.inject({ method: 'GET', url: '/users/me/mfa', headers: auth });
      expect(res.json().requiredByPolicy).toBe(true);
    });

    it('disable answers 409 MFA_REQUIRED_BY_POLICY while required MFA covers the role', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue(REQUIRED_ALL);
      setupDbResults(
        [{ roleId: ROLE, passwordHash: '$argon2id$h', mfaEnabled: true, mfaMethod: 'totp' }],
        [{ name: 'viewer' }],
      );
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/mfa',
        headers: auth,
        payload: { proof: { kind: 'totp', code: '123456' } },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('MFA_REQUIRED_BY_POLICY');
      expect(checkFactorProof).not.toHaveBeenCalled();
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(deleteRecoveryCodes).not.toHaveBeenCalled();
      expect(endUserSessions).not.toHaveBeenCalled();
    });

    it('disable still works for a role outside the required list', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        ...REQUIRED_ALL,
        required: 'roles',
        requiredRoles: ['admin'],
      });
      setupDbResults(
        [{ roleId: ROLE, passwordHash: '$argon2id$h', mfaEnabled: true, mfaMethod: 'totp' }],
        [{ name: 'viewer' }],
      );
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/mfa',
        headers: auth,
        payload: { proof: { kind: 'totp', code: '123456' } },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('update', 'users')).toHaveLength(1);
    });

    it('disable never takes the password alone while the account holds a factor', async () => {
      vi.mocked(checkFactorProof).mockResolvedValueOnce({
        status: 400,
        body: {
          error: 'Confirm with a factor you have or a recovery code',
          code: 'VALIDATION_ERROR',
          proofKinds: ['totp', 'recovery_code'],
        },
      });
      setupDbResults(
        [{ roleId: ROLE, passwordHash: '$argon2id$h', mfaEnabled: true, mfaMethod: 'totp' }],
        [{ name: 'viewer' }],
      );
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/mfa',
        headers: auth,
        payload: { password: 'Correct1' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        proofKinds: ['totp', 'recovery_code'],
      });
      // The password field is not part of the body: the removal check gets no proof.
      expect(checkFactorProof).toHaveBeenCalledWith(
        expect.anything(),
        { userId: ME },
        undefined,
        'remove',
      );
      expect(argon2.verify).not.toHaveBeenCalled();
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(deleteRecoveryCodes).not.toHaveBeenCalled();
      expect(endUserSessions).not.toHaveBeenCalled();
    });

    it('an API key is not affected by required MFA', async () => {
      // API keys never pass a sign-in, so the setting never reaches them; the
      // self-service setup refuses them as before.
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: { authorization: `Bearer ${'a'.repeat(64)}` },
        payload: { method: 'email' },
      });
      expect(res.json().code).not.toBe('MFA_ENROLLMENT_REQUIRED');
    });
  });

  describe('MFA profile endpoints', () => {
    it('GET /users/me/mfa lists only the enabled methods', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults([
        { mfaEnabled: true, mfaMethod: 'totp', email: 'op@example.com', phone: '+12015550111' },
      ]);
      const res = await app.inject({ method: 'GET', url: '/users/me/mfa', headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        mfaEnabled: true,
        mfaMethod: 'totp',
        availableMethods: ['totp', 'sms'],
        recoveryCodesRemaining: 0,
        recoveryCodesUsedUp: false,
        requiredByPolicy: false,
        passkeyCount: 0,
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        factorProofKinds: [],
        lastFactorIsPasskey: false,
        lastFactorProofKinds: [],
        ssoProofUntil: null,
      });
    });

    it('GET /users/me/mfa counts the unused recovery codes', async () => {
      vi.mocked(countRecoveryCodes).mockResolvedValue(7);
      setupDbResults([
        { mfaEnabled: true, mfaMethod: 'totp', email: 'op@example.com', phone: null },
      ]);
      const res = await app.inject({ method: 'GET', url: '/users/me/mfa', headers: auth });
      expect(res.json().recoveryCodesRemaining).toBe(7);
      expect(countRecoveryCodes).toHaveBeenCalledWith({ userId: ME });
    });

    it('GET /users/me/mfa leaves out SMS without a phone number', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults([
        { mfaEnabled: false, mfaMethod: null, email: 'op@example.com', phone: null },
      ]);
      const res = await app.inject({ method: 'GET', url: '/users/me/mfa', headers: auth });
      expect(res.json().availableMethods).toEqual(['email', 'totp']);
    });

    it('POST /users/me/mfa/setup refuses SMS codes without a phone number', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults([
        {
          email: 'op@example.com',
          phone: null,
          firstName: 'Op',
          language: 'de',
          mfaEnabled: false,
        },
      ]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: auth,
        payload: { method: 'sms' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('POST /users/me/mfa/confirm answers 409 while MFA is enabled', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: true,
        smsEnabled: true,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults([{ totpSecretEnc: null, mfaEnabled: true }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'email', code: '123456', challengeId: 3 },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('MFA_ALREADY_ENABLED');
    });

    it('PATCH /users/me refuses to remove the phone of an SMS second factor', async () => {
      setupDbResults([{ mfaEnabled: true, mfaMethod: 'sms' }]);
      const res = await app.inject({
        method: 'PATCH',
        url: '/users/me',
        headers: auth,
        payload: { phone: null },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('GET /users/me/mfa defaults to disabled when the user row is missing', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: false,
        smsEnabled: false,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      setupDbResults([]);
      const res = await app.inject({ method: 'GET', url: '/users/me/mfa', headers: auth });
      // Without a row there is no email address to send a code to, so email is not offered.
      expect(res.json()).toEqual({
        mfaEnabled: false,
        mfaMethod: null,
        availableMethods: [],
        recoveryCodesRemaining: 0,
        recoveryCodesUsedUp: false,
        requiredByPolicy: false,
        passkeyCount: 0,
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        factorProofKinds: [],
        lastFactorIsPasskey: false,
        lastFactorProofKinds: [],
        ssoProofUntil: null,
      });
    });

    it('setup returns 403 MFA_METHOD_DISABLED for a disabled method', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: true,
        totpEnabled: false,
        smsEnabled: false,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: auth,
        payload: { method: 'sms' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('MFA_METHOD_DISABLED');
      expect(state.ops).toHaveLength(0);
    });

    it('setup returns 400 USER_NOT_FOUND for a missing user', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: auth,
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('USER_NOT_FOUND');
    });

    it('setup returns 409 MFA_ALREADY_ENABLED without overwriting the live secret', async () => {
      setupDbResults([{ email: 'op@example.com', mfaEnabled: true, language: 'en' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: auth,
        payload: { method: 'totp' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('MFA_ALREADY_ENABLED');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('TOTP setup stores the encrypted secret and returns a QR data URI', async () => {
      setupDbResults([{ email: 'op@example.com', mfaEnabled: false, language: 'en' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: auth,
        payload: { method: 'totp' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.secret).toBe('JBSWY3DPEHPK3PXP');
      expect(body.qrDataUri).toMatch(/^data:image\/png;base64,/);
      const update = opsFor('update', 'users')[0];
      expect(argOf(update, 'set')).toEqual({
        totpSecretEnc: 'enc(JBSWY3DPEHPK3PXP)',
        updatedAt: expect.any(Date),
      });
      expect(argOf(update, 'where')).toEqual(['eq', 'users.id', ME]);
      expect(createMfaChallenge).not.toHaveBeenCalled();
    });

    it('email setup sends a verification code and returns the challenge id', async () => {
      setupDbResults([
        {
          email: 'op@example.com',
          phone: null,
          firstName: null,
          mfaEnabled: false,
          language: 'en',
        },
      ]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/setup',
        headers: auth,
        payload: { method: 'email' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        challengeId: 42,
        // The setup says where the code went, as the sign-in does.
        sentTo: expect.stringMatching(/^.\*{3}@/),
      });
      expect(createMfaChallenge).toHaveBeenCalledWith(client, {
        userId: ME,
        method: 'email',
        purpose: 'setup',
      });
      expect(dispatchSystemNotification).toHaveBeenCalledWith(
        client,
        'mfa.VerificationCode',
        { email: 'op@example.com', phone: undefined, firstName: undefined, language: 'en' },
        { code: '654321' },
        expect.any(String),
      );
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('confirm returns 403 for a disabled method', async () => {
      vi.mocked(getMfaConfig).mockResolvedValue({
        emailEnabled: false,
        totpEnabled: false,
        smsEnabled: false,
        required: 'off' as const,
        requiredRoles: [] as string[],
        webauthnEnabled: true,
        passkeyLoginEnabled: false,
        requireDrivers: false,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('MFA_METHOD_DISABLED');
    });

    it('confirm returns 400 TOTP_NOT_CONFIGURED before setup', async () => {
      setupDbResults([{ totpSecretEnc: null }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('TOTP_NOT_CONFIGURED');
    });

    it('confirm treats an undecryptable secret as an invalid code', async () => {
      setupDbResults([{ totpSecretEnc: 'bad' }]);
      vi.mocked(decryptString).mockImplementation(() => {
        throw new Error('bad');
      });
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('confirm enables TOTP, revokes sessions and audits mfa_enabled', async () => {
      setupDbResults([{ totpSecretEnc: 'cipher' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(200);
      expect(matchTotpStep).toHaveBeenCalledWith('dec(cipher)', '123456');
      // The confirming code's step is stored, so it cannot sign in again.
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        mfaEnabled: true,
        mfaMethod: 'totp',
        totpLastStep: 1,
        mfaFailedCount: 0,
        mfaLockedUntil: null,
        updatedAt: expect.any(Date),
      });
      expect(endUserSessions).toHaveBeenCalledWith(ME, { apiKeys: false });
      expect(cookieNames(res)).toEqual(expect.arrayContaining(['csms_token', 'csms_refresh']));
      expect(auditCall()).toMatchObject({
        entityId: ME,
        action: 'mfa_enabled',
        after: { mfaMethod: 'totp' },
      });
      expect(issueRecoveryCodes).toHaveBeenCalledWith(
        { userId: ME },
        'generated',
        expect.anything(),
      );
      expect(res.json()).toEqual({ success: true, recoveryCodes: ['abcde-fghjk'] });
    });

    it('confirm with a session refuses a missing proof before checking the code', async () => {
      vi.mocked(checkFactorProof).mockResolvedValueOnce({
        status: 400,
        body: {
          error: 'Confirm with your current password to add a second factor',
          code: 'VALIDATION_ERROR',
          proofKinds: ['password'],
        },
      });
      setupDbResults([{ totpSecretEnc: 'cipher' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', proofKinds: ['password'] });
      expect(checkFactorProof).toHaveBeenCalledWith(expect.anything(), { userId: ME }, undefined);
      expect(matchTotpStep).not.toHaveBeenCalled();
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('confirm passes the proof of the body to the check', async () => {
      setupDbResults([{ totpSecretEnc: 'cipher' }]);
      const proof = { kind: 'password', password: 'secret' };
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'totp', code: '123456', proof },
      });
      expect(res.statusCode).toBe(200);
      expect(checkFactorProof).toHaveBeenCalledWith(expect.anything(), { userId: ME }, proof);
    });

    it('confirm keeps the recovery codes of an account that has some (passkeys only)', async () => {
      vi.mocked(countRecoveryCodes).mockResolvedValue(8);
      setupDbResults([{ totpSecretEnc: 'cipher' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'totp', code: '123456' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(issueRecoveryCodes).not.toHaveBeenCalled();
    });

    it('confirm verifies an SMS code against its challenge', async () => {
      setupDbResults([{ totpSecretEnc: null, mfaEnabled: false, phone: '+12015550111' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'sms', code: '123456', challengeId: 3 },
      });
      expect(res.statusCode).toBe(200);
      // A setup code confirms only the number the user has now.
      expect(verifyMfaChallenge).toHaveBeenCalledWith(client, 3, '123456', {
        userId: ME,
        method: 'sms',
        purpose: 'setup',
        destination: '+12015550111',
      });
      expect(argOf(opsFor('update', 'users')[0], 'set')).toMatchObject({ mfaMethod: 'sms' });
    });

    it('confirm rejects a wrong SMS code without enabling MFA', async () => {
      vi.mocked(verifyMfaChallenge).mockResolvedValue('invalid');
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'email', code: '123456', challengeId: 3 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(endUserSessions).not.toHaveBeenCalled();
    });

    it('confirm rejects an email code without a challengeId', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/users/me/mfa/confirm',
        headers: auth,
        payload: { method: 'email', code: '123456' },
      });
      expect(res.statusCode).toBe(400);
      expect(verifyMfaChallenge).not.toHaveBeenCalled();
    });

    it('disable returns 400 USER_NOT_FOUND for a missing user', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/mfa',
        headers: auth,
        payload: { proof: { kind: 'totp', code: '123456' } },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('USER_NOT_FOUND');
    });

    it('disable keeps MFA on when the proof is refused', async () => {
      vi.mocked(checkFactorProof).mockResolvedValueOnce({
        status: 400,
        body: { error: 'Invalid verification code', code: 'MFA_CODE_INVALID' },
      });
      setupDbResults([{ mfaEnabled: true, mfaMethod: 'totp' }]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/mfa',
        headers: auth,
        payload: { proof: { kind: 'totp', code: '000000' } },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('MFA_CODE_INVALID');
      expect(opsFor('update', 'users')).toHaveLength(0);
      expect(deleteRecoveryCodes).not.toHaveBeenCalled();
      expect(deleteWebauthnCredentials).not.toHaveBeenCalled();
      expect(endUserSessions).not.toHaveBeenCalled();
    });

    it('disable clears MFA fields, revokes sessions and audits the before state', async () => {
      setupDbResults([{ mfaEnabled: true, mfaMethod: 'email' }]);
      const proof = { kind: 'recovery_code', recoveryCode: 'abcde-fghjk' };
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/mfa',
        headers: auth,
        payload: { proof },
      });
      expect(res.statusCode).toBe(200);
      expect(checkFactorProof).toHaveBeenCalledWith(
        expect.anything(),
        { userId: ME },
        expect.objectContaining(proof),
        'remove',
      );
      expect(argon2.verify).not.toHaveBeenCalled();
      expect(argOf(opsFor('update', 'users')[0], 'set')).toEqual({
        mfaEnabled: false,
        mfaMethod: null,
        totpSecretEnc: null,
        totpLastStep: null,
        updatedAt: expect.any(Date),
      });
      expect(endUserSessions).toHaveBeenCalledWith(ME, { apiKeys: false });
      expect(deleteRecoveryCodes).toHaveBeenCalledWith({ userId: ME }, expect.anything());
      expect(deleteWebauthnCredentials).toHaveBeenCalledWith({ userId: ME }, expect.anything());
      expect(auditCall()).toMatchObject({
        action: 'mfa_disabled',
        before: { mfaEnabled: true, mfaMethod: 'email' },
        after: { mfaEnabled: false, mfaMethod: null },
      });
    });
  });

  // -------------------------------------------- notification preferences

  describe('notification preferences', () => {
    it('GET defaults smsEnabled to true without a stored row', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/notification-preferences',
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ smsEnabled: true, aiDigestEmail: false });
    });

    it('GET returns the stored preference', async () => {
      setupDbResults([{ userId: ME, smsEnabled: false, aiDigestEmail: true }]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/notification-preferences',
        headers: auth,
      });
      expect(res.json()).toEqual({ smsEnabled: false, aiDigestEmail: true });
      expect(argOf(opsFor('select', 'userNotificationPreferences')[0], 'where')).toEqual([
        'eq',
        'userNotificationPreferences.userId',
        ME,
      ]);
    });

    it('PUT upserts the preference for the caller', async () => {
      setupDbResults(
        [{ smsEnabled: true, aiDigestEmail: false }],
        [{ userId: ME, smsEnabled: false, aiDigestEmail: false }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/notification-preferences',
        headers: auth,
        payload: { smsEnabled: false },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ smsEnabled: false, aiDigestEmail: false });
      const op = opsFor('insert', 'userNotificationPreferences')[0];
      expect(argOf(op, 'values')).toEqual({ userId: ME, smsEnabled: false });
      expect(argOf(op, 'onConflictDoUpdate')).toEqual({
        target: ['userNotificationPreferences.userId'],
        set: { smsEnabled: false, updatedAt: expect.any(Date) },
      });
      expect(auditCall()).toMatchObject({
        entityId: ME,
        action: 'updated',
        before: { smsEnabled: true },
        after: { smsEnabled: false },
        notes: 'notification preferences',
      });
    });

    it('PUT changes only the AI digest opt-in when it is the only field sent', async () => {
      setupDbResults(
        [{ smsEnabled: true, aiDigestEmail: true }],
        [{ userId: ME, smsEnabled: true, aiDigestEmail: true }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/notification-preferences',
        headers: auth,
        payload: { aiDigestEmail: true },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ smsEnabled: true, aiDigestEmail: true });
      const op = opsFor('insert', 'userNotificationPreferences')[0];
      expect(argOf(op, 'values')).toEqual({ userId: ME, aiDigestEmail: true });
      expect(argOf(op, 'onConflictDoUpdate')).toEqual({
        target: ['userNotificationPreferences.userId'],
        set: { aiDigestEmail: true, updatedAt: expect.any(Date) },
      });
      // Nothing changed: no audit row.
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('PUT rejects an empty body', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/notification-preferences',
        headers: auth,
        payload: {},
      });
      expect(res.statusCode).toBe(400);
      expect(state.ops).toHaveLength(0);
    });

    it('PUT rejects a non-boolean body', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/notification-preferences',
        headers: auth,
        payload: { smsEnabled: 'maybe' },
      });
      expect(res.statusCode).toBe(400);
      expect(state.ops).toHaveLength(0);
    });
  });

  // -------------------------------------------------- chatbot AI config

  describe('chatbot AI config', () => {
    const empty = {
      configured: false,
      provider: null,
      apiKey: null,
      apiKeyConfigured: false,
      model: null,
      effort: null,
      systemPrompt: null,
    };

    it('GET reports not configured without a row', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(empty);
    });

    it('GET reports not configured for a cleared row kept for support AI', async () => {
      setupDbResults([{ provider: '', apiKeyEnc: '' }]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
      });
      expect(res.json()).toEqual(empty);
      expect(decryptString).not.toHaveBeenCalled();
    });

    it('GET says that a key is stored, never the key, and returns the effort', async () => {
      setupDbResults([
        {
          provider: 'anthropic',
          apiKeyEnc: 'cipher',
          model: 'claude-x',
          effort: 'high',
          systemPrompt: 'Be brief',
        },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
      });
      expect(res.json()).toEqual({
        configured: true,
        provider: 'anthropic',
        apiKey: null,
        apiKeyConfigured: true,
        model: 'claude-x',
        effort: 'high',
        systemPrompt: 'Be brief',
      });
      expect(decryptString).not.toHaveBeenCalled();
    });

    it('GET still says that a key is stored when the encryption key is empty', async () => {
      state.cfg['SETTINGS_ENCRYPTION_KEY'] = '';
      setupDbResults([
        {
          provider: 'openai',
          apiKeyEnc: 'cipher',
          model: null,
          effort: null,
          systemPrompt: null,
        },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
      });
      expect(res.json()).toEqual({
        ...empty,
        configured: true,
        apiKeyConfigured: true,
        provider: 'openai',
      });
      expect(decryptString).not.toHaveBeenCalled();
    });

    it('PUT encrypts the key and upserts all fields', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: {
          provider: 'gemini',
          apiKey: 'sk-plain',
          model: 'g-1',
          effort: 'low',
          systemPrompt: 'Hi',
        },
      });
      expect(res.statusCode).toBe(200);
      const op = opsFor('insert', 'chatbotAiConfigs')[0];
      const expected = {
        provider: 'gemini',
        apiKeyEnc: 'enc(sk-plain)',
        model: 'g-1',
        effort: 'low',
        systemPrompt: 'Hi',
        updatedAt: expect.any(Date),
      };
      expect(argOf(op, 'values')).toEqual({ userId: ME, ...expected });
      expect(argOf(op, 'onConflictDoUpdate')).toEqual({
        target: 'chatbotAiConfigs.userId',
        set: expected,
      });
    });

    it('PUT stores nulls for omitted optional fields', async () => {
      await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'k' },
      });
      expect(argOf(opsFor('insert', 'chatbotAiConfigs')[0], 'values')).toMatchObject({
        model: null,
        effort: null,
        systemPrompt: null,
      });
    });

    it('PUT stores no prompt for an unchanged built-in prompt of any language', async () => {
      await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: {
          provider: 'openai',
          apiKey: 'k',
          systemPrompt: `  ${defaultSystemPrompt('chatbot', 'zh')}\n`,
        },
      });
      expect(argOf(opsFor('insert', 'chatbotAiConfigs')[0], 'values')).toMatchObject({
        systemPrompt: null,
      });
    });

    it('PUT fails with 500 and stores nothing when the encryption key is empty', async () => {
      state.cfg['SETTINGS_ENCRYPTION_KEY'] = '';
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'k' },
      });
      expect(res.statusCode).toBe(500);
      expect(state.ops).toHaveLength(0);
    });

    it('PUT without a key keeps the stored one, only with the provider it was saved for', async () => {
      state.cfg['SETTINGS_ENCRYPTION_KEY'] = '';
      setupDbResults(
        [
          {
            provider: 'openai',
            apiKeyEnc: 'cipher',
            model: 'm1',
            effort: null,
            systemPrompt: null,
          },
        ],
        [{ id: 1 }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'openai', model: 'm2' },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('insert', 'chatbotAiConfigs')).toHaveLength(0);
      const op = opsFor('update', 'chatbotAiConfigs')[0];
      expect(argOf(op, 'set')).toEqual({
        provider: 'openai',
        model: 'm2',
        effort: null,
        systemPrompt: null,
        updatedAt: expect.any(Date),
      });
      // The guard of the update itself, so a save at the same time cannot swap the provider.
      expect(argOf(op, 'where')).toEqual([
        'and',
        ['eq', 'chatbotAiConfigs.userId', ME],
        ['eq', 'chatbotAiConfigs.provider', 'openai'],
        ['ne', 'chatbotAiConfigs.apiKeyEnc', ''],
      ]);
      expect(auditCall()).toMatchObject({ before: { model: 'm1' }, after: { model: 'm2' } });
    });

    it('PUT without a key and without a stored one for the provider answers 400', async () => {
      setupDbResults(
        [
          {
            provider: 'openai',
            apiKeyEnc: 'cipher',
            model: null,
            effort: null,
            systemPrompt: null,
          },
        ],
        [],
      );
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'gemini' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('AI_API_KEY_REQUIRED');
      expect(opsFor('insert', 'chatbotAiConfigs')).toHaveLength(0);
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('PUT rejects an unknown effort', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'k', effort: 'max' },
      });
      expect(res.statusCode).toBe(400);
      expect(state.ops).toHaveLength(0);
    });

    it('DELETE is a no-op without a row', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('delete', 'chatbotAiConfigs')).toHaveLength(0);
      expect(opsFor('update', 'chatbotAiConfigs')).toHaveLength(0);
    });

    it('PUT audits a new configuration with the key as set, never its value', async () => {
      setupDbResults([]);
      await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'sk-secret', model: 'm1' },
      });
      expect(auditCall()).toMatchObject({
        entityId: ME,
        action: 'updated',
        before: { configured: false, apiKey: 'unset' },
        after: { configured: true, provider: 'openai', model: 'm1', apiKey: 'set' },
        notes: 'personal AI configuration',
      });
      expect(JSON.stringify(auditCall())).not.toContain('sk-secret');
    });

    it('PUT audits a replaced key and the changed fields only', async () => {
      setupDbResults([
        {
          provider: 'openai',
          apiKeyEnc: 'old-cipher',
          model: 'm1',
          effort: null,
          systemPrompt: null,
        },
      ]);
      vi.mocked(decryptString).mockReturnValueOnce('sk-old');
      await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'sk-new', model: 'm2' },
      });
      expect(auditCall()).toMatchObject({
        before: { model: 'm1', apiKey: 'set' },
        after: { model: 'm2', apiKey: 'replaced' },
      });
      expect(auditCall()['after']).not.toHaveProperty('provider');
    });

    it('PUT with the same key and fields writes no audit row', async () => {
      setupDbResults([
        { provider: 'openai', apiKeyEnc: 'cipher', model: null, effort: null, systemPrompt: null },
      ]);
      vi.mocked(decryptString).mockReturnValueOnce('k');
      await app.inject({
        method: 'PUT',
        url: '/users/me/chatbot-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'k' },
      });
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('DELETE drops the row when no support AI config shares it', async () => {
      setupDbResults(
        [{ supportAiApiKeyEnc: '' }],
        [
          {
            provider: 'openai',
            apiKeyEnc: 'cipher',
            model: null,
            effort: null,
            systemPrompt: null,
          },
        ],
      );
      await app.inject({ method: 'DELETE', url: '/users/me/chatbot-ai-config', headers: auth });
      expect(auditCall()).toMatchObject({
        entityId: ME,
        action: 'updated',
        before: { configured: true, provider: 'openai', apiKey: 'set' },
        after: { configured: false, apiKey: 'unset' },
      });
      expect(argOf(opsFor('delete', 'chatbotAiConfigs')[0], 'where')).toEqual([
        'eq',
        'chatbotAiConfigs.userId',
        ME,
      ]);
      expect(opsFor('update', 'chatbotAiConfigs')).toHaveLength(0);
    });

    it('DELETE blanks only the chatbot columns when a support AI config exists', async () => {
      setupDbResults([{ supportAiApiKeyEnc: 'support-cipher' }]);
      await app.inject({ method: 'DELETE', url: '/users/me/chatbot-ai-config', headers: auth });
      expect(opsFor('delete', 'chatbotAiConfigs')).toHaveLength(0);
      expect(argOf(opsFor('update', 'chatbotAiConfigs')[0], 'set')).toEqual({
        provider: '',
        apiKeyEnc: '',
        model: null,
        effort: null,
        systemPrompt: null,
        updatedAt: expect.any(Date),
      });
    });
  });

  // --------------------------------------------------- support AI config

  describe('support AI config', () => {
    const empty = {
      configured: false,
      provider: null,
      apiKey: null,
      apiKeyConfigured: false,
      model: null,
      effort: null,
      systemPrompt: null,
      tone: null,
    };

    it('GET reports not configured without a row', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/support-ai-config',
        headers: auth,
      });
      expect(res.json()).toEqual(empty);
    });

    it('GET reports not configured when only the chatbot config exists', async () => {
      setupDbResults([{ supportAiProvider: null, supportAiApiKeyEnc: null }]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/support-ai-config',
        headers: auth,
      });
      expect(res.json()).toEqual(empty);
    });

    it('GET says that a support key is stored, never the key', async () => {
      setupDbResults([
        {
          supportAiProvider: 'anthropic',
          supportAiApiKeyEnc: 'scipher',
          supportAiModel: 'm',
          supportAiEffort: 'medium',
          supportAiSystemPrompt: 'sp',
          supportAiTone: 'formal',
        },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/support-ai-config',
        headers: auth,
      });
      expect(res.json()).toEqual({
        configured: true,
        provider: 'anthropic',
        apiKey: null,
        apiKeyConfigured: true,
        model: 'm',
        effort: 'medium',
        systemPrompt: 'sp',
        tone: 'formal',
      });
      expect(decryptString).not.toHaveBeenCalled();
    });

    it('GET returns a null key when the stored support key is empty', async () => {
      setupDbResults([
        {
          supportAiProvider: 'openai',
          supportAiApiKeyEnc: '',
          supportAiModel: null,
          supportAiEffort: null,
          supportAiSystemPrompt: null,
          supportAiTone: null,
        },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/users/me/support-ai-config',
        headers: auth,
      });
      expect(res.json()).toEqual({ ...empty, configured: true, provider: 'openai' });
      expect(decryptString).not.toHaveBeenCalled();
    });

    it('PUT updates only support columns on an existing row', async () => {
      setupDbResults(
        [{ provider: 'openai', apiKeyEnc: 'c', supportAiApiKeyEnc: null }],
        [{ id: 1 }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/support-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'sk', tone: 'friendly', effort: 'high' },
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('insert', 'chatbotAiConfigs')).toHaveLength(0);
      const op = opsFor('update', 'chatbotAiConfigs')[0];
      expect(argOf(op, 'set')).toEqual({
        supportAiProvider: 'openai',
        supportAiApiKeyEnc: 'enc(sk)',
        supportAiModel: null,
        supportAiEffort: 'high',
        supportAiSystemPrompt: null,
        supportAiTone: 'friendly',
        updatedAt: expect.any(Date),
      });
      expect(argOf(op, 'where')).toEqual(['eq', 'chatbotAiConfigs.userId', ME]);
      expect(auditCall()).toMatchObject({
        entityId: ME,
        action: 'updated',
        before: { configured: false, apiKey: 'unset' },
        after: { configured: true, provider: 'openai', tone: 'friendly', apiKey: 'set' },
        notes: 'personal support AI configuration',
      });
    });

    it('PUT inserts a row with an empty chatbot key when none exists', async () => {
      setupDbResults([]);
      await app.inject({
        method: 'PUT',
        url: '/users/me/support-ai-config',
        headers: auth,
        payload: {
          provider: 'deepseek',
          apiKey: 'sk',
          model: 'gm',
          systemPrompt: 'x',
        },
      });
      expect(argOf(opsFor('insert', 'chatbotAiConfigs')[0], 'values')).toEqual({
        userId: ME,
        provider: 'deepseek',
        apiKeyEnc: '',
        supportAiProvider: 'deepseek',
        supportAiApiKeyEnc: 'enc(sk)',
        supportAiModel: 'gm',
        supportAiEffort: null,
        supportAiSystemPrompt: 'x',
        supportAiTone: null,
        updatedAt: expect.any(Date),
      });
    });

    it('PUT fails with 500 when the encryption key is empty', async () => {
      state.cfg['SETTINGS_ENCRYPTION_KEY'] = '';
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/support-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'sk' },
      });
      expect(res.statusCode).toBe(500);
      expect(state.ops).toHaveLength(0);
    });

    it('PUT without a key keeps the stored support key, only with its own provider', async () => {
      const stored = {
        supportAiProvider: 'openai',
        supportAiApiKeyEnc: 'scipher',
        supportAiModel: null,
        supportAiEffort: null,
        supportAiSystemPrompt: null,
        supportAiTone: null,
      };
      setupDbResults([stored], [{ id: 1 }]);
      const kept = await app.inject({
        method: 'PUT',
        url: '/users/me/support-ai-config',
        headers: auth,
        payload: { provider: 'openai', tone: 'formal' },
      });
      expect(kept.statusCode).toBe(200);
      const op = opsFor('update', 'chatbotAiConfigs')[0];
      expect(argOf(op, 'set')).not.toHaveProperty('supportAiApiKeyEnc');
      expect(argOf(op, 'where')).toEqual([
        'and',
        ['eq', 'chatbotAiConfigs.userId', ME],
        ['eq', 'chatbotAiConfigs.supportAiProvider', 'openai'],
        ['ne', 'chatbotAiConfigs.supportAiApiKeyEnc', ''],
      ]);

      setupDbResults([stored], []);
      const refused = await app.inject({
        method: 'PUT',
        url: '/users/me/support-ai-config',
        headers: auth,
        payload: { provider: 'gemini' },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().code).toBe('AI_API_KEY_REQUIRED');
      expect(opsFor('insert', 'chatbotAiConfigs')).toHaveLength(0);
    });

    it('PUT rejects an unknown tone', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: '/users/me/support-ai-config',
        headers: auth,
        payload: { provider: 'openai', apiKey: 'sk', tone: 'sarcastic' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('DELETE is a no-op without a row', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/users/me/support-ai-config',
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(opsFor('delete', 'chatbotAiConfigs')).toHaveLength(0);
      expect(opsFor('update', 'chatbotAiConfigs')).toHaveLength(0);
    });

    it('DELETE drops the row when the chatbot config is empty', async () => {
      setupDbResults([{ provider: 'openai', apiKeyEnc: '' }]);
      await app.inject({ method: 'DELETE', url: '/users/me/support-ai-config', headers: auth });
      expect(opsFor('delete', 'chatbotAiConfigs')).toHaveLength(1);
      expect(opsFor('update', 'chatbotAiConfigs')).toHaveLength(0);
    });

    it('DELETE clears only the support columns when a chatbot config exists', async () => {
      setupDbResults([{ provider: 'openai', apiKeyEnc: 'cipher' }]);
      await app.inject({ method: 'DELETE', url: '/users/me/support-ai-config', headers: auth });
      expect(opsFor('delete', 'chatbotAiConfigs')).toHaveLength(0);
      expect(argOf(opsFor('update', 'chatbotAiConfigs')[0], 'set')).toEqual({
        supportAiProvider: null,
        supportAiApiKeyEnc: null,
        supportAiModel: null,
        supportAiEffort: null,
        supportAiSystemPrompt: null,
        supportAiTone: null,
        updatedAt: expect.any(Date),
      });
    });
  });

  // --------------------------------------------------------- permissions

  describe('fleet users', () => {
    const FM_ROLE = 'rol_000000000004';
    const FLEET_A = 'flt_aaaaaaaaaaaa';
    const FLEET_B = 'flt_bbbbbbbbbbbb';
    const FLEET_PERMS = [
      'fleets:read',
      'sessions:read',
      'payments:read',
      'fleetCards:read',
      'fleetCards:write',
    ];

    beforeEach(() => {
      actorPermissions.value = [...ALL_MOCK_PERMISSIONS, ...FLEET_PERMS];
      vi.mocked(isFleetEnabled).mockResolvedValue(true);
    });
    afterEach(() => {
      actorPermissions.value = ALL_MOCK_PERMISSIONS;
      vi.mocked(getUserSiteIds).mockResolvedValue(null);
      vi.mocked(isFleetEnabled).mockResolvedValue(true);
    });

    it('creates a Fleet Manager user in the fleets scope with its fleets in one transaction', async () => {
      setupDbResults(
        [], // no user with the email
        [{ id: FM_ROLE, name: 'fleet_manager' }],
        [{ id: FLEET_A }, { id: FLEET_B }],
        [{ id: OTHER, email: 'fm@example.com', firstName: null, lastName: null, roleId: FM_ROLE }],
        [{ id: FLEET_A }, { id: FLEET_B }], // the fleets, locked
        [], // the fleet assignments
        [], // the permissions
        [], // the setup link
        [{ name: 'City Buses' }, { name: 'Airport Shuttles' }], // the invitation's fleet names
      );
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: {
          email: 'fm@example.com',
          roleId: FM_ROLE,
          fleetIds: [FLEET_A, FLEET_B, FLEET_A],
        },
      });
      expect(res.statusCode).toBe(201);
      // A fleet user gets the fleet manager invitation, with its fleets and the guide link.
      const notify = vi.mocked(dispatchSystemNotification).mock.calls[0];
      expect(notify?.[1]).toBe('operator.FleetManagerInvite');
      expect(notify?.[3]).toMatchObject({
        email: 'fm@example.com',
        fleetNames: 'Airport Shuttles, City Buses',
        fleetCount: 2,
      });
      expect(notify?.[3]).not.toHaveProperty('guideUrl');
      expect((notify?.[3] as Record<string, string>)['setPasswordUrl']).toMatch(
        /token=[0-9a-f]{64}$/,
      );
      expect(res.json()).toMatchObject({
        accessScope: 'fleets',
        fleetIds: [FLEET_A, FLEET_B],
        hasAllSiteAccess: false,
      });
      expect(argOf(opsFor('insert', 'users')[0], 'values')).toMatchObject({
        accessScope: 'fleets',
        hasAllSiteAccess: false,
      });
      expect(argOf(opsFor('insert', 'userFleetAssignments')[0], 'values')).toEqual([
        { userId: OTHER, fleetId: FLEET_A },
        { userId: OTHER, fleetId: FLEET_B },
      ]);
      expect(argOf(opsFor('insert', 'userPermissions')[0], 'values')).toEqual(
        FLEET_PERMS.map((permission) => ({ userId: OTHER, permission })),
      );
      expect(opsFor('insert', 'userSiteAssignments')).toHaveLength(0);
      expect(auditCall().after).toMatchObject({
        accessScope: 'fleets',
        fleetIds: [FLEET_A, FLEET_B],
      });
    });

    it('refuses the fleets scope from a site-restricted operator before any lookup', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValue(['site-a']);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'fm@example.com', roleId: FM_ROLE, accessScope: 'fleets', siteIds: [] },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FORBIDDEN');
      expect(state.ops).toHaveLength(0);
    });

    it('refuses the Fleet Manager role from a site-restricted operator', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValue(['site-a']);
      setupDbResults([], [{ id: FM_ROLE, name: 'fleet_manager' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'fm@example.com', roleId: FM_ROLE, siteIds: ['site-a'] },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FORBIDDEN');
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('answers FLEET_DISABLED for a fleet user while the Fleets feature is off', async () => {
      vi.mocked(isFleetEnabled).mockResolvedValue(false);
      setupDbResults([], [{ id: FM_ROLE, name: 'fleet_manager' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'fm@example.com', roleId: FM_ROLE },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FLEET_DISABLED');
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('refuses permissions outside the fleet user list and names them', async () => {
      setupDbResults([], [{ id: FM_ROLE, name: 'fleet_manager' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: {
          email: 'fm@example.com',
          roleId: FM_ROLE,
          permissions: ['fleets:read', 'stations:read', 'stations:write'],
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'FLEET_USER_PERMISSION_NOT_ALLOWED',
        details: { permissions: ['stations:read', 'stations:write'] },
      });
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it.each(['operator', 'viewer', 'admin', 'my_custom_role'])(
      'refuses fleets access for the %s role on create',
      async (name) => {
        setupDbResults([], [{ id: ROLE, name }]);
        const res = await app.inject({
          method: 'POST',
          url: '/users',
          headers: auth,
          payload: { email: 'op@example.com', roleId: ROLE, accessScope: 'fleets' },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({
          code: 'VALIDATION_ERROR',
          error: 'Fleets access is only for the Fleet Manager role',
          details: { field: 'roleId' },
        });
        expect(opsFor('insert', 'users')).toHaveLength(0);
      },
    );

    it('creates a site role with sites access when accessScope is left out', async () => {
      setupDbResults(
        [], // no user with the email
        [{ id: ROLE, name: 'operator' }],
        [{ id: OTHER, email: 'op@example.com', firstName: null, lastName: null, roleId: ROLE }],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'op@example.com', roleId: ROLE, hasAllSiteAccess: true },
      });
      expect(res.statusCode).toBe(201);
      expect(argOf(opsFor('insert', 'users')[0], 'values')).toMatchObject({
        accessScope: 'sites',
      });
    });

    it('refuses site access for a fleet user and fleets for a site user', async () => {
      setupDbResults([], [{ id: FM_ROLE, name: 'fleet_manager' }]);
      const withSites = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'fm@example.com', roleId: FM_ROLE, siteIds: ['site-a'] },
      });
      expect(withSites.statusCode).toBe(400);
      expect(withSites.json().code).toBe('VALIDATION_ERROR');

      setupDbResults([], [{ id: ROLE, name: 'operator' }]);
      const withFleets = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: {
          email: 'op2@example.com',
          roleId: ROLE,
          accessScope: 'sites',
          fleetIds: [FLEET_A],
        },
      });
      expect(withFleets.statusCode).toBe(400);
      expect(withFleets.json().code).toBe('VALIDATION_ERROR');
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('answers INVALID_FLEET_IDS for an unknown fleet', async () => {
      setupDbResults([], [{ id: FM_ROLE, name: 'fleet_manager' }], [{ id: FLEET_A }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'fm@example.com', roleId: FM_ROLE, fleetIds: [FLEET_A, FLEET_B] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_FLEET_IDS');
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('answers INVALID_FLEET_IDS when a fleet is deleted before the user is stored', async () => {
      setupDbResults(
        [],
        [{ id: FM_ROLE, name: 'fleet_manager' }],
        [{ id: FLEET_A }, { id: FLEET_B }],
        [{ id: OTHER, email: 'fm@example.com', firstName: null, lastName: null, roleId: FM_ROLE }],
        [{ id: FLEET_B }], // the fleets, locked
      );
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'fm@example.com', roleId: FM_ROLE, fleetIds: [FLEET_A, FLEET_B] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_FLEET_IDS');
      expect(opsFor('insert', 'userFleetAssignments')).toHaveLength(0);
    });

    it('moves a site user to fleets with the Fleet Manager role, clearing its sites', async () => {
      setupDbResults(
        [userRow({ accessScope: 'sites' })], // before
        [], // the target's permissions (subset of the actor's)
        [{ id: FM_ROLE, name: 'fleet_manager' }],
        [{ id: FLEET_A }],
        [{ permission: 'stations:read' }], // stored permissions: what the role grants
        // Sites and permissions before the change, kept in the audit row.
        [{ siteId: 'site-old' }],
        [{ permission: 'stations:read' }],
        [userRow({ accessScope: 'fleets', roleId: FM_ROLE })], // update returning
        [{ siteId: 'site-old' }], // the sites under the lock
        [], // clearing the sites
        [], // the fleets under the lock
        [{ id: FLEET_A }], // the fleets, locked
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: FM_ROLE, fleetIds: [FLEET_A] },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toMatchObject({
        accessScope: 'fleets',
        hasAllSiteAccess: false,
        roleId: FM_ROLE,
      });
      expect(opsFor('delete', 'userSiteAssignments')).toHaveLength(1);
      expect(opsFor('insert', 'userSiteAssignments')).toHaveLength(0);
      expect(argOf(opsFor('insert', 'userFleetAssignments')[0], 'values')).toEqual([
        { userId: OTHER, fleetId: FLEET_A },
      ]);
      // The fleets are held in the order a fleet delete takes them, before their assignments change.
      const lock = state.ops.findIndex((op) => op.calls.some((c) => c.args[0] === 'key share'));
      expect(argOf(state.ops[lock], 'orderBy')).toBe('fleets.id');
      expect(lock).toBeLessThan(
        state.ops.findIndex((op) => op.kind === 'delete' && op.table === 'userFleetAssignments'),
      );
      expect(bumpSessionVersion).toHaveBeenCalled();
      expect(invalidateSiteAccessCache).toHaveBeenCalledWith(OTHER);
      expect(invalidatePermissionCache).toHaveBeenCalledWith(OTHER);
      const audit = auditCall();
      expect(audit.action).toBe('role_changed');
      expect(audit.before).toMatchObject({
        accessScope: 'sites',
        siteIds: ['site-old'],
        fleetIds: [],
      });
    });

    it('refuses a move to fleets while the stored permissions exceed the fleet user list', async () => {
      setupDbResults(
        [userRow({ accessScope: 'sites', roleId: FM_ROLE })],
        [], // the target's permissions (subset of the actor's)
        [{ name: 'fleet_manager' }], // the stored role
        [{ permission: 'stations:write' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { accessScope: 'fleets' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'FLEET_USER_PERMISSION_NOT_ALLOWED',
        details: { permissions: ['stations:write'] },
      });
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('moves a fleet user back to sites and clears its fleets', async () => {
      setupDbResults(
        [userRow({ accessScope: 'fleets' })],
        [], // the target's permissions (subset of the actor's)
        [{ name: 'operator' }], // the stored role
        [], // sites before
        [], // permissions before
        [{ fleetId: FLEET_A }], // fleets before
        [userRow({ accessScope: 'sites' })], // update returning
        [{ fleetId: FLEET_A }], // the fleets under the lock
        [{ id: FLEET_A }], // the fleets, locked
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { accessScope: 'sites' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().fleetIds).toEqual([]);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toMatchObject({ accessScope: 'sites' });
      expect(opsFor('delete', 'userFleetAssignments')).toHaveLength(1);
      expect(opsFor('insert', 'userFleetAssignments')).toHaveLength(0);
      expect(bumpSessionVersion).toHaveBeenCalled();
      expect(announceSessionChange).toHaveBeenCalledWith(OTHER);
      const audit = auditCall();
      expect(audit.action).toBe('site_access_changed');
      expect(audit.before).toMatchObject({ accessScope: 'fleets', fleetIds: [FLEET_A] });
      expect(audit.after).toMatchObject({ accessScope: 'sites', fleetIds: [] });
    });

    it('refuses fleetIds from a site-restricted operator', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValue(['site-a']);
      setupDbResults(
        [userRow({ accessScope: 'sites' })],
        [{ hasAllSiteAccess: false }],
        [{ siteId: 'site-a' }],
        [],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { fleetIds: [FLEET_A] },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FORBIDDEN');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('refuses its own scope change', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${ME}`,
        headers: auth,
        payload: { accessScope: 'fleets' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SELF_EDIT_FORBIDDEN');
    });

    it('refuses the Fleet Manager role with sites access on create', async () => {
      setupDbResults([], [{ id: FM_ROLE, name: 'fleet_manager' }]);
      const res = await app.inject({
        method: 'POST',
        url: '/users',
        headers: auth,
        payload: { email: 'fm@example.com', roleId: FM_ROLE, accessScope: 'sites' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'accessScope' },
      });
      expect(opsFor('insert', 'users')).toHaveLength(0);
    });

    it('refuses a role change to Fleet Manager with sites access', async () => {
      setupDbResults(
        [userRow({ accessScope: 'sites' })],
        [], // the target's permissions (subset of the actor's)
        [{ id: FM_ROLE, name: 'fleet_manager' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: FM_ROLE, accessScope: 'sites' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'accessScope' },
      });
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('refuses sites access for a user that keeps the Fleet Manager role', async () => {
      setupDbResults(
        [userRow({ accessScope: 'fleets', roleId: FM_ROLE })],
        [], // the target's permissions (subset of the actor's)
        [{ name: 'fleet_manager' }], // the stored role
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { accessScope: 'sites' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        error: 'The Fleet Manager role takes only fleets access',
        details: { field: 'accessScope' },
      });
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('marks the Fleet Manager role unassignable while the Fleets feature is off', async () => {
      const roleRows = [
        { id: ROLE, name: 'operator' },
        { id: FM_ROLE, name: 'fleet_manager' },
      ];
      setupDbResults(roleRows);
      const on = await app.inject({ method: 'GET', url: '/roles', headers: auth });
      expect(on.json()).toEqual([
        { id: ROLE, name: 'operator', assignable: true },
        { id: FM_ROLE, name: 'fleet_manager', assignable: true },
      ]);
      vi.mocked(isFleetEnabled).mockResolvedValue(false);
      setupDbResults(roleRows);
      const off = await app.inject({ method: 'GET', url: '/roles', headers: auth });
      expect(off.json()).toEqual([
        { id: ROLE, name: 'operator', assignable: true },
        { id: FM_ROLE, name: 'fleet_manager', assignable: false },
      ]);
    });

    it('refuses a role change to Fleet Manager while the Fleets feature is off', async () => {
      vi.mocked(isFleetEnabled).mockResolvedValue(false);
      setupDbResults(
        [userRow({ accessScope: 'sites' })],
        [], // the target's permissions (subset of the actor's)
        [{ id: FM_ROLE, name: 'fleet_manager' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: FM_ROLE },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FLEET_DISABLED');
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('lets a Fleet Manager keep its role in an edit while the Fleets feature is off', async () => {
      vi.mocked(isFleetEnabled).mockResolvedValue(false);
      setupDbResults(
        [userRow({ accessScope: 'fleets', roleId: FM_ROLE })],
        [], // the target's permissions (subset of the actor's)
        [{ id: FM_ROLE, name: 'fleet_manager' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: FM_ROLE, firstName: 'Kept' },
      });
      expect(res.json().code).not.toBe('FLEET_DISABLED');
    });

    it('refuses fleets access for a user that keeps a site role', async () => {
      setupDbResults(
        [userRow({ accessScope: 'sites' })],
        [], // the target's permissions (subset of the actor's)
        [{ name: 'operator' }], // the stored role
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { accessScope: 'fleets' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'accessScope' },
      });
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('refuses a role change to a site role with fleets access', async () => {
      setupDbResults(
        [userRow({ accessScope: 'fleets', roleId: FM_ROLE })],
        [], // the target's permissions (subset of the actor's)
        [{ id: ROLE, name: 'operator' }],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: ROLE, accessScope: 'fleets' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'roleId' },
      });
      expect(opsFor('update', 'users')).toHaveLength(0);
    });

    it('moves a Fleet Manager to sites when its role changes to a site role', async () => {
      setupDbResults(
        [userRow({ accessScope: 'fleets', roleId: FM_ROLE })],
        [], // the target's permissions (subset of the actor's)
        [{ id: ROLE, name: 'operator' }],
        [{ permission: 'fleets:read' }], // stored permissions: what the role grants
        [], // sites before
        [{ permission: 'fleets:read' }], // permissions before
        [{ fleetId: FLEET_A }], // fleets before
        [userRow({ accessScope: 'sites', roleId: ROLE })], // update returning
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { roleId: ROLE },
      });
      expect(res.statusCode).toBe(200);
      expect(argOf(opsFor('update', 'users')[0], 'set')).toMatchObject({
        accessScope: 'sites',
        roleId: ROLE,
      });
      expect(opsFor('delete', 'userFleetAssignments')).toHaveLength(1);
    });

    it('rolls back a move to sites when the locked row has the Fleet Manager role', async () => {
      setupDbResults(
        [userRow({ accessScope: 'fleets' })],
        [], // the target's permissions (subset of the actor's)
        [{ name: 'operator' }], // the stored role, read before the lock
        [], // sites before
        [{ fleetId: FLEET_A }], // fleets before
        [], // permissions under the lock
        [userRow({ accessScope: 'sites' })], // update returning
        [], // the session version
        [{ fleetId: FLEET_A }], // the fleets under the lock
        [{ id: FLEET_A }], // these fleets still exist
        [], // fleet assignments cleared
        [{ accessScope: 'sites', roleName: 'fleet_manager' }], // a role change committed first
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/users/${OTHER}`,
        headers: auth,
        payload: { accessScope: 'sites' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'accessScope' },
      });
      const locked = state.ops.find((o) => o.calls.some((c) => c.method === 'for'));
      expect(locked?.table).toBe('users');
      expect(writeAudit).not.toHaveBeenCalled();
      expect(invalidateSiteAccessCache).not.toHaveBeenCalled();
    });

    it('refuses PUT permissions for a Fleet Manager whose locked row has sites access', async () => {
      setupDbResults(
        [{ id: OTHER, accessScope: 'sites' }],
        [], // the target's permissions (subset of the actor's)
        [], // stored permissions
        [], // the lock of the user
        [], // the before snapshot in the transaction
        [], // delete
        [], // insert
        [{ accessScope: 'sites', roleName: 'fleet_manager' }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: ['fleets:read'] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'roleId' },
      });
      expect(bumpSessionVersion).not.toHaveBeenCalled();
    });

    it('refuses a permission outside the fleet user list on PUT permissions', async () => {
      setupDbResults([{ id: OTHER, accessScope: 'fleets' }], []);
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: ['fleets:read', 'stations:write'] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'FLEET_USER_PERMISSION_NOT_ALLOWED',
        details: { permissions: ['stations:write'] },
      });
      expect(opsFor('delete', 'userPermissions')).toHaveLength(0);
    });

    it('lists the fleet names and count of fleet users and null for site users', async () => {
      setupDbResults(
        [userRow({ id: OTHER, accessScope: 'fleets' }), userRow({ id: ME, accessScope: 'sites' })],
        [{ count: 2 }],
        [], // site counts
        [
          { userId: OTHER, name: 'Airport Shuttles' },
          { userId: OTHER, name: 'City Buses' },
          { userId: OTHER, name: 'Depot Vans' },
        ],
      );
      const res = await app.inject({ method: 'GET', url: '/users', headers: auth });
      expect(res.statusCode).toBe(200);
      const items = res.json().data as Array<{
        id: string;
        fleetCount: number | null;
        fleetNames: string[] | null;
      }>;
      const fleetUser = items.find((u) => u.id === OTHER);
      expect(fleetUser?.fleetCount).toBe(3);
      expect(fleetUser?.fleetNames).toEqual(['Airport Shuttles', 'City Buses', 'Depot Vans']);
      expect(items.find((u) => u.id === ME)?.fleetCount).toBeNull();
      expect(items.find((u) => u.id === ME)?.fleetNames).toBeNull();
      expect(argOf(opsFor('select', 'userFleetAssignments')[0], 'where')).toEqual([
        'inArray',
        'userFleetAssignments.userId',
        [OTHER],
      ]);
    });

    it('filters the list by access scope', async () => {
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({
        method: 'GET',
        url: '/users?accessScope=fleets',
        headers: auth,
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.stringify(argOf(opsFor('select', 'users')[0], 'where'))).toContain(
        'users.accessScope',
      );
      const bad = await app.inject({ method: 'GET', url: '/users?accessScope=all', headers: auth });
      expect(bad.statusCode).toBe(400);
    });

    it('returns the fleets of a fleet user on GET /users/:id', async () => {
      setupDbResults(
        [userRow({ accessScope: 'fleets' })],
        [],
        [{ permission: 'fleets:read' }],
        [{ fleetId: FLEET_B }, { fleetId: FLEET_A }],
      );
      const res = await app.inject({ method: 'GET', url: `/users/${OTHER}`, headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ accessScope: 'fleets', fleetIds: [FLEET_A, FLEET_B] });
    });
  });

  describe('permission endpoints', () => {
    it('GET /permissions returns the permission group catalog', async () => {
      const res = await app.inject({ method: 'GET', url: '/permissions', headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([
        {
          resource: 'users',
          kind: 'page',
          labelKey: 'users.permissionGroups.users',
          permissions: ['users:read', 'users:write'],
        },
        {
          resource: 'settings.system',
          kind: 'settings',
          labelKey: 'users.permissionGroups.settings.system',
          permissions: ['settings.system:read', 'settings.system:write'],
        },
      ]);
    });

    it('GET /users/me/permissions returns the caller permissions', async () => {
      setupDbResults([{ permission: 'users:read' }, { permission: 'stations:read' }]);
      const res = await app.inject({ method: 'GET', url: '/users/me/permissions', headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(['users:read', 'stations:read']);
      expect(argOf(opsFor('select', 'userPermissions')[0], 'where')).toEqual([
        'eq',
        'userPermissions.userId',
        ME,
      ]);
    });

    it('GET /users/me/permissions cuts a fleet user to the fleet user permissions', async () => {
      const { setMockUserAccess, resetFleetScopeMock } =
        await import('./helpers/fleet-scope-mock.js');
      setMockUserAccess(ME, { kind: 'fleets', fleetIds: [] });
      try {
        setupDbResults([
          { permission: 'fleets:read' },
          { permission: 'stations:read' },
          { permission: 'settings.apiKeys:write' },
          { permission: 'payments:write' },
        ]);
        const res = await app.inject({
          method: 'GET',
          url: '/users/me/permissions',
          headers: auth,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual(['fleets:read', 'settings.apiKeys:write']);
      } finally {
        resetFleetScopeMock();
      }
    });

    it('GET /users/:id/permissions returns 404 for an unknown user', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('USER_NOT_FOUND');
      expect(opsFor('select', 'userPermissions')).toHaveLength(0);
    });

    it('GET /users/:id/permissions returns the user permissions', async () => {
      setupDbResults([{ id: OTHER }], [{ permission: 'stations:write' }]);
      const res = await app.inject({
        method: 'GET',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
      });
      expect(res.json()).toEqual(['stations:write']);
    });

    it('PUT /users/:id/permissions refuses to edit the caller', async () => {
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${ME}/permissions`,
        headers: auth,
        payload: { permissions: [] },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SELF_EDIT_FORBIDDEN');
      expect(state.ops).toHaveLength(0);
    });

    it('PUT /users/:id/permissions returns 404 for an unknown user', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: ['users:read'] },
      });
      expect(res.statusCode).toBe(404);
      expect(opsFor('delete', 'userPermissions')).toHaveLength(0);
    });

    it('PUT /users/:id/permissions rejects permissions outside the catalog', async () => {
      setupDbResults([{ id: OTHER }]);
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: ['users:read', 'root:everything', 'x:y'] },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'Invalid permissions: root:everything, x:y',
        code: 'INVALID_PERMISSIONS',
        details: { permissions: ['root:everything', 'x:y'] },
      });
      expect(opsFor('delete', 'userPermissions')).toHaveLength(0);
    });

    it('PUT /users/:id/permissions replaces the set, clears the cache and audits', async () => {
      setupDbResults(
        [{ id: OTHER }],
        [{ permission: 'stations:read' }],
        // The stored set, read to tell what the new set grants.
        [{ permission: 'stations:read' }],
        [{ id: OTHER }], // the lock of the user
        [{ permission: 'stations:read' }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: ['users:read', 'stations:write'] },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(['users:read', 'stations:write']);
      expect(argOf(opsFor('delete', 'userPermissions')[0], 'where')).toEqual([
        'eq',
        'userPermissions.userId',
        OTHER,
      ]);
      expect(argOf(opsFor('insert', 'userPermissions')[0], 'values')).toEqual([
        { userId: OTHER, permission: 'users:read' },
        { userId: OTHER, permission: 'stations:write' },
      ]);
      expect(invalidatePermissionCache).toHaveBeenCalledWith(OTHER);
      expect(auditCall()).toMatchObject({
        entityId: OTHER,
        action: 'permissions_changed',
        before: { permissions: ['stations:read'] },
        after: { permissions: ['users:read', 'stations:write'] },
      });
      // The replacement and the session version share one transaction.
      const { db } = await import('@evtivity/database');
      expect(db.transaction).toHaveBeenCalled();
      expect(bumpSessionVersion).toHaveBeenCalledWith(OTHER, expect.anything());
      expect(announceSessionChange).toHaveBeenCalledWith(OTHER);
    });

    it('PUT /users/:id/permissions applies the difference from `base` to what is stored under the lock', async () => {
      setupDbResults(
        [{ id: OTHER }],
        [{ permission: 'stations:read' }],
        [{ permission: 'stations:read' }, { permission: 'users:read' }],
        [{ id: OTHER }],
        // Meanwhile somebody took users:read away and gave sessions:read.
        [{ permission: 'stations:read' }, { permission: 'sessions:read' }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: {
          permissions: ['users:read', 'stations:write'],
          base: { permissions: ['stations:read'] },
        },
      });
      expect(res.statusCode).toBe(200);
      // The removal and the addition of this save, the addition of the other
      // one, and users:read, which was checked as held already, stays away.
      expect(res.json()).toEqual(['sessions:read', 'stations:write']);
      expect(auditCall()).toMatchObject({
        before: { permissions: ['stations:read', 'sessions:read'] },
        after: { permissions: ['sessions:read', 'stations:write'] },
      });
    });

    it('PUT /users/:id/permissions gives back nothing that was taken after the check, without `base` too', async () => {
      for (const base of [undefined, { permissions: ['stations:read'] }]) {
        state.ops = [];
        setupDbResults(
          [{ id: OTHER }],
          [{ permission: 'stations:read' }],
          // Held at the check, so it takes no proof.
          [{ permission: 'stations:read' }, { permission: 'users:read' }],
          [{ id: OTHER }],
          // Taken before the lock.
          [{ permission: 'stations:read' }],
        );
        const res = await app.inject({
          method: 'PUT',
          url: `/users/${OTHER}/permissions`,
          headers: auth,
          payload: {
            permissions: ['stations:read', 'users:read'],
            ...(base != null ? { base } : {}),
          },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual(['stations:read']);
      }
    });

    it('PUT /users/:id/permissions asks for the proof of a grant with `base`, and writes nothing', async () => {
      const { requireSessionProof } = await import('../lib/session-proof.js');
      vi.mocked(requireSessionProof).mockImplementationOnce(async (_request, reply) => {
        await reply.status(400).send({ error: 'proof', code: 'VALIDATION_ERROR', proofKinds: [] });
        return false;
      });
      setupDbResults(
        [{ id: OTHER }],
        [{ permission: 'stations:read' }],
        [{ permission: 'stations:read' }],
      );
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: {
          permissions: ['stations:read', 'users:read'],
          // A base that names the new permission as held changes nothing of the rule.
          base: { permissions: ['stations:write'] },
        },
      });
      expect(res.statusCode).toBe(400);
      expect(opsFor('delete', 'userPermissions')).toHaveLength(0);
    });

    it('PUT /users/:id/permissions refuses an all-site actor granting more than it holds', async () => {
      actorPermissions.value = ['users:read', 'users:write', 'stations:read'];
      try {
        setupDbResults([{ id: OTHER }], []);
        const res = await app.inject({
          method: 'PUT',
          url: `/users/${OTHER}/permissions`,
          headers: auth,
          payload: { permissions: ['stations:write'] },
        });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('PERMISSIONS_EXCEED_OWN');
        expect(opsFor('delete', 'userPermissions')).toHaveLength(0);
      } finally {
        actorPermissions.value = ALL_MOCK_PERMISSIONS;
      }
    });

    it('PUT /users/:id/permissions with an empty list deletes without inserting', async () => {
      setupDbResults([{ id: OTHER }], []);
      const res = await app.inject({
        method: 'PUT',
        url: `/users/${OTHER}/permissions`,
        headers: auth,
        payload: { permissions: [] },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
      expect(opsFor('delete', 'userPermissions')).toHaveLength(1);
      expect(opsFor('insert', 'userPermissions')).toHaveLength(0);
    });
  });
});

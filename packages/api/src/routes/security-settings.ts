// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { asc, like, inArray, sql } from 'drizzle-orm';
import {
  db,
  roles,
  settings,
  clearSecuritySettingsCache,
  isRecaptchaComplete,
  writeAudit,
  settingAuditLog,
} from '@evtivity/database';
import {
  createLogger,
  decryptSettingOrNull,
  encryptString,
  MFA_REQUIRED_MODES,
  normalizeMfaConfig,
  normalizeMfaRequiredRoles,
  normalizePasswordPolicy,
  normalizeSessionLifetimes,
  PASSWORD_MIN_LENGTH_CEILING,
  PASSWORD_MIN_LENGTH_FLOOR,
  SESSION_LIFETIME_LIMITS,
} from '@evtivity/lib';
import { readSettingsWithSecretFlags } from '../lib/settings-crypto.js';
import { saveCheckedSettings, type SettingWrite } from '../lib/checked-settings.js';
import { mfaSwitchImpact } from '../lib/mfa-switch-impact.js';
import { refuseUnmeantFields, zodSchema } from '../lib/zod-schema.js';
import { successResponse, itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize } from '../middleware/rbac.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { config as apiConfig } from '../lib/config.js';
import { checkRecaptchaSettings, type RecaptchaCheckReason } from '../lib/recaptcha-check.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { requireAllSiteAccess } from '../lib/site-access.js';

// reCAPTCHA and MFA protect every operator and driver sign-in: company-wide,
// so a site-restricted user gets this 404 before any read or write
// (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_SETTING_NOT_FOUND = {
  error: 'Setting not found',
  code: 'SETTING_NOT_FOUND',
} as const;

const logger = createLogger('security-settings');

async function invalidateSecuritySettings(): Promise<void> {
  clearSecuritySettingsCache();
  try {
    await getPubSub().publish('cache_invalidate', JSON.stringify({ kind: 'security_settings' }));
  } catch (err) {
    logger.warn({ err }, 'Security settings invalidation publish failed, peers refresh within 60s');
  }
}

// Read prior values for the keys we're about to write so the audit row can
// carry a faithful before/after. Returns a Map keyed by setting key.
async function loadCurrentValues(
  keys: string[],
  executor: Pick<typeof db, 'select'> = db,
): Promise<Map<string, unknown>> {
  if (keys.length === 0) return new Map();
  const rows = await executor.select().from(settings).where(inArray(settings.key, keys));
  const map = new Map<string, unknown>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }
  return map;
}

// Write one audit row per setting key that actually changed. Skipping
// unchanged keys keeps the audit log free of no-op rows from operators who
// just re-saved an unchanged form. Audit JSONB carries the real values so
// operators can see what changed.
async function auditSettingChanges(
  request: FastifyRequest,
  before: Map<string, unknown>,
  after: Array<{ key: string; value: unknown }>,
): Promise<void> {
  const actor = getAuditActor(request);
  await Promise.allSettled(
    after
      .filter(({ key, value }) => !isDeepStrictEqual(before.get(key), value))
      .map(({ key, value }) =>
        writeAudit(
          { table: settingAuditLog, idColumn: 'setting_key' },
          {
            entityId: key,
            entityIdSnapshot: key,
            action: 'updated',
            ...actor,
            before: { key, value: before.get(key) },
            after: { key, value },
          },
          db,
          request.log,
        ),
      ),
  );
}

const SECURITY_KEYS = [
  'security.recaptcha.enabled',
  'security.recaptcha.siteKey',
  'security.recaptcha.secretKeyEnc',
  'security.recaptcha.threshold',
  'security.mfa.emailEnabled',
  'security.mfa.totpEnabled',
  'security.mfa.smsEnabled',
  'security.mfa.required',
  'security.mfa.requiredRoles',
  'security.mfa.webauthnEnabled',
  'security.mfa.passkeyLoginEnabled',
  'security.mfa.requireDrivers',
  'security.password.minLength',
  'security.password.requireUppercase',
  'security.password.requireLowercase',
  'security.password.requireNumber',
  'security.password.requireSymbol',
  'security.session.operatorAccessMinutes',
  'security.session.operatorRefreshDays',
  'security.session.driverAccessMinutes',
  'security.session.driverRefreshDays',
];

const passwordPolicyBody = z.object({
  minLength: z
    .number()
    .int()
    .min(PASSWORD_MIN_LENGTH_FLOOR)
    .max(PASSWORD_MIN_LENGTH_CEILING)
    .describe(
      `Minimum password length (${String(PASSWORD_MIN_LENGTH_FLOOR)} to ${String(PASSWORD_MIN_LENGTH_CEILING)})`,
    ),
  requireUppercase: z.boolean().describe('Require at least one uppercase letter'),
  requireLowercase: z.boolean().describe('Require at least one lowercase letter'),
  requireNumber: z.boolean().describe('Require at least one digit'),
  requireSymbol: z
    .boolean()
    .describe('Require at least one ASCII character that is not a letter, digit or space'),
});

function lifetimeField(field: keyof typeof SESSION_LIFETIME_LIMITS, text: string) {
  const { min, max } = SESSION_LIFETIME_LIMITS[field];
  return z
    .number()
    .int()
    .min(min)
    .max(max)
    .describe(`${text} (${String(min)} to ${String(max)})`);
}

const sessionLifetimesBody = z.object({
  operatorAccessMinutes: lifetimeField(
    'operatorAccessMinutes',
    'Operator access token lifetime in minutes',
  ),
  operatorRefreshDays: lifetimeField(
    'operatorRefreshDays',
    'Operator refresh token lifetime in days',
  ),
  driverAccessMinutes: lifetimeField(
    'driverAccessMinutes',
    'Driver access token lifetime in minutes',
  ),
  driverRefreshDays: lifetimeField('driverRefreshDays', 'Driver refresh token lifetime in days'),
});

const mfaSwitches = {
  emailEnabled: z.boolean().describe('Allow MFA via email code'),
  totpEnabled: z.boolean().describe('Allow MFA via authenticator app (TOTP)'),
  smsEnabled: z.boolean().describe('Allow MFA via SMS code'),
};

const MAX_REQUIRED_ROLES = 50;

const webauthnSwitches = {
  webauthnEnabled: z
    .boolean()
    .describe(
      'Allow passkeys and security keys (WebAuthn) as a second factor. Off stops new registrations and, at sign-in, refuses them while the account has another factor',
    ),
  passkeyLoginEnabled: z
    .boolean()
    .describe(
      'Allow passwordless sign-in with a passkey (user verification required) in the CSMS and the portal; it counts as both factors. Needs webauthnEnabled',
    ),
};

const mfaBody = z.object({
  emailEnabled: mfaSwitches.emailEnabled
    .optional()
    .describe('Allow MFA via email code. Omitted keeps the stored value'),
  totpEnabled: mfaSwitches.totpEnabled
    .optional()
    .describe('Allow MFA via authenticator app (TOTP). Omitted keeps the stored value'),
  smsEnabled: mfaSwitches.smsEnabled
    .optional()
    .describe('Allow MFA via SMS code. Omitted keeps the stored value'),
  webauthnEnabled: webauthnSwitches.webauthnEnabled
    .optional()
    .describe(
      'Allow passkeys and security keys as a second factor. Omitted keeps the stored value',
    ),
  passkeyLoginEnabled: webauthnSwitches.passkeyLoginEnabled
    .optional()
    .describe(
      'Allow passwordless sign-in with a passkey in the CSMS and the portal. Needs webauthnEnabled. Omitted keeps the stored value',
    ),
  requireDrivers: z
    .boolean()
    .optional()
    .describe(
      'Every driver must have MFA at portal sign-in: a driver without one sets it up before a session is issued. Needs email or TOTP switched on. Omitted keeps the stored value',
    ),
  acceptAffected: z
    .boolean()
    .optional()
    .describe(
      'Save although accounts have only the methods this switches off. Without it such a save answers 409 MFA_METHOD_IN_USE with the number of accounts',
    ),
  required: z
    .enum(MFA_REQUIRED_MODES)
    .optional()
    .describe(
      'Who must have MFA at operator sign-in: off, all (every operator) or roles (the roles in requiredRoles). Applies at the next sign-in; open sessions keep working. Needs email or TOTP switched on unless off. Omitted keeps the stored value',
    ),
  requiredRoles: z
    .array(z.string().min(1).max(100))
    .max(MAX_REQUIRED_ROLES)
    .optional()
    .describe(
      'Role names (roleNames of GET /v1/security/settings) that must have MFA when required is roles. An unknown name answers 400 VALIDATION_ERROR. Omitted keeps the stored value, which is not checked again',
    ),
});

const mfaResponse = z.object({
  ...mfaSwitches,
  ...webauthnSwitches,
  required: z.enum(MFA_REQUIRED_MODES).describe('Who must have MFA at operator sign-in'),
  requiredRoles: z
    .array(z.string())
    .describe('Role names that must have MFA when required is roles'),
  requireDrivers: z.boolean().describe('Every driver must have MFA at portal sign-in'),
});

const securitySettingsResponse = z
  .object({
    mfa: mfaResponse.describe(
      'MFA settings in effect, with defaults for unset keys (email and TOTP on, SMS off, MFA not required)',
    ),
    passwordPolicy: passwordPolicyBody.describe(
      'Password policy in effect, with defaults for unset keys',
    ),
    sessionLifetimes: sessionLifetimesBody.describe(
      'Access and refresh token lifetimes in effect, with defaults for unset keys',
    ),
    recaptchaStatus: z
      .enum(['on', 'off', 'incomplete', 'disabled_by_environment'])
      .describe(
        'What reCAPTCHA does now: on, off, incomplete (switched on without both keys, so not in effect) or disabled_by_environment (RECAPTCHA_DISABLED of the API)',
      ),
    roleNames: z.array(z.string()).describe('Every role name, the choices of mfa.requiredRoles'),
    emailConfigured: z
      .boolean()
      .describe('Whether an SMTP host is stored, which sign-in codes by email need'),
    smsConfigured: z
      .boolean()
      .describe('Whether a Twilio account SID is stored, which sign-in codes by SMS need'),
    'security.recaptcha.secretKeyEnc': z
      .string()
      .nullable()
      .optional()
      .describe(
        'Always null: the stored reCAPTCHA secret is never returned. secretKeyConfigured says whether one is stored',
      ),
    'security.recaptcha.secretKeyConfigured': z
      .boolean()
      .optional()
      .describe('Whether a reCAPTCHA secret is stored (every caller)'),
  })
  .loose()
  .describe(
    'Stored security.* setting keys, plus the parsed MFA, password and session groups and whether email and SMS are set up',
  );

const PASSWORD_KEYS: Record<keyof z.infer<typeof passwordPolicyBody>, string> = {
  minLength: 'security.password.minLength',
  requireUppercase: 'security.password.requireUppercase',
  requireLowercase: 'security.password.requireLowercase',
  requireNumber: 'security.password.requireNumber',
  requireSymbol: 'security.password.requireSymbol',
};

const SESSION_KEYS: Record<keyof z.infer<typeof sessionLifetimesBody>, string> = {
  operatorAccessMinutes: 'security.session.operatorAccessMinutes',
  operatorRefreshDays: 'security.session.operatorRefreshDays',
  driverAccessMinutes: 'security.session.driverAccessMinutes',
  driverRefreshDays: 'security.session.driverRefreshDays',
};

/** Every field may be left out: it keeps its stored value. */
const passwordPolicyChange = passwordPolicyBody.partial();
const sessionLifetimesChange = sessionLifetimesBody.partial();

/** The settings of the fields a save names. */
function writesOf(keys: Record<string, string>, body: Record<string, unknown>): SettingWrite[] {
  return Object.entries(keys).flatMap(([field, key]) =>
    body[field] === undefined ? [] : [{ key, value: body[field] }],
  );
}

const SMTP_HOST_KEY = 'smtp.host';
const TWILIO_ACCOUNT_KEY = 'twilio.accountSid';
const CHANNEL_KEYS = [SMTP_HOST_KEY, TWILIO_ACCOUNT_KEY];

function isStored(rows: Array<{ key: string; value: unknown }>, key: string): boolean {
  const value = rows.find((row) => row.key === key)?.value;
  return typeof value === 'string' && value !== '';
}

function withPrefix(rows: Array<{ key: string; value: unknown }>, prefix: string) {
  const result: Record<string, unknown> = {};
  for (const row of rows) {
    if (row.key.startsWith(prefix)) result[row.key.slice(prefix.length)] = row.value;
  }
  return result;
}

function upsertSetting(executor: Pick<typeof db, 'insert'>, key: string, value: unknown) {
  return executor
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date() },
    });
}

const RECAPTCHA_KEYS = {
  enabled: 'security.recaptcha.enabled',
  siteKey: 'security.recaptcha.siteKey',
  threshold: 'security.recaptcha.threshold',
};
const RECAPTCHA_VALUE_KEYS = Object.values(RECAPTCHA_KEYS);

const recaptchaBody = z.object({
  enabled: z
    .boolean()
    .optional()
    .describe(
      'Enable or disable reCAPTCHA v3. Enabling needs both keys and a checkToken that Google accepts for them; disabling needs neither. Omitted keeps the stored value',
    ),
  siteKey: z
    .string()
    .max(255)
    .optional()
    .describe('Google reCAPTCHA v3 site key. Omitted keeps the stored one'),
  secretKey: z
    .string()
    .max(255)
    .optional()
    .describe('Google reCAPTCHA v3 secret key (stored encrypted). Omitted keeps the stored one'),
  checkToken: z
    .string()
    .max(10_000)
    .optional()
    .describe(
      'A token of the action settings_check, made with siteKey in a browser on a page of the CSMS. Required while the result is enabled: the API verifies it with the secret key and the threshold before anything is stored',
    ),
  threshold: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      'Score threshold (0.0 to 1.0). Requests below this score are rejected. Omitted keeps the stored value',
    ),
});

function getEncryptionKey(): string {
  const key = apiConfig.SETTINGS_ENCRYPTION_KEY;
  if (key === '') {
    throw new Error('SETTINGS_ENCRYPTION_KEY environment variable is required');
  }
  return key;
}

const RECAPTCHA_CHECK_ERRORS: Record<RecaptchaCheckReason, string> = {
  unreachable: 'Google could not be reached to check the reCAPTCHA keys',
  secret_key: 'Google does not accept the reCAPTCHA secret key',
  web_address: 'The reCAPTCHA check ran on a web address that is not the one of the CSMS',
  score: 'The reCAPTCHA check scored below the threshold',
  keys: 'Google refused the reCAPTCHA check: the site key and the secret key do not belong together',
};

interface RecaptchaValues {
  enabled: boolean;
  siteKey: string;
  threshold: number;
}

/** The reCAPTCHA settings a save leaves: the stored values and the sent ones. */
function recaptchaAfter(
  stored: Map<string, unknown>,
  sent: { [K in keyof RecaptchaValues]?: RecaptchaValues[K] | undefined },
): RecaptchaValues {
  const siteKey = stored.get('security.recaptcha.siteKey');
  const threshold = stored.get('security.recaptcha.threshold');
  return {
    enabled: sent.enabled ?? stored.get('security.recaptcha.enabled') === true,
    siteKey: sent.siteKey ?? (typeof siteKey === 'string' ? siteKey : ''),
    threshold: sent.threshold ?? (typeof threshold === 'number' ? threshold : 0.5),
  };
}

/**
 * Refuses to switch reCAPTCHA on without both keys and one passed check. The Secret Key that
 * passed, or null when refused.
 */
async function requireRecaptchaCheck(
  reply: FastifyReply,
  body: RecaptchaValues & { secretKey: string; checkToken?: string | undefined },
): Promise<string | null> {
  if (body.siteKey === '') {
    await reply.status(400).send({
      error: 'A reCAPTCHA site key is required to enable reCAPTCHA',
      code: 'RECAPTCHA_SITE_KEY_REQUIRED',
    });
    return null;
  }
  const storedKey = 'security.recaptcha.secretKeyEnc';
  const secretKey =
    body.secretKey !== ''
      ? body.secretKey
      : decryptSettingOrNull(
          (await loadCurrentValues([storedKey])).get(storedKey),
          getEncryptionKey(),
        );
  if (secretKey == null) {
    await reply.status(400).send({
      error: 'A reCAPTCHA secret key is required to enable reCAPTCHA',
      code: 'RECAPTCHA_SECRET_REQUIRED',
    });
    return null;
  }
  if (body.checkToken == null || body.checkToken === '') {
    await reply.status(400).send({
      error:
        'reCAPTCHA is switched on in Settings > Security > reCAPTCHA only: the keys are checked in the browser first',
      code: 'RECAPTCHA_CHECK_REQUIRED',
    });
    return null;
  }
  const problem = await checkRecaptchaSettings(
    body.checkToken,
    secretKey,
    body.threshold,
    reply.log,
  );
  if (problem != null) {
    await reply.status(400).send({
      error: RECAPTCHA_CHECK_ERRORS[problem.reason],
      code: 'RECAPTCHA_CHECK_FAILED',
      details: problem,
    });
    return null;
  }
  return secretKey;
}

/**
 * One save of the reCAPTCHA settings at a time, also against the deployment values
 * (`scripts/lib/apply-config-settings.mjs` takes the same lock). Google answers between the
 * check and the write, so the Secret Key that was checked must still be the stored one: a pair
 * nobody checked refuses every sign-in. The same holds for what another save changed
 * meanwhile: reCAPTCHA stays on only with the values that were checked. Null when one
 * is another, and nothing is stored.
 */
async function writeRecaptchaSettings(
  written: Array<{ key: string; value: unknown }>,
  sent: Parameters<typeof recaptchaAfter>[1],
  checked: { values: RecaptchaValues; storedSecret: string | null } | null,
): Promise<Map<string, unknown> | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('security.recaptcha'))`);
    const secretRow = 'security.recaptcha.secretKeyEnc';
    const before = await loadCurrentValues([secretRow, ...RECAPTCHA_VALUE_KEYS], tx);
    const after = recaptchaAfter(before, sent);
    if (after.enabled && !isDeepStrictEqual(after, checked?.values)) return null;
    if (
      after.enabled &&
      checked?.storedSecret != null &&
      decryptSettingOrNull(before.get(secretRow), getEncryptionKey()) !== checked.storedSecret
    ) {
      return null;
    }
    for (const w of written) await upsertSetting(tx, w.key, w.value);
    return before;
  });
}

/**
 * What reCAPTCHA does now: `incomplete` is switched on without both keys (stored by an
 * older version), `disabled_by_environment` is RECAPTCHA_DISABLED of the API.
 */
function recaptchaStatus(
  rows: Array<{ key: string; value: unknown }>,
): 'on' | 'off' | 'incomplete' | 'disabled_by_environment' {
  const values = withPrefix(rows, 'security.recaptcha.');
  if (values['enabled'] !== true) return 'off';
  if (apiConfig.RECAPTCHA_DISABLED) return 'disabled_by_environment';
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return isRecaptchaComplete({
    enabled: true,
    siteKey: text(values['siteKey']),
    secretKeyEnc: text(values['secretKeyEnc']),
    threshold: 0,
  })
    ? 'on'
    : 'incomplete';
}

const MFA_KEYS = {
  emailEnabled: 'security.mfa.emailEnabled',
  totpEnabled: 'security.mfa.totpEnabled',
  smsEnabled: 'security.mfa.smsEnabled',
  required: 'security.mfa.required',
  requiredRoles: 'security.mfa.requiredRoles',
  webauthnEnabled: 'security.mfa.webauthnEnabled',
  passkeyLoginEnabled: 'security.mfa.passkeyLoginEnabled',
  requireDrivers: 'security.mfa.requireDrivers',
};

/**
 * Why the required MFA settings cannot be saved, or null: roles needs at
 * least one role, every role the save sends must exist, and an operator must
 * be able to set up a method without a phone (email or TOTP on) while MFA is
 * required. Stored names the save keeps are not checked again, so a role
 * deleted since never blocks another change.
 */
async function mfaRequirementProblem(
  switches: { emailEnabled: boolean; totpEnabled: boolean },
  required: (typeof MFA_REQUIRED_MODES)[number],
  requiredRoles: string[],
  sentRoles: string[],
  requireDrivers: boolean,
): Promise<string | null> {
  if (required === 'roles' && requiredRoles.length === 0) {
    return 'Choose at least one role that must use MFA';
  }
  if (sentRoles.length > 0) {
    const known = await db
      .select({ name: roles.name })
      .from(roles)
      .where(inArray(roles.name, sentRoles));
    const knownNames = new Set(known.map((r) => r.name));
    const unknown = sentRoles.filter((name) => !knownNames.has(name));
    if (unknown.length > 0) return `Unknown role: ${unknown.join(', ')}`;
  }
  if ((required !== 'off' || requireDrivers) && !switches.emailEnabled && !switches.totpEnabled) {
    return 'Required MFA needs email or authenticator app codes switched on';
  }
  return null;
}

export function securitySettingsRoutes(app: FastifyInstance): void {
  app.get(
    '/security/settings',
    {
      onRequest: [authorize('settings.security:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get all security settings',
        operationId: 'getSecuritySettings',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(securitySettingsResponse),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const [rows, channelRows, roleRows] = await Promise.all([
        db.select().from(settings).where(like(settings.key, 'security.%')),
        db.select().from(settings).where(inArray(settings.key, CHANNEL_KEYS)),
        db.select({ name: roles.name }).from(roles).orderBy(asc(roles.name)),
      ]);
      // The reCAPTCHA secret is never returned (case 759): null, and
      // security.recaptcha.secretKeyConfigured says whether it is stored.
      const result = readSettingsWithSecretFlags(
        rows.filter((row) => SECURITY_KEYS.includes(row.key)),
      );
      return {
        ...result,
        mfa: normalizeMfaConfig(withPrefix(rows, 'security.mfa.')),
        passwordPolicy: normalizePasswordPolicy(withPrefix(rows, 'security.password.')),
        sessionLifetimes: normalizeSessionLifetimes(withPrefix(rows, 'security.session.')),
        recaptchaStatus: recaptchaStatus(rows),
        roleNames: roleRows.map((r) => r.name),
        // Only whether they are set up: the values need settings.system:read.
        emailConfigured: isStored(channelRows, SMTP_HOST_KEY),
        smsConfigured: isStored(channelRows, TWILIO_ACCOUNT_KEY),
      };
    },
  );

  app.put(
    '/security/password-policy',
    {
      onRequest: [authorize('settings.security:write')],
      preValidation: [refuseUnmeantFields(passwordPolicyChange)],
      schema: {
        tags: ['Settings'],
        summary: 'Update the password policy',
        description:
          'A field left out keeps its stored value. Applies at the next password set. Sign-in never checks the policy, so a stricter policy locks nobody out.',
        operationId: 'updatePasswordPolicySettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(passwordPolicyChange),
        response: {
          200: successResponse,
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof passwordPolicyChange>;
      const written = writesOf(PASSWORD_KEYS, body);

      // The values before are those the write replaced: the audit names no
      // change of somebody else.
      const saved = await saveCheckedSettings('security.password.', () =>
        Promise.resolve({ written }),
      );
      if (saved == null) return;
      const { before } = saved;
      await invalidateSecuritySettings();
      await auditSettingChanges(request, before, written);
      return { success: true };
    },
  );

  app.put(
    '/security/sessions',
    {
      onRequest: [authorize('settings.security:write')],
      preValidation: [refuseUnmeantFields(sessionLifetimesChange)],
      schema: {
        tags: ['Settings'],
        summary: 'Update the operator and driver session lifetimes',
        description:
          'A field left out keeps its stored value. Applies to tokens issued after the change, renewals included, so active sessions take on the new lifetimes at their next background renewal.',
        operationId: 'updateSessionLifetimeSettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(sessionLifetimesChange),
        response: {
          200: successResponse,
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof sessionLifetimesChange>;
      const written = writesOf(SESSION_KEYS, body);

      // The values before are those the write replaced: the audit names no
      // change of somebody else.
      const saved = await saveCheckedSettings('security.session.', () =>
        Promise.resolve({ written }),
      );
      if (saved == null) return;
      const { before } = saved;
      await invalidateSecuritySettings();
      await auditSettingChanges(request, before, written);
      return { success: true };
    },
  );

  app.put(
    '/security/recaptcha',
    {
      onRequest: [authorize('settings.security:write')],
      preValidation: [refuseUnmeantFields(recaptchaBody)],
      schema: {
        tags: ['Settings'],
        summary: 'Update reCAPTCHA v3 settings',
        description:
          'A field left out keeps its stored value. While reCAPTCHA is on after the save, the check runs with the resulting values.',
        operationId: 'updateRecaptchaSettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(recaptchaBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Enabling reCAPTCHA without a site key, a secret key or a passed check. RECAPTCHA_CHECK_FAILED names the reason in details: unreachable, secret_key, web_address (with hostname), score (with score) or keys',
            [
              ERROR_CODES.RECAPTCHA_SITE_KEY_REQUIRED,
              ERROR_CODES.RECAPTCHA_SECRET_REQUIRED,
              ERROR_CODES.RECAPTCHA_CHECK_REQUIRED,
              ERROR_CODES.RECAPTCHA_CHECK_FAILED,
            ],
          ),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          409: errorWith('The settings changed while the check ran, nothing is saved', [
            ERROR_CODES.RECAPTCHA_CHECK_OUTDATED,
          ]),
          500: errorWith('Encryption key missing', [ERROR_CODES.ENCRYPTION_KEY_MISSING]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof recaptchaBody>;
      const secretKey = body.secretKey?.trim() ?? '';
      const secretSent = secretKey !== '';
      const sent = {
        enabled: body.enabled,
        siteKey: body.siteKey?.trim(),
        threshold: body.threshold,
      };
      const values = recaptchaAfter(await loadCurrentValues([...RECAPTCHA_VALUE_KEYS]), sent);

      // Wrong keys refuse every sign-in, the administrators' included. So on is stored
      // only with both keys and one real check that passed with exactly these values.
      const checkedSecret = values.enabled
        ? await requireRecaptchaCheck(reply, {
            ...values,
            secretKey,
            checkToken: body.checkToken,
          })
        : null;
      if (values.enabled && checkedSecret == null) return;

      const written: Array<{ key: string; value: unknown }> = writesOf(RECAPTCHA_KEYS, sent);

      if (secretSent) {
        try {
          const encrypted = encryptString(secretKey, getEncryptionKey());
          written.push({ key: 'security.recaptcha.secretKeyEnc', value: encrypted });
        } catch (err) {
          request.log.error(
            { err, key: 'security.recaptcha.secretKeyEnc' },
            'Encrypting the reCAPTCHA secret failed, nothing saved',
          );
          await reply.status(500).send({
            error: 'SETTINGS_ENCRYPTION_KEY not configured on server',
            code: 'ENCRYPTION_KEY_MISSING',
          });
          return;
        }
      }

      const before = await writeRecaptchaSettings(
        written,
        sent,
        values.enabled ? { values, storedSecret: secretSent ? null : checkedSecret } : null,
      );
      if (before == null) {
        await reply.status(409).send({
          error: 'The reCAPTCHA settings changed while the check ran, nothing is saved',
          code: 'RECAPTCHA_CHECK_OUTDATED',
        });
        return;
      }
      await invalidateSecuritySettings();
      await auditSettingChanges(request, before, written);
      return { success: true };
    },
  );

  app.put(
    '/security/mfa',
    {
      onRequest: [authorize('settings.security:write')],
      preValidation: [refuseUnmeantFields(mfaBody)],
      schema: {
        tags: ['Settings'],
        summary: 'Update MFA method availability, passkeys and required MFA',
        description:
          'A field left out keeps its stored value, and the rules check the result. Required MFA applies at the next sign-in: an operator it covers (required, requiredRoles) or a driver (requireDrivers) without MFA must set it up before a session is issued. Signed-in accounts are reached at their next session renewal. API keys keep working.',
        operationId: 'updateMfaSettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(mfaBody),
        response: {
          200: successResponse,
          400: errorWith('Invalid required MFA settings', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          409: errorWith(
            'Accounts have only the methods this switches off (send acceptAffected to save anyway), or the caller does (never saved: set up another method first)',
            [ERROR_CODES.MFA_METHOD_IN_USE, ERROR_CODES.MFA_OWN_METHOD_REQUIRED],
            {
              operators: z
                .number()
                .int()
                .optional()
                .describe('MFA_METHOD_IN_USE: active operators with only these methods'),
              drivers: z
                .number()
                .int()
                .optional()
                .describe('MFA_METHOD_IN_USE: active drivers with only these methods'),
            },
          ),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const { acceptAffected, ...sent } = request.body as z.infer<typeof mfaBody>;
      const { userId } = request.user as { userId: string };

      // The rules check the resulting whole: the stored values and the sent ones.
      const saved = await saveCheckedSettings('security.mfa.', async (rows) => {
        const stored = normalizeMfaConfig(
          withPrefix(
            [...rows].map(([key, value]) => ({ key, value })),
            'security.mfa.',
          ),
        );
        const change = {
          ...sent,
          ...(sent.requiredRoles !== undefined
            ? { requiredRoles: normalizeMfaRequiredRoles(sent.requiredRoles) }
            : {}),
        };
        const next = {
          emailEnabled: change.emailEnabled ?? stored.emailEnabled,
          totpEnabled: change.totpEnabled ?? stored.totpEnabled,
          smsEnabled: change.smsEnabled ?? stored.smsEnabled,
          required: change.required ?? stored.required,
          requiredRoles: change.requiredRoles ?? stored.requiredRoles,
          webauthnEnabled: change.webauthnEnabled ?? stored.webauthnEnabled,
          passkeyLoginEnabled: change.passkeyLoginEnabled ?? stored.passkeyLoginEnabled,
          requireDrivers: change.requireDrivers ?? stored.requireDrivers,
        };
        if (next.passkeyLoginEnabled && !next.webauthnEnabled) {
          await reply.status(400).send({
            error: 'Passkey sign-in needs passkeys and security keys switched on',
            code: 'VALIDATION_ERROR',
          });
          return null;
        }
        const invalid = await mfaRequirementProblem(
          next,
          next.required,
          next.requiredRoles,
          change.requiredRoles ?? [],
          next.requireDrivers,
        );
        if (invalid != null) {
          await reply.status(400).send({ error: invalid, code: 'VALIDATION_ERROR' });
          return null;
        }
        const { includesCaller, ...affected } = await mfaSwitchImpact(
          stored,
          {
            ...stored,
            emailEnabled: next.emailEnabled,
            totpEnabled: next.totpEnabled,
            smsEnabled: next.smsEnabled,
            webauthnEnabled: next.webauthnEnabled,
          },
          userId,
        );
        // Whoever switches a method off keeps a way in that works afterwards, so one
        // administrator can always sign in and reset the MFA of the others.
        if (includesCaller) {
          await reply.status(409).send({
            error:
              'You would lose your own two-factor method. Set up another one that stays switched on, or a passkey, in your profile first',
            code: 'MFA_OWN_METHOD_REQUIRED',
          });
          return null;
        }
        if (acceptAffected !== true && affected.operators + affected.drivers > 0) {
          await reply.status(409).send({
            error:
              'Accounts have only the methods this switches off. At their next sign-in they use a recovery code, or the old method once more when they have none, and then set up another one',
            code: 'MFA_METHOD_IN_USE',
            ...affected,
          });
          return null;
        }
        return { written: writesOf(MFA_KEYS, change) };
      });
      if (saved == null) return;
      const { before, written } = saved;
      await invalidateSecuritySettings();
      await auditSettingChanges(request, before, written);
      return { success: true };
    },
  );
}

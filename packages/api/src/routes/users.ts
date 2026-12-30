// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { UI_LANGUAGES } from '@evtivity/lib/languages';
import { EMAIL_ADDRESS_MAX } from '@evtivity/lib/email-address';
import { takeCurrentTimezone } from '../lib/saved-timezone.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { JwtPayload } from '../plugins/auth.js';
import crypto from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { eq, and, or, isNull, ilike, sql, inArray, ne } from 'drizzle-orm';
import argon2 from 'argon2';
import { afterReply } from '../lib/after-reply.js';
import { bearerToken, completePendingSsoLink, voidPendingSsoLink } from '../lib/sso-link.js';
import {
  clearDeviceFailures,
  knownSignInDevice,
  recordDeviceFailure,
  rememberSignInDevice,
  takeDeviceAttempt,
} from '../lib/device-cookie.js';
import {
  db,
  client,
  getMfaConfig,
  isFleetEnabled,
  readMfaConfig,
  writeAudit,
  userAuditLog,
} from '@evtivity/database';
import {
  users,
  roles,
  sites,
  fleets,
  userTokens,
  userSiteAssignments,
  userFleetAssignments,
  userNotificationPreferences,
  chatbotAiConfigs,
  userPermissions,
} from '@evtivity/database';
import { accountAuditActor, getAuditActor } from '../lib/audit-actor.js';
import { factorFlags, sendSecurityNotice } from '../lib/security-notice.js';
import {
  consumeRecoveryCode,
  countRecoveryCodes,
  countWebauthnCredentials,
  recoveryCodesUsedUp,
  deleteRecoveryCodes,
  deleteWebauthnCredentials,
  issueRecoveryCodes,
  mfaFactorCounts,
} from '../services/mfa-factor.service.js';
import { changedFields } from '../lib/audit-diff.js';
import {
  settingText,
  getNotificationSettings,
  sendEmail,
  wrapEmailHtml,
  renderTemplate,
  dispatchSystemNotification,
  decryptString,
  encryptString,
  generateTotpSecret,
  generateTotpUri,
  matchTotpStep,
  isMfaChallengeLimited,
  verifyMfaChallenge,
  redactSensitiveNotificationContent,
  recordNotificationAttempt,
} from '@evtivity/lib';
import QRCode from 'qrcode';
import { clearAuthCookies, isSecureRequest, readRefreshCookie } from '../lib/auth-cookies.js';
import { checkRecaptcha } from '../lib/recaptcha-check.js';
import {
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
  revokeAllUserSessions,
} from '../services/refresh-token.service.js';
import { renewableTokenOwner, renewSession } from '../services/session-renewal.service.js';
import {
  announceSessionChange,
  bumpSessionVersion,
  endUserSessions,
  issueOperatorSession,
  passwordAuthBlocked,
  ssoManagedUser,
} from '../lib/operator-session.js';
import { sendPasswordChangedNotice } from '../lib/password-changed-notice.js';
import { sendOperatorInvite } from '../lib/operator-invite.js';
import { verifyPassword } from '../lib/password-verify.js';
import { checkCurrentPassword } from '../lib/current-password.js';
import {
  clearSignInFailures,
  acceptTotpStep,
  createAccountMfaChallenge,
  sendMfaResendLimited,
  recordAttemptFailure,
  secondsUntil,
  takeSignInAttempt,
  takeUnknownSignInAttempt,
} from '../lib/sign-in-backoff.js';
import { applyUserDeactivation, revokeUserEmailLinks } from '../services/user-status.service.js';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import { emailEquals } from '../lib/email-match.js';
import { verifyAgainstDummyHash } from '../lib/dummy-password-hash.js';
import {
  maskedMfaContact,
  hasMfaContact,
  mfaCodeDestination,
  mfaCodeRecipient,
  removesSmsMfaPhone,
} from '../lib/mfa-contact.js';
import { generateUserToken, hashUserToken } from '../lib/user-token.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import type { ListSortParams } from '../lib/list-sort.js';
import { userListSort } from '../lib/sorts/user-list-sort.js';
import {
  badRequestWith,
  successResponse,
  paginatedResponse,
  itemResponse,
  arrayResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { beginOperatorMfa } from '../lib/operator-mfa.js';
import { verifyRecoveryCodesPasskey } from '../lib/webauthn-http.js';
import {
  FACTOR_PROOF_KINDS,
  ssoProofUntil,
  authenticationCredential,
  checkFactorProof,
  factorProof,
  factorProofKindsOf,
  lastFactorProofKindsOf,
  proofAccountOf,
  sendFactorProofRefusal,
} from '../lib/mfa-factor-proof.js';
import { loginResponse } from '../lib/login-response.js';
import { UI_THEMES } from '@evtivity/lib/ui-theme';
import {
  SESSION_PROOF_ERROR_CODES,
  isApiKeyRequest,
  requireSessionProof,
  sessionProofErrorFields,
} from '../lib/session-proof.js';
import { createUserNeedsProof, updateUserNeedsProof } from '@evtivity/lib/admin-equivalent';
import {
  PHONE_CHANGE_METHOD,
  checkPhoneChange,
  INVALID_PHONE_REPLY,
  normalizedPhone,
  phoneToStore,
  phoneVerification,
  phoneVerificationRefusal,
  readPhoneInput,
} from '../lib/phone-change.js';
import {
  availableMfaMethods,
  isMfaEnrollmentRequest,
  isMfaPolicyUnavailable,
  isMfaSetupUnavailable,
  mfaPolicyForRole,
  operatorMfaEnrollment,
  renewalMfaGate,
  selfServiceOrMfaEnrollment,
  sendMfaPolicyUnavailable,
  mfaPendingTokenCurrent,
  sendMfaTokenExpired,
} from '../lib/mfa-enrollment.js';
import { hasMfa, mfaMethodGate, needsNewFactor } from '../lib/mfa-factors.js';
import {
  authorize,
  invalidatePermissionCache,
  selfService,
  withinFleetUserCeiling,
} from '../middleware/rbac.js';
import { avatarItem } from '../lib/avatar-item.js';
import { withAvatars } from '../services/account-avatar.js';
import { purgeUserAvatarOnDelete, userAvatarColumns } from '../services/user-avatar.service.js';
import { invalidateUserActiveCache } from '../lib/user-active.js';
import { invalidateSiteAccessCache, assertSitesWithinScope } from '../lib/site-access.js';
import {
  canAdministerUser,
  canGrantPermissions,
  canManageUser,
  getUserManagementActor,
  manageableUsersCondition,
  roleDefaultPermissions,
} from '../lib/user-management-scope.js';
import { AI_SYSTEM_PROMPT_MAX_LENGTH } from '@evtivity/lib/ai-config';
import {
  permissionCatalog,
  AI_EFFORTS,
  AI_PROVIDER_IDS,
  financeRolePermissionsOutside,
  fleetUserPermissionsOutside,
  isAiEffort,
  withinFinanceRolePermissions,
} from '@evtivity/lib';
import type { UserAccessScope } from '@evtivity/lib/user-access-scope';
import {
  FLEET_MANAGER_ROLE_NAME,
  USER_ACCESS_SCOPES,
  accessScopeForRole,
  requiresAllSites,
} from '@evtivity/lib/user-access-scope';
import { isFinanceUser, isFleetUser, userAccessFields } from '../lib/fleet-scope.js';
import {
  newPasswordSchema,
  validatePassword,
  weakPasswordFields,
} from '../lib/password-validation.js';
import { config as apiConfig } from '../lib/config.js';
import { recordAuthAudit } from '../lib/auth-audit.js';
import { countAuthFailure } from '../plugins/metrics.js';
import { storedSystemPrompt } from '../services/ai/engine/prompt-defaults.js';
import type { AiSurface } from '../services/ai/tools/policy.js';
import { mergeEdits } from '@evtivity/lib/merge-edits';
import { containsPattern } from '../lib/like-pattern.js';
import { fullNameMatches } from '../lib/person-search.js';

/** Null for no personal prompt, including a saved but unchanged built-in one. */
function personalSystemPrompt(surface: AiSurface, text: string | undefined): string | null {
  const stored = text != null ? storedSystemPrompt(surface, text) : '';
  return stored.trim() === '' ? null : stored;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = process.env['API_TEMPLATES_DIR'] ?? resolve(currentDir, '..', 'templates');

const SMS_MFA_PHONE_REQUIRED = {
  error: 'The user signs in with SMS codes: turn them off before you remove the phone number',
  code: 'VALIDATION_ERROR',
} as const;

/** Whether the phone update would remove the phone the user's SMS second factor needs. */
async function smsMfaNeedsPhone(userId: string, nextPhone: string | null): Promise<boolean> {
  // A new number never locks anyone out: no read needed.
  if (nextPhone != null && nextPhone.trim() !== '') return false;
  const [row] = await db
    .select({ mfaEnabled: users.mfaEnabled, mfaMethod: users.mfaMethod })
    .from(users)
    .where(eq(users.id, userId));
  return row != null && removesSmsMfaPhone(nextPhone, row);
}

const loginBody = z.object({
  email: z.email(),
  password: z.string().min(1),
  recaptchaToken: z
    .string()
    .optional()
    .describe('reCAPTCHA v3 token (required when reCAPTCHA is enabled)'),
});

/** The admin reset and resend-invite of the own account. */
const SELF_RESET_FORBIDDEN = {
  error: 'Change your own password with POST /v1/users/me/change-password',
  code: 'SELF_EDIT_FORBIDDEN',
} as const;

const accessScopeField = z.enum(USER_ACCESS_SCOPES).optional();
const MAX_FLEETS_PER_USER = 500;
const fleetIdsField = z.array(ID_PARAMS.fleetId).max(MAX_FLEETS_PER_USER).optional();
/** Longer lists of a request are refused before they are compared with the stored ones. */
const MAX_SITES_PER_USER = 10_000;
/** Well above the catalog, whose size a plugin can raise. */
const MAX_PERMISSIONS = 1000;

/** The fresh proof a session sends with an account change that grants lasting access. */
const accountProof = factorProof
  .optional()
  .describe(
    'Fresh proof of the signed-in account (not needed with an API key): a factor it holds, else its password. Required where the route says so.',
  );

const createUserBody = z.object({
  email: z
    .email()
    .max(EMAIL_ADDRESS_MAX)
    .transform((s) => s.trim().toLowerCase())
    .describe('Email address of the new user, stored trimmed and lower case'),
  firstName: z.string().max(100).optional().describe('First name'),
  lastName: z.string().max(100).optional().describe('Last name'),
  phone: z.string().max(50).optional().describe('Mobile phone number'),
  roleId: ID_PARAMS.roleId.describe('Role ID to assign to the user'),
  hasAllSiteAccess: z.boolean().default(false).describe('Whether the user can access all sites'),
  siteIds: z
    .array(z.string())
    .max(MAX_SITES_PER_USER)
    .optional()
    .describe(
      'Site IDs to grant access to (ignored when hasAllSiteAccess is true). A site-restricted operator must give at least one of its own sites.',
    ),
  permissions: z
    .array(z.string())
    .max(MAX_PERMISSIONS)
    .optional()
    .describe(
      'Permissions of the new user, each one you hold (default: the role defaults). Sent here, one request and one proof create a user with its final permissions.',
    ),
  accessScope: accessScopeField.describe(
    'What the user reaches: sites (all sites or its siteIds) or fleets (only its fleetIds; no site access, and only the fleet user permissions: fleets:read, sessions:read, payments:read, invoices:read, fleetCards:read, fleetCards:write, fleetBilling:write, fleetMembers:read, fleetMembers:write, settings.apiKeys:read and settings.apiKeys:write, else 400 FLEET_USER_PERMISSION_NOT_ALLOWED). The role decides it: fleets for the fleet_manager role only, sites for every other role (the default); another combination answers 400 VALIDATION_ERROR with details.field (accessScope or roleId). Only a user with access to every site sends fleets (403 FORBIDDEN otherwise), and only while the Fleets feature is on (403 FLEET_DISABLED). The finance_manager role takes sites with hasAllSiteAccess true and no siteIds (else 400 FINANCE_ROLE_ALL_SITES_REQUIRED) and only the finance allow-list (else 400 FINANCE_ROLE_PERMISSION_NOT_ALLOWED)',
  ),
  fleetIds: fleetIdsField.describe(
    'Fleet IDs a fleets-scope user reaches (none allowed for the sites scope). An unknown fleet answers 400 INVALID_FLEET_IDS',
  ),
  proof: accountProof.describe(
    'Fresh proof of the signed-in account, required from a session when the new user is admin-equivalent (every permission, or users:write, settings.security:write, settings.apiKeys:write, settings.system:write or settings.payment:write)',
  ),
});

const userParams = z.object({
  id: ID_PARAMS.userId.describe('User ID'),
});

// Restrict language to the locales the CSMS bundle ships translations for
// (frontend/i18n.md). An arbitrary string would persist and then break the
// i18n loader on the next session. Matches the portal driver enum.
const userLanguageEnum = z
  .enum(UI_LANGUAGES)
  .describe('Preferred language code (one of the 6 CSMS-supported locales)');

const updateUserBody = z.object({
  email: z
    .email()
    .max(EMAIL_ADDRESS_MAX)
    .transform((v) => v.trim().toLowerCase())
    .optional()
    .describe('Sign-in email address, where password reset links go'),
  firstName: z.string().max(100).optional().describe('First name'),
  lastName: z.string().max(100).optional().describe('Last name'),
  phone: z.string().max(50).nullable().optional().describe('Mobile phone number'),
  roleId: ID_PARAMS.roleId.optional().describe('Role ID to assign to the user'),
  isActive: z.boolean().optional().describe('Whether the user account is active'),
  language: userLanguageEnum.optional(),
  timezone: z
    .string()
    .max(50)
    .optional()
    .describe(
      'IANA timezone (e.g. America/New_York). An unknown zone returns 400 VALIDATION_ERROR.',
    ),
  themePreference: z.enum(['light', 'dark']).optional().describe('Light or dark mode of the CSMS'),
  hasAllSiteAccess: z.boolean().optional().describe('Whether the user can access all sites'),
  siteIds: z
    .array(z.string())
    .max(MAX_SITES_PER_USER)
    .optional()
    .describe(
      'Site IDs to grant access to (replaces existing assignments). A site-restricted operator cannot send an empty list.',
    ),
  ssoLinkAllowed: z
    .boolean()
    .optional()
    .describe(
      'Allow SSO to link this password account at its next SSO sign-in (cleared once linked). Turning it on from a session needs proof',
    ),
  accessScope: accessScopeField.describe(
    'Move the user to sites (its fleet assignments are cleared) or fleets (its site access is cleared; its permissions, or the new role defaults, must be within the fleet user list, else 400 FLEET_USER_PERMISSION_NOT_ALLOWED). The role decides the scope: fleets for the fleet_manager role only, sites for every other role. A role change without accessScope moves the user to the scope of the new role; an accessScope that does not match the role after the change answers 400 VALIDATION_ERROR with details.field (accessScope or roleId). Only a user with access to every site sends fleets or fleetIds (403 FORBIDDEN), and only while the Fleets feature is on (403 FLEET_DISABLED). A finance_manager user after the change keeps access to every site and no siteIds (else 400 FINANCE_ROLE_ALL_SITES_REQUIRED) and only the finance allow-list (else 400 FINANCE_ROLE_PERMISSION_NOT_ALLOWED)',
  ),
  fleetIds: fleetIdsField.describe(
    'Fleet IDs of a fleets-scope user (replaces existing assignments). An unknown fleet answers 400 INVALID_FLEET_IDS',
  ),
  base: z
    .object({
      siteIds: z
        .array(z.string())
        .max(MAX_SITES_PER_USER)
        .optional()
        .describe('The sites the caller loaded'),
      fleetIds: z
        .array(z.string())
        .max(MAX_FLEETS_PER_USER)
        .optional()
        .describe('The fleets the caller loaded'),
    })
    .optional()
    .describe(
      'What the caller loaded. With it only the difference between it and `siteIds` or `fleetIds` is applied to the stored list, so a site or fleet somebody else gave or took meanwhile stays given or taken. Send it while the user keeps its kind of access. Left out, the lists replace the stored ones',
    ),
  proof: accountProof.describe(
    'Fresh proof of the signed-in account, required from a session to change the email or phone of an admin-equivalent user or reactivate one, for a role change that grants permissions or gives the Finance Manager role, and to allow the SSO link',
  ),
});

// Self-edit body for /v1/users/me. Restricted to fields a user can change
// about themselves without triggering an RBAC permission check. roleId,
// isActive, hasAllSiteAccess, siteIds are intentionally excluded so a
// non-admin operator can save their own profile (the admin-only PATCH
// /v1/users/:id remains the only path to mutate those).
const updateMeBody = z.object({
  firstName: z.string().max(100).optional().describe('First name'),
  lastName: z.string().max(100).optional().describe('Last name'),
  phone: z
    .string()
    .max(50)
    .nullable()
    .optional()
    .describe(
      'Mobile phone number. For an account with a factor a change needs proof; with SMS codes as the sign-in method it needs phoneVerification instead',
    ),
  proof: factorProof
    .optional()
    .describe(
      'A phone change of an account with a factor: fresh proof of the account (a factor it holds, as to add one)',
    ),
  phoneVerification: phoneVerification.optional(),
  language: userLanguageEnum.optional(),
  timezone: z
    .string()
    .max(50)
    .optional()
    .describe(
      'IANA timezone (e.g. America/New_York). An unknown zone returns 400 VALIDATION_ERROR.',
    ),
  themePreference: z.enum(['light', 'dark']).optional().describe('Mode: light or dark'),
  uiTheme: z
    .enum(UI_THEMES)
    .optional()
    .describe('Theme of the own account: default, soft or high-contrast'),
});

const resetPasswordBody = z.object({
  password: newPasswordSchema,
  proof: accountProof.describe('Fresh proof of the signed-in account, required from a session'),
});

const resendInviteBody = z.object({
  proof: accountProof.describe('Fresh proof of the signed-in account, required from a session'),
});

/** The later of the locks that still hold, or null. */
function lockedUntil(times: (Date | null)[]): Date | null {
  const now = Date.now();
  const holding = times.filter((time) => time != null && time.getTime() > now) as Date[];
  return holding.length > 0 ? new Date(Math.max(...holding.map((time) => time.getTime()))) : null;
}

const proofOnlyBody = z.object({
  proof: accountProof.describe('Fresh proof of the signed-in account, required from a session'),
});

const changePasswordBody = z.object({
  currentPassword: z.string().min(1).describe('The current password'),
  newPassword: newPasswordSchema,
});

const forgotPasswordBody = z.object({
  email: z.email(),
  recaptchaToken: z.string().optional().describe('reCAPTCHA v3 token'),
});

const resetPasswordWithTokenBody = z.object({
  token: z.string().min(1).describe('Password reset token from email link'),
  password: newPasswordSchema,
});

const forceChangePasswordBody = z.object({
  email: z.email(),
  currentPassword: z.string().min(1),
  newPassword: newPasswordSchema,
});

const userSelect = {
  id: users.id,
  email: users.email,
  firstName: users.firstName,
  lastName: users.lastName,
  phone: users.phone,
  roleId: users.roleId,
  isActive: users.isActive,
  mustResetPassword: users.mustResetPassword,
  hasAllSiteAccess: users.hasAllSiteAccess,
  accessScope: users.accessScope,
  language: users.language,
  timezone: users.timezone,
  themePreference: users.themePreference,
  uiTheme: users.uiTheme,
  mfaEnabled: users.mfaEnabled,
  mfaMethod: users.mfaMethod,
  authSource: users.authSource,
  ssoLinkAllowed: users.ssoLinkAllowed,
  ssoLinked: sql<boolean>`${users.ssoSubject} IS NOT NULL`,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
};

/** How a user signs in: a session reads it on GET /users/me, an API key does not. */
const SIGN_IN_FIELDS = [
  'mustResetPassword',
  'mfaEnabled',
  'mfaMethod',
  'authSource',
  'ssoLinkAllowed',
  'ssoLinked',
  'lastLoginAt',
  'passkeyCount',
  'signInLockedUntil',
] as const satisfies readonly (keyof typeof userSelect | 'passkeyCount' | 'signInLockedUntil')[];

function withoutSignInFields<T extends object>(user: T): Omit<T, (typeof SIGN_IN_FIELDS)[number]> {
  const hidden: ReadonlySet<string> = new Set(SIGN_IN_FIELDS);
  return Object.fromEntries(Object.entries(user).filter(([key]) => !hidden.has(key))) as Omit<
    T,
    (typeof SIGN_IN_FIELDS)[number]
  >;
}

/** The user as the caller reads it: how its own user signs in stays hidden from an API key. */
function userForCaller<T extends { id: string }>(
  request: FastifyRequest,
  user: T,
): T | Omit<T, (typeof SIGN_IN_FIELDS)[number]> {
  return isOwnApiKey(request, user.id) ? withoutSignInFields(user) : user;
}

/** The request comes with an API key of this very user, which must not reach its sign-in. */
function isOwnApiKey(request: FastifyRequest, targetUserId: string): boolean {
  return isApiKeyRequest(request) && (request.user as JwtPayload).userId === targetUserId;
}

const OWN_API_KEY_REFUSAL = {
  error: 'An API key cannot change the account of its own user',
  code: 'SESSION_REQUIRED',
} as const;

const userItem = z
  .object({
    id: z.string().describe('Identifier'),
    email: z.string().describe('Email address'),
    firstName: z.string().nullable().describe('First name'),
    lastName: z.string().nullable().describe('Last name'),
    phone: z.string().nullable().describe('Phone number for SMS notifications'),
    roleId: z.string().describe('Identifier of the assigned role'),
    isActive: z.boolean().describe('Whether the user can log in'),
    mustResetPassword: z
      .boolean()
      .optional()
      .describe(
        'Whether the user must reset their password on next login. Like every field about the sign-in, left out when an API key reads its own user',
      ),
    language: z.string().describe('Preferred UI language code'),
    timezone: z.string().describe('IANA timezone identifier'),
    themePreference: z.string().describe('Mode of the dashboard: light or dark'),
    uiTheme: z.enum(UI_THEMES).describe('Theme of the dashboard: default, soft or high-contrast'),
    mfaEnabled: z.boolean().optional().describe('Whether the user signs in with a second factor'),
    mfaMethod: z
      .string()
      .nullable()
      .optional()
      .describe('Second factor method (email, sms, totp), null without MFA'),
    authSource: z
      .enum(['password', 'sso'])
      .optional()
      .describe('How the account was created: password, or sso (provisioned by an SSO sign-in)'),
    ssoLinkAllowed: z
      .boolean()
      .optional()
      .describe('SSO may link this password account at its next SSO sign-in'),
    ssoLinked: z
      .boolean()
      .optional()
      .describe('The account is bound to an identity provider subject (signs in by SSO)'),
    lastLoginAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe('Timestamp of the most recent successful login'),
    createdAt: z.coerce.date().describe('Timestamp when the user was created'),
    avatar: avatarItem
      .optional()
      .describe(
        'The user avatar (GET /users, GET /users/:id). Read-only: only the user sets it (PUT /users/me/avatar)',
      ),
    accessScope: z
      .enum(USER_ACCESS_SCOPES)
      .optional()
      .describe(
        'What the user reaches: sites (all sites or its sites) or fleets (its fleets only)',
      ),
    passkeyCount: z
      .number()
      .int()
      .optional()
      .describe('Passkeys and security keys of the user (GET /users/:id)'),
    signInLockedUntil: z.coerce
      .date()
      .nullable()
      .optional()
      .describe(
        'After repeated wrong passwords or codes, the time until which sign-in is refused (GET /users/:id); null while it is not locked',
      ),
    fleetIds: z
      .array(z.string())
      .optional()
      .describe('Fleets of a fleets-scope user (GET /users/:id and the writes), empty otherwise'),
    fleetCount: z
      .number()
      .nullable()
      .optional()
      .describe('Number of fleets of a fleets-scope user (GET /users), null for the sites scope'),
    fleetNames: z
      .array(z.string())
      .nullable()
      .optional()
      .describe(
        'Names of the fleets of a fleets-scope user, by name (GET /users), null for the sites scope',
      ),
  })
  .loose();

const userWithRole = z
  .object({
    id: z.string().describe('Identifier'),
    email: z.string().describe('Email address'),
    firstName: z.string().nullable().describe('First name'),
    lastName: z.string().nullable().describe('Last name'),
    roleId: z.string().describe('Identifier of the assigned role'),
    isActive: z.boolean().describe('Whether the user can log in'),
    mustResetPassword: z
      .boolean()
      .optional()
      .describe('Whether the user must reset their password on next login'),
    language: z.string().describe('Preferred UI language code'),
    timezone: z.string().describe('IANA timezone identifier'),
    mfaEnabled: z.boolean().optional().describe('Whether the user signs in with a second factor'),
    mfaMethod: z
      .string()
      .nullable()
      .optional()
      .describe('Second factor method (email, sms, totp), null without MFA'),
    authSource: z
      .enum(['password', 'sso'])
      .optional()
      .describe('How the account was created: password, or sso (provisioned by an SSO sign-in)'),
    ssoLinkAllowed: z
      .boolean()
      .optional()
      .describe('SSO may link this password account at its next SSO sign-in'),
    ssoLinked: z
      .boolean()
      .optional()
      .describe('The account is bound to an identity provider subject (signs in by SSO)'),
    lastLoginAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe('Timestamp of the most recent successful login'),
    createdAt: z.coerce.date().describe('Timestamp when the user was created'),
    role: z
      .object({
        id: z.string().describe('Role identifier'),
        name: z.string().describe('Role display name'),
      })
      .loose()
      .nullable()
      .describe('Joined role record'),
    avatar: avatarItem.optional().describe('The own avatar (GET /users/me, PATCH /users/me)'),
    accessScope: z
      .enum(USER_ACCESS_SCOPES)
      .optional()
      .describe(
        'What the user reaches: sites (all sites or its sites) or fleets (its fleets only)',
      ),
    fleetIds: z
      .array(z.string())
      .optional()
      .describe('Fleets a fleets-scope user reaches, empty for the sites scope'),
  })
  .loose();

const userCreated = z
  .object({
    id: z.string().describe('Identifier of the newly created user'),
    email: z.string().describe('Email address'),
    firstName: z.string().nullable().describe('First name'),
    lastName: z.string().nullable().describe('Last name'),
    roleId: z.string().describe('Identifier of the assigned role'),
  })
  .loose();

/** The 400 body field of a fleet user or Finance Manager permission or access refusal. */
const fleetPermissionErrorFields = {
  details: z
    .object({
      permissions: z
        .array(z.string())
        .optional()
        .describe(
          'The permissions outside the fleet user list (FLEET_USER_PERMISSION_NOT_ALLOWED) or the finance allow-list (FINANCE_ROLE_PERMISSION_NOT_ALLOWED)',
        ),
      field: z
        .string()
        .optional()
        .describe(
          'With VALIDATION_ERROR: the field to change, accessScope or roleId, when the Fleet Manager role would get an access other than fleets',
        ),
    })
    .loose()
    .optional()
    .describe(
      'With FLEET_USER_PERMISSION_NOT_ALLOWED or FINANCE_ROLE_PERMISSION_NOT_ALLOWED: the refused permissions; with VALIDATION_ERROR: the field to change',
    ),
};

/** Answers 400 FINANCE_ROLE_PERMISSION_NOT_ALLOWED naming the permissions refused (I8). */
async function sendFinancePermissionRefusal(
  reply: FastifyReply,
  outside: readonly string[],
): Promise<void> {
  await reply.status(400).send({
    error: `A Finance Manager cannot hold: ${outside.join(', ')}`,
    code: 'FINANCE_ROLE_PERMISSION_NOT_ALLOWED',
    details: { permissions: [...outside] },
  });
}

/** Answers 400 FINANCE_ROLE_ALL_SITES_REQUIRED (D6): a Finance Manager reaches every site. */
async function sendFinanceAllSitesRefusal(reply: FastifyReply): Promise<void> {
  await reply.status(400).send({
    error: 'A Finance Manager has access to every site: send hasAllSiteAccess true and no siteIds',
    code: 'FINANCE_ROLE_ALL_SITES_REQUIRED',
  });
}

/** Answers 400 FLEET_USER_PERMISSION_NOT_ALLOWED naming the permissions refused. */
async function sendFleetPermissionRefusal(
  reply: FastifyReply,
  outside: readonly string[],
): Promise<void> {
  await reply.status(400).send({
    error: `A fleet user cannot hold: ${outside.join(', ')}`,
    code: 'FLEET_USER_PERMISSION_NOT_ALLOWED',
    details: { permissions: [...outside] },
  });
}

/**
 * Fleets access belongs to the Fleet Manager role and that role to fleets
 * access. `field` names what the request should change.
 */
async function sendRoleScopeRefusal(
  reply: FastifyReply,
  scope: UserAccessScope,
  field: 'accessScope' | 'roleId',
): Promise<void> {
  await reply.status(400).send({
    error:
      scope === 'fleets'
        ? 'Fleets access is only for the Fleet Manager role'
        : 'The Fleet Manager role takes only fleets access',
    code: 'VALIDATION_ERROR',
    details: { field },
  });
}

/** A user access rule broken on the locked row; rolls the transaction back. */
class LockedUserScopeError extends Error {
  constructor(
    readonly problem:
      | { kind: 'role_scope'; scope: UserAccessScope }
      | { kind: 'permissions'; outside: string[] }
      | { kind: 'finance_permissions'; outside: string[] }
      | { kind: 'finance_sites' }
      | { kind: 'site_required' },
  ) {
    super('User access rule broken on the locked row');
  }
}

/**
 * Checks the user row as the transaction locked it: the role and the access
 * scope match (`accessScopeForRole`), a fleet user holds only the fleet user
 * permissions, and a Finance Manager user has access to every site and only
 * the finance allow-list (I8, D6). A concurrent role, scope,
 * site or permission change is decided on what commits.
 */
async function assertLockedUserScope(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: string,
): Promise<void> {
  const [row] = await tx
    .select({
      accessScope: users.accessScope,
      hasAllSiteAccess: users.hasAllSiteAccess,
      roleName: roles.name,
    })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(eq(users.id, userId))
    .for('update', { of: users });
  if (row == null) return;
  if (accessScopeForRole(row.roleName) !== row.accessScope) {
    throw new LockedUserScopeError({ kind: 'role_scope', scope: row.accessScope });
  }
  const financeRole = requiresAllSites(row.roleName);
  if (row.accessScope === 'fleets' || financeRole) {
    const held = (
      await tx
        .select({ permission: userPermissions.permission })
        .from(userPermissions)
        .where(eq(userPermissions.userId, userId))
    ).map((r) => r.permission);
    if (row.accessScope === 'fleets') {
      const outside = fleetUserPermissionsOutside(held);
      if (outside.length > 0) throw new LockedUserScopeError({ kind: 'permissions', outside });
    }
    if (financeRole) {
      const outside = financeRolePermissionsOutside(held);
      if (outside.length > 0) {
        throw new LockedUserScopeError({ kind: 'finance_permissions', outside });
      }
    }
  }
  if (financeRole && !row.hasAllSiteAccess) {
    throw new LockedUserScopeError({ kind: 'finance_sites' });
  }
}

/** Answers a LockedUserScopeError; false for any other error. */
async function sendLockedUserScopeRefusal(
  reply: FastifyReply,
  err: unknown,
  field: 'accessScope' | 'roleId',
): Promise<boolean> {
  if (!(err instanceof LockedUserScopeError)) return false;
  if (err.problem.kind === 'role_scope') {
    await sendRoleScopeRefusal(reply, err.problem.scope, field);
  } else if (err.problem.kind === 'permissions') {
    await sendFleetPermissionRefusal(reply, err.problem.outside);
  } else if (err.problem.kind === 'finance_permissions') {
    await sendFinancePermissionRefusal(reply, err.problem.outside);
  } else if (err.problem.kind === 'site_required') {
    await reply.status(400).send(SITE_REQUIRED_REPLY);
  } else {
    await sendFinanceAllSitesRefusal(reply);
  }
  return true;
}

/** A site-restricted operator never leaves a user without a site: it would not see it any more. */
const SITE_REQUIRED_REPLY = {
  error: 'At least one site is required',
  code: 'INVALID_SITE_IDS',
} as const;

/** The sites assigned to a user. */
async function siteIdsOf(
  userId: string,
  executor: Pick<typeof db, 'select'> = db,
): Promise<string[]> {
  const rows = await executor
    .select({ siteId: userSiteAssignments.siteId })
    .from(userSiteAssignments)
    .where(eq(userSiteAssignments.userId, userId));
  return rows.map((r) => r.siteId);
}

/**
 * A site or fleet list as sent, with what the caller loaded (`base`).
 * `checked` is the list it leaves on what is stored before the lock, which the
 * route checks. `onStored` applies the same edit to the list stored under the
 * lock, without an entry that is neither held there nor new in the checked
 * list: one that somebody took away in between never comes back.
 */
function listEdit(
  sent: readonly string[] | undefined,
  base: readonly string[] | undefined,
  readStored: () => Promise<string[]>,
): { checked: () => Promise<string[]>; onStored: (stored: string[]) => string[] } {
  const list = [...new Set(sent ?? [])];
  if (base === undefined) {
    return { checked: () => Promise.resolve(list), onStored: () => list };
  }
  let added = new Set<string>();
  const applied = (stored: string[]): string[] => mergeEdits(list, [...base], stored);
  return {
    checked: async () => {
      const stored = await readStored();
      const next = applied(stored);
      added = new Set(next.filter((entry) => !stored.includes(entry)));
      return next;
    },
    onStored: (stored) =>
      applied(stored).filter((entry) => stored.includes(entry) || added.has(entry)),
  };
}

/** The fleets assigned to a fleets-scope user, sorted; none for the sites scope (no read). */
async function fleetIdsOf(user: { id: string; accessScope?: string }): Promise<string[]> {
  if (user.accessScope !== 'fleets') return [];
  const rows = await db
    .select({ fleetId: userFleetAssignments.fleetId })
    .from(userFleetAssignments)
    .where(eq(userFleetAssignments.userId, user.id));
  return rows.map((r) => r.fleetId).sort();
}

/** True when every id names an existing fleet. */
async function fleetsExist(fleetIds: readonly string[]): Promise<boolean> {
  if (fleetIds.length === 0) return true;
  const found = await db
    .select({ id: fleets.id })
    .from(fleets)
    .where(inArray(fleets.id, [...fleetIds]));
  return found.length === fleetIds.length;
}

type UserTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Holds the fleets until the transaction ends, before their assignments change, in one order for
 * everybody. A fleet delete locks the fleet and then its assignments: the other way around the two
 * would wait for each other. Returns the ones that are still there.
 */
async function lockFleets(tx: UserTx, fleetIds: readonly string[]): Promise<Set<string>> {
  if (fleetIds.length === 0) return new Set();
  const rows = await tx
    .select({ id: fleets.id })
    .from(fleets)
    .where(inArray(fleets.id, [...fleetIds]))
    .orderBy(fleets.id)
    .for('key share');
  return new Set(rows.map((row) => row.id));
}

/** A fleet of the request was deleted after it was checked. */
class FleetGoneError extends Error {}

const INVALID_FLEET_IDS_REPLY = {
  error: 'One or more fleetIds do not exist',
  code: 'INVALID_FLEET_IDS',
} as const;

const FLEET_DISABLED_REPLY = { error: 'Fleet is disabled', code: 'FLEET_DISABLED' } as const;

const roleItem = z
  .object({
    id: z.string().describe('Identifier'),
    name: z.string().describe('Role name (e.g., admin, operator)'),
    assignable: z
      .boolean()
      .describe(
        'Whether a user write may give this role now: false for the fleet_manager role while the Fleets feature is off (403 FLEET_DISABLED); a user who holds it keeps it',
      ),
  })
  .loose();

type AiConfigKind = 'chatbot' | 'support';

/** A personal AI configuration as its audit row shows it: no key, only whether one is set. */
interface AiConfigState {
  fields: Record<string, unknown>;
  apiKeyEnc: string;
}

/** The user's personal chatbot or support AI configuration, null when not configured. */
async function readAiConfigState(
  userId: string,
  kind: AiConfigKind,
): Promise<AiConfigState | null> {
  const [row] = await db.select().from(chatbotAiConfigs).where(eq(chatbotAiConfigs.userId, userId));
  if (row == null) return null;
  if (kind === 'chatbot') {
    if (row.apiKeyEnc === '' || row.provider === '') return null;
    return {
      fields: {
        provider: row.provider,
        model: row.model ?? null,
        effort: row.effort ?? null,
        systemPrompt: row.systemPrompt ?? null,
      },
      apiKeyEnc: row.apiKeyEnc,
    };
  }
  if (row.supportAiApiKeyEnc == null || row.supportAiApiKeyEnc === '') return null;
  return {
    fields: {
      provider: row.supportAiProvider ?? null,
      model: row.supportAiModel ?? null,
      effort: row.supportAiEffort ?? null,
      systemPrompt: row.supportAiSystemPrompt ?? null,
      tone: row.supportAiTone ?? null,
    },
    apiKeyEnc: row.supportAiApiKeyEnc,
  };
}

function encryptAiKey(apiKey: string): string {
  const encKey = apiConfig.SETTINGS_ENCRYPTION_KEY;
  if (encKey === '') {
    throw new Error('SETTINGS_ENCRYPTION_KEY is required to store AI API keys');
  }
  return encryptString(apiKey, encKey);
}

/** Whether the save sent a key that differs from the stored one. */
function aiKeyReplaced(previous: AiConfigState | null, apiKey: string | undefined): boolean {
  if (previous == null || apiKey === undefined) return false;
  try {
    return decryptString(previous.apiKeyEnc, apiConfig.SETTINGS_ENCRYPTION_KEY) !== apiKey;
  } catch {
    // fail-open: a stored key this process cannot decrypt counts as replaced.
    return true;
  }
}

/**
 * `user.updated` audit row of a personal AI configuration change: the changed
 * fields only, and the API key as `set`, `replaced` or `unset`, never its
 * value. Nothing changed, no row. Fail-open (writeAudit).
 */
async function writeAiConfigAudit(
  request: FastifyRequest,
  userId: string,
  kind: AiConfigKind,
  before: AiConfigState | null,
  after: { fields: Record<string, unknown>; keyReplaced: boolean } | null,
): Promise<void> {
  const diff = changedFields(
    { configured: before != null, ...(before?.fields ?? {}) },
    { configured: after != null, ...(after?.fields ?? {}) },
  );
  if (before == null && after != null) {
    diff.before['apiKey'] = 'unset';
    diff.after['apiKey'] = 'set';
  } else if (before != null && after == null) {
    diff.before = { ...diff.before, ...before.fields, apiKey: 'set' };
    diff.after['apiKey'] = 'unset';
  } else if (after?.keyReplaced === true) {
    diff.before['apiKey'] = 'set';
    diff.after['apiKey'] = 'replaced';
  }
  if (Object.keys(diff.after).length === 0) return;
  await writeAudit(
    { table: userAuditLog, idColumn: 'user_id' },
    {
      entityId: userId,
      entityIdSnapshot: userId,
      action: 'updated',
      ...getAuditActor(request),
      before: diff.before,
      after: diff.after,
      notes: kind === 'chatbot' ? 'personal AI configuration' : 'personal support AI configuration',
    },
    db,
    request.log,
  );
}

export function userRoutes(app: FastifyInstance): void {
  app.post(
    '/auth/login',
    {
      schema: {
        tags: ['Users'],
        summary: 'Authenticate a user and return a JWT',
        operationId: 'loginUser',
        security: [],
        body: zodSchema(loginBody),
        response: {
          200: zodSchema(loginResponse),
          400: errorWith('Bad request', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.RECAPTCHA_REQUIRED,
          ]),
          401: errorWith('Invalid credentials', [ERROR_CODES.INVALID_CREDENTIALS]),
          403: errorWith('Forbidden', [
            ERROR_CODES.RECAPTCHA_FAILED,
            ERROR_CODES.MFA_SETUP_UNAVAILABLE,
          ]),
          503: errorWith('MFA settings unavailable', [ERROR_CODES.MFA_POLICY_UNAVAILABLE]),
        },
      },
      config: {
        rateLimit: {
          max: apiConfig.AUTH_RATE_LIMIT_MAX,
          timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW,
        },
      },
    },
    async (request, reply) => {
      const { email, password, recaptchaToken } = request.body as z.infer<typeof loginBody>;

      const recaptchaOk = await checkRecaptcha(recaptchaToken, reply, 'login');
      if (!recaptchaOk) return;

      const [user] = await db.select().from(users).where(emailEquals(users.email, email));

      if (user == null) {
        // Equalize timing with the user-exists branch so email enumeration
        // via response-time analysis fails: the same backoff UPDATE (matching no
        // row) and the same password check.
        await takeUnknownSignInAttempt('user');
        await verifyAgainstDummyHash(password);
        await reply.status(401).send({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
        // No audit row names an unknown email; the metric still counts the try.
        countAuthFailure('operator', 'password', 'unknown_account');
        return;
      }

      // A locked account (sign-in backoff) and an SSO account while SSO is
      // enabled answer as for a wrong password, after the same time. The try is
      // counted in the UPDATE that checks the lock, so parallel guesses cannot pass it.
      const ssoBlocked = await passwordAuthBlocked(user);
      // A browser that signed in to this account before counts its tries on its own
      // device row, not on the account.
      const device = ssoBlocked
        ? null
        : await knownSignInDevice(request, 'csms', { userId: user.id });
      const deviceAttempt = device != null ? await takeDeviceAttempt(device) : null;
      const attempt =
        ssoBlocked || device != null
          ? null
          : await takeSignInAttempt({ userId: user.id }, 'password');
      const locked = deviceAttempt != null ? !deviceAttempt.granted : attempt?.granted === false;
      if (ssoBlocked || locked || (attempt != null && !attempt.granted)) {
        // An SSO account takes no backoff try: an UPDATE matching no row instead.
        if (ssoBlocked) await takeUnknownSignInAttempt('user');
        await verifyAgainstDummyHash(password);
        await reply.status(401).send({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
        // Written after the answer, which an unknown email gets without them.
        afterReply(request, async () => {
          await recordAuthAudit(request, {
            kind: 'user',
            accountId: user.id,
            action: 'login_failed',
            method: 'password',
            reason: ssoBlocked ? 'sso_account' : device != null ? 'device_locked' : 'locked',
          });
        });
        return;
      }

      const valid = await verifyPassword(user.passwordHash, password, request.log);
      // An inactive account takes the wrong-password path whatever the password:
      // the same answer, the try kept on the counters, nothing cleared.
      if (!valid || !user.isActive) {
        await reply.status(401).send({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
        afterReply(request, async () => {
          await recordAuthAudit(request, {
            kind: 'user',
            accountId: user.id,
            action: 'login_failed',
            method: 'password',
            reason: valid ? 'inactive' : 'bad_password',
          });
          if (attempt?.granted === true) await recordAttemptFailure(request, attempt);
          if (deviceAttempt != null) {
            await recordDeviceFailure(request, { userId: user.id }, deviceAttempt);
          }
        });
        return;
      }
      await clearSignInFailures({ userId: user.id }, 'password');
      if (device != null) await clearDeviceFailures(device);

      if (user.mustResetPassword) {
        await reply.status(200).send({ mustResetPassword: true });
        return;
      }

      // MFA check
      const mfaPending = await beginOperatorMfa(app, user);
      if (mfaPending != null && isMfaSetupUnavailable(mfaPending)) {
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: 'password',
          reason: 'mfa_setup_unavailable',
        });
        await reply.status(403).send({
          error: 'Required MFA cannot be set up: no MFA method is available',
          code: 'MFA_SETUP_UNAVAILABLE',
        });
        return;
      }
      if (mfaPending != null && isMfaPolicyUnavailable(mfaPending)) {
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: 'password',
          reason: 'mfa_policy_unavailable',
        });
        await sendMfaPolicyUnavailable(request, reply, user.id);
        return;
      }
      if (mfaPending != null) return mfaPending;

      const [role] = await db
        .select({ id: roles.id, name: roles.name })
        .from(roles)
        .where(eq(roles.id, user.roleId));

      const token = await issueOperatorSession(app, request, reply, user);
      // Fully signed in: this browser becomes (or stays) a known sign-in device.
      await rememberSignInDevice(request, reply, 'csms', { userId: user.id });

      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      await recordAuthAudit(request, {
        kind: 'user',
        accountId: user.id,
        action: 'login_succeeded',
        method: 'password',
      });

      return {
        token,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          language: user.language,
          timezone: user.timezone,
          themePreference: user.themePreference,
          uiTheme: user.uiTheme,
          ...(await userAccessFields(user.id)),
        },
        role: role ? { id: role.id, name: role.name } : null,
      };
    },
  );

  app.post(
    '/auth/logout',
    {
      onRequest: [app.authenticate],
      schema: {
        tags: ['Users'],
        summary: 'Logout and clear auth cookies',
        operationId: 'logout',
        security: [{ bearerAuth: [] }],
        response: { 200: successResponse },
      },
    },
    async (request, reply) => {
      const refreshCookie = readRefreshCookie('csms', request);
      const jwtUser = request.user as JwtPayload;
      if (refreshCookie.status === 'valid') {
        await revokeRefreshToken(refreshCookie.value, { userId: jwtUser.userId });
      }
      // Clear cached permissions for the logged-out user, and end the access
      // tokens issued before (session version). An API key signs nothing out.
      if (jwtUser.isApiKey !== true) {
        invalidatePermissionCache(jwtUser.userId);
        await bumpSessionVersion(jwtUser.userId);
        announceSessionChange(jwtUser.userId);
      }
      clearAuthCookies('csms', reply, isSecureRequest(request));
      return { success: true };
    },
  );

  app.post(
    '/auth/refresh',
    {
      schema: {
        tags: ['Users'],
        summary: 'Refresh access token using refresh token cookie',
        description:
          'Rotates the refresh token and issues new session cookies. While required MFA (Settings > Security > Two-Factor Authentication) covers the user and the account has no usable factor (MFA method, recovery code or passkey), the refresh token is revoked and the answer is 401 MFA_ENROLLMENT_REQUIRED with no new session: signing in again leads to the MFA setup. When the MFA settings cannot be read, a user without a factor gets 503 MFA_POLICY_UNAVAILABLE and the refresh token is kept.',
        operationId: 'refreshToken',
        security: [],
        response: {
          200: successResponse,
          401: errorWith('Unauthorized', [
            ERROR_CODES.ACCOUNT_DISABLED,
            ERROR_CODES.NO_REFRESH_TOKEN,
            ERROR_CODES.INVALID_REFRESH_TOKEN,
            ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
          ]),
          503: errorWith('MFA settings unavailable', [ERROR_CODES.MFA_POLICY_UNAVAILABLE]),
        },
      },
      // Its own limits: `limitSessionRenewals`.
      config: { rateLimit: false, sessionRenewal: 'csms' },
    },
    async (request, reply) => {
      const refreshCookie = readRefreshCookie('csms', request);
      if (refreshCookie.status === 'absent') {
        await reply.status(401).send({ error: 'No refresh token', code: 'NO_REFRESH_TOKEN' });
        return;
      }

      // Required MFA reaches signed-in users here, before the token rotates, so a
      // settings read failure keeps the refresh token for the next try.
      if (refreshCookie.status === 'valid') {
        const holderId = await renewableTokenOwner({
          rawToken: refreshCookie.value,
          realm: 'operator',
        });
        const [holder] =
          holderId == null
            ? []
            : await db
                .select({
                  id: users.id,
                  roleId: users.roleId,
                  isActive: users.isActive,
                  mfaEnabled: users.mfaEnabled,
                  mfaMethod: users.mfaMethod,
                })
                .from(users)
                .where(eq(users.id, holderId));
        if (holder?.isActive === true) {
          const gate = await renewalMfaGate(holder);
          if (gate === 'policy_unavailable') {
            await sendMfaPolicyUnavailable(request, reply, holder.id);
            return;
          }
          if (gate === 'enrollment_required') {
            await revokeRefreshToken(refreshCookie.value, { userId: holder.id });
            clearAuthCookies('csms', reply, isSecureRequest(request));
            request.log.info(
              { userId: holder.id },
              'Required MFA covers the user and no factor is set up, the session is not renewed',
            );
            await reply
              .status(401)
              .send({ error: 'Set up MFA to continue', code: 'MFA_ENROLLMENT_REQUIRED' });
            return;
          }
        }
      }

      const renewal =
        refreshCookie.status === 'valid'
          ? await renewSession({ rawToken: refreshCookie.value, realm: 'operator' }, request)
          : ({ status: 'refused' } as const);
      if (renewal.status === 'refused') {
        clearAuthCookies('csms', reply, isSecureRequest(request));
        await reply
          .status(401)
          .send({ error: 'Invalid refresh token', code: 'INVALID_REFRESH_TOKEN' });
        return;
      }

      const [user] =
        renewal.status === 'renewed'
          ? await db
              .select({ roleId: users.roleId })
              .from(users)
              .where(eq(users.id, renewal.accountId))
          : [];
      if (renewal.status === 'account_disabled' || user == null) {
        clearAuthCookies('csms', reply, isSecureRequest(request));
        await reply.status(401).send({ error: 'Account disabled', code: 'ACCOUNT_DISABLED' });
        return;
      }

      await issueOperatorSession(
        app,
        request,
        reply,
        {
          id: renewal.accountId,
          roleId: user.roleId,
          sessionVersion: renewal.sessionVersion,
        },
        { refreshToken: renewal.refreshToken },
      );

      return { success: true };
    },
  );

  app.post(
    '/auth/forgot-password',
    {
      schema: {
        tags: ['Users'],
        summary: 'Request a password reset email',
        operationId: 'forgotPassword',
        security: [],
        body: zodSchema(forgotPasswordBody),
        response: {
          200: successResponse,
          400: errorWith('Bad request', [ERROR_CODES.RECAPTCHA_REQUIRED]),
          403: errorWith('Forbidden', [ERROR_CODES.RECAPTCHA_FAILED]),
        },
      },
      config: {
        rateLimit: {
          max: apiConfig.AUTH_RATE_LIMIT_MAX,
          timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW,
        },
      },
    },
    async (request, reply) => {
      const { email, recaptchaToken } = request.body as z.infer<typeof forgotPasswordBody>;

      // Gate reset-link dispatch on reCAPTCHA so a bot cannot enumerate
      // operator emails by triggering reset emails for any account.
      const recaptchaOk = await checkRecaptcha(recaptchaToken, reply, 'login');
      if (!recaptchaOk) return;

      const [user] = await db
        .select({
          id: users.id,
          // The link goes to the stored address, never to the one typed.
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          language: users.language,
          isActive: users.isActive,
          authSource: users.authSource,
        })
        .from(users)
        .where(emailEquals(users.email, email));

      // An inactive account and an SSO account while SSO is enabled get no
      // link, with the same answer as an unknown email.
      if (user != null && user.isActive && !(await passwordAuthBlocked(user))) {
        // The link is stored and sent after the answer, so a known email takes the
        // time of an unknown one.
        void (async () => {
          // Revoke existing password_reset tokens
          await db
            .update(userTokens)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(userTokens.userId, user.id),
                eq(userTokens.type, 'password_reset'),
                isNull(userTokens.revokedAt),
              ),
            );

          // Generate token
          const { raw: rawToken, hash: tokenHash } = generateUserToken();

          await db.insert(userTokens).values({
            userId: user.id,
            tokenHash,
            type: 'password_reset',
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          });

          // Send email
          const csmsUrl = apiConfig.CSMS_URL;
          const resetUrl = `${csmsUrl}/reset-password?token=${rawToken}`;

          // Not awaited: the answer for a known email must not wait for the
          // mail provider, or its time would tell the email exists.
          void (async () => {
            const settings = await getNotificationSettings(client);
            if (settings.smtp != null) {
              const companyRows = await client`
              SELECT key, value FROM settings WHERE key LIKE 'company.%'
            `;
              const companyMap = new Map<string, string>();
              for (const row of companyRows) {
                const text = settingText(row.value);
                if (text != null) companyMap.set(row.key as string, text);
              }
              const companyName = companyMap.get('company.name') ?? 'EVtivity CSMS';
              const language = user.language;

              const enrichedVars: Record<string, unknown> = {
                companyName,
                companyContactEmail: companyMap.get('company.contactEmail') ?? '',
                companySupportPhone: companyMap.get('company.supportPhone') ?? '',
                companyStreet: companyMap.get('company.street') ?? '',
                companyCity: companyMap.get('company.city') ?? '',
                companyState: companyMap.get('company.state') ?? '',
                companyZip: companyMap.get('company.zip') ?? '',
                companyCountry: companyMap.get('company.country') ?? '',
                firstName: user.firstName ?? '',
                lastName: user.lastName ?? '',
                email: user.email,
                resetUrl,
              };

              const rendered = await renderTemplate(
                'email',
                'operator.ForgotPassword',
                language,
                enrichedVars,
                client,
                undefined,
                TEMPLATES_DIR,
              );
              const wrappedHtml =
                rendered.html != null
                  ? wrapEmailHtml(
                      rendered.html,
                      companyName,
                      settings.emailWrapperTemplate,
                      enrichedVars,
                    )
                  : undefined;
              const ok = await sendEmail(
                settings.smtp,
                user.email,
                rendered.subject,
                rendered.body,
                wrappedHtml,
              );
              const storedBody = redactSensitiveNotificationContent(
                wrappedHtml ?? rendered.body,
                'operator.ForgotPassword',
              );
              const storedSubject = redactSensitiveNotificationContent(
                rendered.subject,
                'operator.ForgotPassword',
              );
              // Match the dispatchSystemNotification pattern so operators can
              // see in the Email Log why a forgot-password mail failed.
              const metadata: Record<string, string> = {};
              if (!ok) {
                metadata['failureReason'] =
                  settings.smtp.credentialError === 'decrypt_failed'
                    ? 'credentials_decrypt_failed'
                    : 'smtp_send_failed';
              }
              await recordNotificationAttempt(client, {
                channel: 'email',
                recipient: user.email,
                subject: storedSubject,
                body: storedBody,
                status: ok ? 'sent' : 'failed',
                eventType: 'operator.ForgotPassword',
                metadata,
              });
            }
          })().catch((err: unknown) => {
            // fail-open: the answer is the same either way, so it does not
            // reveal whether the user exists (P9).
            request.log.warn({ err }, 'Password reset email dispatch failed');
          });
        })().catch((err: unknown) => {
          // fail-open: the answer was already sent; the user asks again (P9).
          request.log.warn({ err }, 'Password reset link could not be stored');
        });
      }

      return { success: true };
    },
  );

  app.post(
    '/auth/reset-password',
    {
      schema: {
        tags: ['Users'],
        summary: 'Reset password using a token from the reset email',
        operationId: 'resetPassword',
        security: [],
        body: zodSchema(resetPasswordWithTokenBody),
        response: {
          200: successResponse,
          400: errorWith('Weak password', [ERROR_CODES.WEAK_PASSWORD], weakPasswordFields),
        },
      },
      config: {
        rateLimit: {
          max: apiConfig.AUTH_RATE_LIMIT_MAX,
          timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW,
        },
      },
    },
    async (request, reply) => {
      const { token, password } = request.body as z.infer<typeof resetPasswordWithTokenBody>;

      const weakPassword = await validatePassword(password);
      if (weakPassword != null) {
        await reply.status(400).send(weakPassword);
        return;
      }

      // Hash before the lookup: the time does not depend on the link.
      const passwordHash = await argon2.hash(password);
      const tokenHash = hashUserToken(token);

      // One transaction: the guarded consume (a link works once, the first of
      // two parallel requests wins) and the password write. A link of an
      // inactive user, or of an SSO account while SSO is enabled, stays used
      // and sets nothing.
      const outcome = await db.transaction(async (tx) => {
        const [consumed] = await tx
          .update(userTokens)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(userTokens.tokenHash, tokenHash),
              eq(userTokens.type, 'password_reset'),
              isNull(userTokens.revokedAt),
              sql`${userTokens.expiresAt} > now()`,
            ),
          )
          .returning({ userId: userTokens.userId });
        if (consumed?.userId == null) return null;
        const [user] = await tx
          .select({ isActive: users.isActive, authSource: users.authSource })
          .from(users)
          .where(eq(users.id, consumed.userId));
        if (user == null || !user.isActive || (await passwordAuthBlocked(user))) return null;
        const [updated] = await tx
          .update(users)
          .set({
            passwordHash,
            mustResetPassword: false,
            failedLoginCount: 0,
            loginLockedUntil: null,
            sessionVersion: sql`${users.sessionVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(users.id, consumed.userId), eq(users.isActive, true)))
          .returning({ id: users.id });
        if (updated == null) return null;
        // Other open links of the user end with this one.
        await revokeUserEmailLinks(updated.id, tx);
        // Forgot-password is the recovery path after credential compromise:
        // revoke every refresh token and API key, so a stolen session cookie or
        // key stops working after the legitimate user completes the reset. In
        // this transaction, so no renewal gets in after the version moved.
        await revokeAllUserRefreshTokens(updated.id, tx);
        return updated.id;
      });

      if (outcome == null) {
        await reply
          .status(400)
          .send({ error: 'Invalid or expired reset link', code: 'INVALID_TOKEN' });
        return;
      }

      announceSessionChange(outcome);

      await recordAuthAudit(request, {
        kind: 'user',
        accountId: outcome,
        action: 'password_reset',
        method: 'reset_token',
      });

      sendPasswordChangedNotice(outcome, request.log);

      return { success: true };
    },
  );

  app.post(
    '/auth/force-change-password',
    {
      schema: {
        tags: ['Users'],
        summary: 'Change password for a user that has mustResetPassword set',
        operationId: 'forceChangePassword',
        security: [],
        body: zodSchema(forceChangePasswordBody),
        response: {
          200: zodSchema(loginResponse),
          400: errorWith(
            'Weak password, or the current one',
            [ERROR_CODES.WEAK_PASSWORD, ERROR_CODES.PASSWORD_UNCHANGED],
            weakPasswordFields,
          ),
          401: errorWith('Invalid credentials', [ERROR_CODES.INVALID_CREDENTIALS]),
          403: errorWith('Required MFA cannot be set up', [ERROR_CODES.MFA_SETUP_UNAVAILABLE]),
          503: errorWith('MFA settings unavailable', [ERROR_CODES.MFA_POLICY_UNAVAILABLE]),
        },
      },
      config: {
        rateLimit: {
          max: apiConfig.AUTH_RATE_LIMIT_MAX,
          timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW,
        },
      },
    },
    async (request, reply) => {
      const { email, currentPassword, newPassword } = request.body as z.infer<
        typeof forceChangePasswordBody
      >;

      const [user] = await db.select().from(users).where(emailEquals(users.email, email));

      // The password is checked first (against a dummy hash for an unknown
      // email), and every refusal answers the same 401, so the route tells
      // nothing about the account: not whether it exists, is active, needs
      // a reset, is locked or signs in with SSO.
      // The try is counted in the UPDATE that checks the lock, so parallel guesses cannot pass it.
      const attempt =
        user != null ? await takeSignInAttempt({ userId: user.id }, 'password') : null;
      const locked = attempt?.granted === false;
      const valid =
        user != null && !locked
          ? await verifyPassword(user.passwordHash, currentPassword, request.log)
          : await verifyAgainstDummyHash(currentPassword);
      const refusal =
        user == null
          ? 'unknown'
          : locked
            ? 'locked'
            : !valid
              ? 'bad_password'
              : !user.isActive
                ? 'inactive'
                : !user.mustResetPassword
                  ? 'reset_not_required'
                  : (await passwordAuthBlocked(user))
                    ? 'sso_account'
                    : null;
      if (user == null || refusal != null) {
        if (user != null && refusal != null) {
          await recordAuthAudit(request, {
            kind: 'user',
            accountId: user.id,
            action: 'login_failed',
            method: 'password',
            reason: refusal,
          });
          if (refusal === 'bad_password' && attempt?.granted === true) {
            await recordAttemptFailure(request, attempt);
          } else if (valid && !locked) {
            await clearSignInFailures({ userId: user.id }, 'password');
          }
        }
        await reply.status(401).send({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
        return;
      }
      await clearSignInFailures({ userId: user.id }, 'password');

      if (newPassword === currentPassword) {
        await reply.status(400).send({
          error: 'The new password must differ from the current one',
          code: 'PASSWORD_UNCHANGED',
        });
        return;
      }

      const weakPassword = await validatePassword(newPassword);
      if (weakPassword != null) {
        await reply.status(400).send(weakPassword);
        return;
      }

      const passwordHash = await argon2.hash(newPassword);

      await db
        .update(users)
        .set({ passwordHash, mustResetPassword: false, updatedAt: new Date() })
        .where(eq(users.id, user.id));

      // End every existing session before issuing the new one (session
      // version and refresh tokens). API keys stay: the user changed the
      // password, nobody reset it.
      const sessionVersion = (await endUserSessions(user.id, { apiKeys: false })) ?? 0;
      sendPasswordChangedNotice(user.id, request.log);

      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: user.id,
          entityIdSnapshot: user.id,
          action: 'password_reset',
          // The request is not authenticated: the user proved the account
          // with the current password, so the user is the actor.
          actor: 'operator',
          actorUserId: user.id,
          notes: 'User changed own password (forced reset)',
        },
        db,
        request.log,
      );

      // If MFA is enabled, an admin-initiated forced reset must not be a
      // bypass: hand back an mfaToken and require the user to complete the
      // existing /auth/mfa/verify flow before getting a real session. The
      // login handler does the same thing for normal logins; we route the
      // forced-reset path through the same gate.
      // The new session version: the enrollment JWT must outlive the sessions just ended.
      const mfaPending = await beginOperatorMfa(app, { ...user, sessionVersion });
      if (mfaPending != null && isMfaSetupUnavailable(mfaPending)) {
        // The password change stands; only the session is refused.
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: 'password',
          reason: 'mfa_setup_unavailable',
        });
        await reply.status(403).send({
          error: 'Required MFA cannot be set up: no MFA method is available',
          code: 'MFA_SETUP_UNAVAILABLE',
        });
        return;
      }
      if (mfaPending != null && isMfaPolicyUnavailable(mfaPending)) {
        // The password change stands; only the session is refused.
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: 'password',
          reason: 'mfa_policy_unavailable',
        });
        await sendMfaPolicyUnavailable(request, reply, user.id);
        return;
      }
      if (mfaPending != null) return mfaPending;

      const [role] = await db
        .select({ id: roles.id, name: roles.name })
        .from(roles)
        .where(eq(roles.id, user.roleId));

      const token = await issueOperatorSession(app, request, reply, { ...user, sessionVersion });

      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      await recordAuthAudit(request, {
        kind: 'user',
        accountId: user.id,
        action: 'login_succeeded',
        method: 'password',
      });

      return {
        token,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          language: user.language,
          timezone: user.timezone,
          themePreference: user.themePreference,
          uiTheme: user.uiTheme,
          ...(await userAccessFields(user.id)),
        },
        role: role ? { id: role.id, name: role.name } : null,
      };
    },
  );

  app.get(
    '/users/me',
    {
      onRequest: [selfService({ allowApiKey: true })],
      schema: {
        tags: ['Users'],
        summary: 'Get the currently authenticated user',
        description:
          'An API key gets the profile, the role, the reach and the permissions of its user, without the fields about the sign-in: mustResetPassword, mfaEnabled, mfaMethod, authSource, ssoLinkAllowed, ssoLinked and lastLoginAt are left out.',
        operationId: 'getCurrentUser',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(userWithRole),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { userId, isApiKey } = request.user as { userId: string; isApiKey?: boolean };

      const [row] = await db
        .select({ ...userSelect, ...userAvatarColumns })
        .from(users)
        .where(eq(users.id, userId));
      const [user] = row == null ? [] : await withAvatars([row]);

      if (user == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      const [role, permRows] = await Promise.all([
        db.select({ id: roles.id, name: roles.name }).from(roles).where(eq(roles.id, user.roleId)),
        db
          .select({ permission: userPermissions.permission })
          .from(userPermissions)
          .where(eq(userPermissions.userId, userId)),
      ]);

      const stored = permRows.map((r) => r.permission);
      // A fleet user acts with the fleet user permissions only, a Finance Manager
      // with the finance allow-list only, stale rows included.
      const fleetCut = user.accessScope === 'fleets' ? withinFleetUserCeiling(stored) : stored;
      return {
        ...(isApiKey === true ? withoutSignInFields(user) : user),
        fleetIds: await fleetIdsOf(user),
        role: role[0] ? { id: role[0].id, name: role[0].name } : null,
        permissions:
          role[0] != null && requiresAllSites(role[0].name)
            ? withinFinanceRolePermissions(fleetCut)
            : fleetCut,
      };
    },
  );

  app.patch(
    '/users/me',
    {
      onRequest: [selfService()],
      schema: {
        tags: ['Users'],
        summary: 'Update the authenticated user&#39;s own profile fields',
        description:
          'Self-service update of safe profile fields (name, phone, language, timezone, theme). Auth-only, not RBAC-gated, so non-admin operators can save their own Profile page without holding the users:write permission. Sensitive fields (roleId, isActive, hasAllSiteAccess, siteIds) are intentionally not part of this body; admins use PATCH /v1/users/:id for those. A phone change of an account with a second factor needs proof (a factor it holds; 400 VALIDATION_ERROR with proofKinds otherwise); an account that signs in with SMS codes instead confirms the new number with phoneVerification, the code POST /v1/users/me/phone-verification sent to it.',
        operationId: 'updateCurrentUser',
        security: [{ bearerAuth: [] }],
        body: zodSchema(updateMeBody),
        response: {
          200: itemResponse(userWithRole),
          400: errorWith(
            'Invalid timezone, the phone of an SMS second factor cannot be removed, or a phone change lacks its proof or verification',
            [
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.MFA_CODE_INVALID,
              ERROR_CODES.MFA_CHALLENGE_EXHAUSTED,
              ERROR_CODES.WEBAUTHN_CHALLENGE_EXPIRED,
              ERROR_CODES.WEBAUTHN_VERIFICATION_FAILED,
            ],
            {
              proofKinds: z
                .array(z.enum(FACTOR_PROOF_KINDS))
                .optional()
                .describe('A missing or wrong proof: the proof kinds the account accepts'),
              phoneVerificationRequired: z
                .boolean()
                .optional()
                .describe('An SMS sign-in account must confirm the new number with its code'),
            },
          ),
          403: errorWith('API keys cannot change the profile', [ERROR_CODES.SESSION_REQUIRED]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as JwtPayload;
      const body = request.body as z.infer<typeof updateMeBody>;

      // An unknown zone would make every date in the user's notices throw.
      if (!takeCurrentTimezone(body)) {
        await reply.status(400).send({ error: 'Invalid IANA timezone', code: 'VALIDATION_ERROR' });
        return;
      }

      // Stored, compared and texted in E.164 only.
      const phoneIn = readPhoneInput(body.phone);
      if (phoneIn.kind === 'invalid') {
        await reply.status(400).send(INVALID_PHONE_REPLY);
        return;
      }
      const nextPhone = phoneToStore(phoneIn);

      if (nextPhone !== undefined && (await smsMfaNeedsPhone(userId, nextPhone))) {
        await reply.status(400).send(SMS_MFA_PHONE_REQUIRED);
        return;
      }

      // SMS codes go to this number: a stolen session must not be able to move them.
      if (nextPhone !== undefined) {
        const [current] = await db
          .select({ phone: users.phone })
          .from(users)
          .where(eq(users.id, userId));
        const refused = await checkPhoneChange(
          request,
          { userId },
          {
            current: normalizedPhone(current?.phone),
            next: nextPhone,
            proof: body.proof,
            verification: body.phoneVerification,
          },
        );
        if (refused != null) {
          await reply.status(refused.status).send(refused.body);
          return;
        }
      }

      const fields: Record<string, unknown> = { updatedAt: new Date() };
      if (body.firstName !== undefined) fields['firstName'] = body.firstName;
      if (body.lastName !== undefined) fields['lastName'] = body.lastName;
      if (nextPhone !== undefined) fields['phone'] = nextPhone;
      if (body.language !== undefined) fields['language'] = body.language;
      if (body.timezone !== undefined) fields['timezone'] = body.timezone;
      if (body.themePreference !== undefined) fields['themePreference'] = body.themePreference;
      if (body.uiTheme !== undefined) fields['uiTheme'] = body.uiTheme;

      const [before] = await db.select(userSelect).from(users).where(eq(users.id, userId));
      const [updated] = await db
        .update(users)
        .set(fields)
        .where(eq(users.id, userId))
        .returning(userSelect);

      if (updated == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: userId,
          entityIdSnapshot: userId,
          action: 'updated',
          ...actor,
          before,
          after: updated,
        },
        db,
        request.log,
      );

      // Tell the user, and text the previous number when SMS codes went there.
      if (
        nextPhone !== undefined &&
        normalizedPhone(before?.phone) !== normalizedPhone(updated.phone)
      ) {
        sendSecurityNotice(
          { userId },
          'security.PhoneChanged',
          { byAdmin: false, phoneRemoved: updated.phone == null },
          request.log,
          {
            phone: before?.mfaEnabled === true && before.mfaMethod === 'sms' ? before.phone : null,
          },
        );
      }

      const [role] = updated.roleId
        ? await db
            .select({ id: roles.id, name: roles.name })
            .from(roles)
            .where(eq(roles.id, updated.roleId))
        : [];

      const [withAvatar] = await withAvatars(
        await db.select(userAvatarColumns).from(users).where(eq(users.id, userId)),
      );
      return { ...updated, role: role ?? null, avatar: withAvatar?.avatar ?? null };
    },
  );

  const ssoUnlinkBody = z.object({
    proof: accountProof.describe('Fresh proof of the signed-in account, required from a session'),
  });

  app.delete(
    '/users/:id/sso-link',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Clear the SSO binding of a user',
        description:
          'Clears the identity provider subject an SSO sign-in bound to the user, and the link permission: the next SSO sign-in to the account, an SSO-created one included, needs the link allowed again. Optional JSON body `{ proof }`: from a signed-in session `proof` is required (400 VALIDATION_ERROR with proofKinds without it). The user gets a security.SsoUnlinked notice.',
        operationId: 'clearUserSsoLink',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        response: {
          200: successResponse,
          400: errorWith(
            'A missing or wrong proof',
            SESSION_PROOF_ERROR_CODES,
            sessionProofErrorFields,
          ),
          403: errorWith('An API key of the user itself', [ERROR_CODES.SESSION_REQUIRED]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;
      if (isOwnApiKey(request, id)) {
        await reply.status(403).send(OWN_API_KEY_REFUSAL);
        return;
      }
      // Optional JSON body { proof }: an API key sends none (parsed here, not by the schema).
      const { proof } = parseZodRequest(ssoUnlinkBody, request.body ?? {});
      if (!(await canAdministerUser(request, await getUserManagementActor(request), id))) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }
      if (!(await requireSessionProof(request, reply, proof))) return;
      const [before] = await db
        .select({ ssoSubject: users.ssoSubject, ssoLinkAllowed: users.ssoLinkAllowed })
        .from(users)
        .where(eq(users.id, id));
      if (before == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }
      await db
        .update(users)
        .set({ ssoSubject: null, ssoLinkAllowed: false, updatedAt: new Date() })
        .where(eq(users.id, id));
      // The sessions the binding opened end, and so does a bind still waiting on an MFA step.
      await voidPendingSsoLink(id, request.log);
      await endUserSessions(id, { apiKeys: false });
      if (before.ssoSubject != null || before.ssoLinkAllowed) {
        await writeAudit(
          { table: userAuditLog, idColumn: 'user_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'sso_unlinked',
            ...getAuditActor(request),
            before: { ssoLinked: before.ssoSubject != null, ssoLinkAllowed: before.ssoLinkAllowed },
            after: { ssoLinked: false, ssoLinkAllowed: false },
          },
          db,
          request.log,
        );
        sendSecurityNotice({ userId: id }, 'security.SsoUnlinked', {}, request.log);
      }
      return { success: true };
    },
  );

  const ssoLinkBody = z.object({
    proof: factorProof
      .optional()
      .describe('Fresh proof of the account: a factor it holds, else its password'),
  });

  app.post(
    '/users/me/sso-link',
    {
      onRequest: [selfService()],
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['Users'],
        summary: 'Allow SSO to link the own account',
        description:
          'Confirms with a fresh proof (a factor the account holds, else its password) that the next SSO sign-in with this email may bind the account to its identity provider subject. Needs a signed-in session (403 SESSION_REQUIRED for an API key).',
        operationId: 'allowOwnSsoLink',
        security: [{ bearerAuth: [] }],
        body: zodSchema(ssoLinkBody),
        response: {
          200: successResponse,
          400: errorWith(
            'A missing or wrong proof',
            SESSION_PROOF_ERROR_CODES,
            sessionProofErrorFields,
          ),
          403: errorWith('API keys cannot allow the SSO link', [ERROR_CODES.SESSION_REQUIRED]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as JwtPayload;
      const { proof } = request.body as z.infer<typeof ssoLinkBody>;
      const refused = await checkFactorProof(request, { userId }, proof, 'confirm');
      if (refused != null) {
        await sendFactorProofRefusal(reply, refused);
        return;
      }
      const [row] = await db
        .update(users)
        .set({ ssoLinkAllowed: true, updatedAt: new Date() })
        .where(and(eq(users.id, userId), eq(users.ssoLinkAllowed, false)))
        .returning({ id: users.id });
      if (row != null) {
        await writeAudit(
          { table: userAuditLog, idColumn: 'user_id' },
          {
            entityId: userId,
            entityIdSnapshot: userId,
            action: 'sso_link_allowed',
            ...getAuditActor(request),
            before: { ssoLinkAllowed: false },
            after: { ssoLinkAllowed: true },
          },
          db,
          request.log,
        );
      }
      return { success: true };
    },
  );

  const phoneVerificationStartBody = z.object({
    phone: z.string().min(1).max(50).describe('The new mobile phone number'),
    proof: factorProof
      .optional()
      .describe(
        'Fresh proof of the account: a factor it holds, else its password, else a fresh SSO sign-in; an account with none of them is refused',
      ),
  });

  app.post(
    '/users/me/phone-verification',
    {
      onRequest: [selfService()],
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['Users'],
        summary: 'Send a code to confirm a new phone number',
        description:
          'For an account that signs in with SMS codes (any other account, or the current number, answers 400 VALIDATION_ERROR): after the fresh proof of the account, texts a code to the new number and returns its challengeId. Send it as phoneVerification with the phone on PATCH /v1/users/me. The code is bound to that number and works once, for 5 minutes; at most 5 codes in 15 minutes per account and 3 an hour per number across accounts (429 MFA_RESEND_LIMITED).',
        operationId: 'startPhoneVerification',
        security: [{ bearerAuth: [] }],
        body: zodSchema(phoneVerificationStartBody),
        response: {
          200: itemResponse(
            z
              .object({ challengeId: z.number().int().describe('Send it back with the code') })
              .loose(),
          ),
          400: errorWith(
            'No number, or the proof is missing or wrong',
            [
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.INVALID_PASSWORD,
              ERROR_CODES.MFA_CODE_INVALID,
              ERROR_CODES.MFA_CHALLENGE_EXHAUSTED,
              ERROR_CODES.WEBAUTHN_CHALLENGE_EXPIRED,
              ERROR_CODES.WEBAUTHN_VERIFICATION_FAILED,
            ],
            {
              proofKinds: z
                .array(z.enum(FACTOR_PROOF_KINDS))
                .optional()
                .describe('A missing or wrong proof: the proof kinds the account accepts'),
            },
          ),
          403: errorWith('API keys cannot change the profile', [ERROR_CODES.SESSION_REQUIRED]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
          429: errorWith('Too many codes sent', [ERROR_CODES.MFA_RESEND_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as JwtPayload;
      const body = request.body as z.infer<typeof phoneVerificationStartBody>;
      const phoneIn = readPhoneInput(body.phone);
      if (phoneIn.kind !== 'number') {
        await reply.status(400).send(INVALID_PHONE_REPLY);
        return;
      }
      const { phone } = phoneIn;
      const [user] = await db
        .select({
          firstName: users.firstName,
          language: users.language,
          phone: users.phone,
          mfaEnabled: users.mfaEnabled,
          mfaMethod: users.mfaMethod,
        })
        .from(users)
        .where(eq(users.id, userId));
      if (user == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }
      // Checked before the proof, so a refused request spends none.
      const notSent = phoneVerificationRefusal(user, phone);
      if (notSent != null) {
        await reply.status(400).send({ error: notSent, code: 'VALIDATION_ERROR' });
        return;
      }
      const refused = await checkFactorProof(request, { userId }, body.proof);
      if (refused != null) {
        await sendFactorProofRefusal(reply, refused);
        return;
      }
      const challenge = await createAccountMfaChallenge({ userId }, PHONE_CHANGE_METHOD, {
        purpose: 'setup',
        destination: phone,
      });
      if (isMfaChallengeLimited(challenge)) {
        await sendMfaResendLimited(reply, challenge.retryAfterSeconds);
        return;
      }
      await dispatchSystemNotification(
        client,
        'mfa.VerificationCode',
        {
          phone,
          language: user.language,
          ...(user.firstName != null ? { firstName: user.firstName } : {}),
        },
        { code: challenge.code },
        TEMPLATES_DIR,
      );
      return { challengeId: challenge.challengeId };
    },
  );

  app.get(
    '/users',
    {
      onRequest: [authorize('users:read')],
      schema: {
        tags: ['Users'],
        summary: 'List all users with pagination',
        operationId: 'listUsers',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(
          paginationQuery.extend({
            roleId: ID_PARAMS.roleId.optional().describe('Filter by role ID'),
            status: z.enum(['active', 'inactive']).optional().describe('Filter by user status'),
            accessScope: z
              .enum(USER_ACCESS_SCOPES)
              .optional()
              .describe(
                'Filter by access scope: sites (operators of all sites or their sites) or fleets (fleet managers)',
              ),
            ...userListSort.query,
          }),
        ),
        response: { 200: paginatedResponse(userItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof paginationQuery> &
        ListSortParams & {
          roleId?: string;
          status?: 'active' | 'inactive';
          accessScope?: (typeof USER_ACCESS_SCOPES)[number];
        };
      const { page, limit, search, roleId, status, accessScope } = query;
      const offset = (page - 1) * limit;

      // A site-restricted operator sees only users within its sites.
      const actor = await getUserManagementActor(request);
      const conditions = [];
      const scope = manageableUsersCondition(actor.siteIds);
      if (scope != null) conditions.push(scope);
      if (search) {
        const pattern = containsPattern(search);
        conditions.push(
          or(
            ilike(users.id, pattern),
            ilike(users.email, pattern),
            ilike(users.firstName, pattern),
            ilike(users.lastName, pattern),
            fullNameMatches(users.firstName, users.lastName, pattern),
          ),
        );
      }
      if (roleId != null) {
        conditions.push(eq(users.roleId, roleId));
      }
      if (status != null) {
        conditions.push(eq(users.isActive, status === 'active'));
      }
      if (accessScope != null) {
        conditions.push(eq(users.accessScope, accessScope));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, countRows] = await Promise.all([
        db
          .select({ ...userSelect, ...userAvatarColumns })
          .from(users)
          .where(where)
          .orderBy(...userListSort.orderBy(query))
          .limit(limit)
          .offset(offset)
          .then((rows) => withAvatars(rows)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(users)
          .where(where),
      ]);

      // Enrich users with site assignment counts
      const userIds = data.map((u) => u.id);
      let siteCounts: { userId: string; count: number }[] = [];
      if (userIds.length > 0) {
        siteCounts = await db
          .select({
            userId: userSiteAssignments.userId,
            count: sql<number>`count(*)::int`,
          })
          .from(userSiteAssignments)
          .where(inArray(userSiteAssignments.userId, userIds))
          .groupBy(userSiteAssignments.userId);
      }
      const fleetUserIds = data.filter((u) => u.accessScope === 'fleets').map((u) => u.id);
      let fleetRows: { userId: string; name: string }[] = [];
      if (fleetUserIds.length > 0) {
        fleetRows = await db
          .select({ userId: userFleetAssignments.userId, name: fleets.name })
          .from(userFleetAssignments)
          .innerJoin(fleets, eq(fleets.id, userFleetAssignments.fleetId))
          .where(inArray(userFleetAssignments.userId, fleetUserIds))
          .orderBy(fleets.name, fleets.id);
      }
      const siteCountMap = new Map(siteCounts.map((r) => [r.userId, r.count]));
      const fleetNameMap = new Map<string, string[]>();
      for (const row of fleetRows) {
        const names = fleetNameMap.get(row.userId) ?? [];
        names.push(row.name);
        fleetNameMap.set(row.userId, names);
      }

      const enriched = data.map((u) => {
        const fleetNames = u.accessScope === 'fleets' ? (fleetNameMap.get(u.id) ?? []) : null;
        return {
          ...userForCaller(request, u),
          siteCount: u.hasAllSiteAccess ? null : (siteCountMap.get(u.id) ?? 0),
          fleetCount: fleetNames?.length ?? null,
          fleetNames,
        };
      });

      return { data: enriched, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof enriched)[number]
      >;
    },
  );

  app.post(
    '/users',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Create a new user',
        description:
          'Creates a user with mustResetPassword=true, gives it `permissions` (each one the caller holds) or else the role default permissions, applies site access (hasAllSiteAccess or per-site assignments via user_site_assignments), and sends an invitation email containing a setup link, all in one transaction. From a signed-in session, an admin-equivalent user (every permission, or users:write, settings.security:write, settings.apiKeys:write, settings.system:write or settings.payment:write) or a Finance Manager needs `proof` (400 VALIDATION_ERROR with proofKinds without it), and the caller gets a security.UserCreatedPrivileged notice. Returns 409 on duplicate email.',
        operationId: 'createUser',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createUserBody),
        response: {
          201: itemResponse(userCreated),
          400: badRequestWith(
            'Invalid input, or a missing or wrong proof',
            [
              ERROR_CODES.ROLE_NOT_FOUND,
              ERROR_CODES.INVALID_SITE_IDS,
              ERROR_CODES.INVALID_FLEET_IDS,
              ERROR_CODES.INVALID_PERMISSIONS,
              ERROR_CODES.FLEET_USER_PERMISSION_NOT_ALLOWED,
              ERROR_CODES.FINANCE_ROLE_PERMISSION_NOT_ALLOWED,
              ERROR_CODES.FINANCE_ROLE_ALL_SITES_REQUIRED,
              ...SESSION_PROOF_ERROR_CODES,
            ],
            { ...sessionProofErrorFields, ...fleetPermissionErrorFields },
          ),
          403: errorWith('Grant exceeds own access, or the Fleets feature is off', [
            ERROR_CODES.FORBIDDEN,
            ERROR_CODES.PERMISSIONS_EXCEED_OWN,
            ERROR_CODES.FLEET_DISABLED,
          ]),
          409: errorWith('Email already in use', [ERROR_CODES.DUPLICATE_EMAIL]),
        },
      },
    },
    async (request, reply) => {
      const body = parseZodRequest(createUserBody, request.body);
      const actor = await getUserManagementActor(request);

      // Only an operator with access to every site creates a fleet user.
      if ((body.accessScope === 'fleets' || body.fleetIds !== undefined) && actor.siteIds != null) {
        await reply.status(403).send({ error: 'Forbidden', code: 'FORBIDDEN' });
        return;
      }

      // A site-restricted operator never grants access to every site.
      if (body.hasAllSiteAccess && actor.siteIds != null) {
        await reply.status(403).send({ error: 'Forbidden', code: 'FORBIDDEN' });
        return;
      }
      // A site-restricted operator assigns at least one of its sites: a user
      // without a site would be invisible to it.
      if (actor.siteIds != null && (body.siteIds == null || body.siteIds.length === 0)) {
        await reply
          .status(400)
          .send({ error: 'At least one site is required', code: 'INVALID_SITE_IDS' });
        return;
      }

      // Pre-check the unique email constraint (case-insensitive) so we return
      // a clean 409 instead of letting Postgres raise a 500. Body email is
      // lowercased + trimmed by the Zod transform on createUserBody.
      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(emailEquals(users.email, body.email))
        .limit(1);
      if (existing != null) {
        await reply.status(409).send({ error: 'Email already in use', code: 'DUPLICATE_EMAIL' });
        return;
      }

      // Pre-validate roleId so a bad FK returns a clean 400 instead of a
      // Postgres FK violation surfaced as 500.
      const [role] = await db
        .select({ id: roles.id, name: roles.name })
        .from(roles)
        .where(eq(roles.id, body.roleId))
        .limit(1);
      if (role == null) {
        await reply.status(400).send({ error: 'Role does not exist', code: 'ROLE_NOT_FOUND' });
        return;
      }
      const fleetManagerRole = role.name === FLEET_MANAGER_ROLE_NAME;
      // The role decides the access scope: fleets for the Fleet Manager role
      // only, sites for every other role.
      const createScope: UserAccessScope = body.accessScope ?? accessScopeForRole(role.name);
      if (createScope !== accessScopeForRole(role.name)) {
        await sendRoleScopeRefusal(reply, createScope, fleetManagerRole ? 'accessScope' : 'roleId');
        return;
      }
      if (createScope === 'fleets' || fleetManagerRole) {
        if (actor.siteIds != null) {
          await reply.status(403).send({ error: 'Forbidden', code: 'FORBIDDEN' });
          return;
        }
        if (!(await isFleetEnabled())) {
          await reply.status(403).send(FLEET_DISABLED_REPLY);
          return;
        }
      }
      // A Finance Manager reaches every site (D6): access to every site, no site list.
      if (
        requiresAllSites(role.name) &&
        (!body.hasAllSiteAccess || (body.siteIds?.length ?? 0) > 0)
      ) {
        await sendFinanceAllSitesRefusal(reply);
        return;
      }
      const createFleetIds = [...new Set(body.fleetIds ?? [])];
      if (
        createScope === 'fleets'
          ? body.hasAllSiteAccess || (body.siteIds?.length ?? 0) > 0
          : createFleetIds.length > 0
      ) {
        await reply.status(400).send({
          error:
            createScope === 'fleets'
              ? 'A fleet user has no site access: leave out hasAllSiteAccess and siteIds'
              : 'fleetIds need accessScope fleets',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      // The new user gets the permissions sent, else the role's defaults: an
      // operator grants only permissions it holds itself.
      const createPermissions = [...new Set(body.permissions ?? roleDefaultPermissions(role.name))];
      const invalidPermissions = createPermissions.filter((p) => !permissionCatalog.isKnown(p));
      if (invalidPermissions.length > 0) {
        await reply.status(400).send({
          error: `Invalid permissions: ${invalidPermissions.join(', ')}`,
          code: 'INVALID_PERMISSIONS',
          details: { permissions: invalidPermissions },
        });
        return;
      }
      if (createScope === 'fleets') {
        const outside = fleetUserPermissionsOutside(createPermissions);
        if (outside.length > 0) {
          await sendFleetPermissionRefusal(reply, outside);
          return;
        }
      }
      // A Finance Manager holds only the finance allow-list (I8).
      if (requiresAllSites(role.name)) {
        const outside = financeRolePermissionsOutside(createPermissions);
        if (outside.length > 0) {
          await sendFinancePermissionRefusal(reply, outside);
          return;
        }
      }
      if (!(await canGrantPermissions(request, createPermissions))) {
        await reply.status(403).send({
          error: 'Permissions must be a subset of your own permissions',
          code: 'PERMISSIONS_EXCEED_OWN',
        });
        return;
      }
      if (!(await fleetsExist(createFleetIds))) {
        await reply.status(400).send(INVALID_FLEET_IDS_REPLY);
        return;
      }

      // Pre-validate site assignments so a bad siteId returns a clean 400
      // instead of a Postgres FK violation surfaced as 500. Dedupe the
      // input first so duplicates don't trip the (userId, siteId) UNIQUE
      // constraint on insert.
      const createSiteIds =
        createScope === 'fleets' || body.hasAllSiteAccess || body.siteIds == null
          ? []
          : [...new Set(body.siteIds)];
      if (createSiteIds.length > 0) {
        const found = await db
          .select({ id: sites.id })
          .from(sites)
          .where(inArray(sites.id, createSiteIds));
        // A site outside a restricted operator's sites answers like an
        // unknown one, so its existence does not leak.
        if (
          found.length !== createSiteIds.length ||
          !(await assertSitesWithinScope(actor.userId, createSiteIds))
        ) {
          await reply
            .status(400)
            .send({ error: 'One or more siteIds do not exist', code: 'INVALID_SITE_IDS' });
          return;
        }
      }

      const createPhoneIn = readPhoneInput(body.phone);
      if (createPhoneIn.kind === 'invalid') {
        await reply.status(400).send(INVALID_PHONE_REPLY);
        return;
      }
      const createPhone = phoneToStore(createPhoneIn);

      // A stolen session alone must not create lasting admin or money access
      // (a Finance Manager, review AUTH-L1): checked last, so a refused request
      // never uses up a code.
      // The Create User page asks for the proof by the same rule.
      const privileged = createUserNeedsProof({
        roleName: role.name,
        permissions: createPermissions,
      });
      if (privileged && !(await requireSessionProof(request, reply, body.proof))) return;

      // Generate unknown random password — user must set via email link
      const passwordHash = await argon2.hash(crypto.randomBytes(32).toString('hex'));
      const { raw: rawToken, hash: tokenHash } = generateUserToken();

      // One transaction: the user, its site access, its permissions and its
      // setup link are created together or not at all.
      const createUserRow = () =>
        db.transaction(async (tx) => {
          const rows = await tx
            .insert(users)
            .values({
              email: body.email,
              passwordHash,
              firstName: body.firstName,
              lastName: body.lastName,
              phone: createPhone,
              roleId: body.roleId,
              mustResetPassword: true,
              hasAllSiteAccess: createScope === 'sites' && body.hasAllSiteAccess,
              accessScope: createScope,
            })
            .returning({
              id: users.id,
              email: users.email,
              firstName: users.firstName,
              lastName: users.lastName,
              phone: users.phone,
              roleId: users.roleId,
            });
          // INSERT RETURNING always yields a row; this guard satisfies noUncheckedIndexedAccess
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          const created = rows[0]!;
          if (!body.hasAllSiteAccess && createSiteIds.length > 0) {
            await tx
              .insert(userSiteAssignments)
              .values(createSiteIds.map((siteId) => ({ userId: created.id, siteId })));
          }
          if (createFleetIds.length > 0) {
            const there = await lockFleets(tx, createFleetIds);
            if (there.size < createFleetIds.length) throw new FleetGoneError();
            await tx
              .insert(userFleetAssignments)
              .values(createFleetIds.map((fleetId) => ({ userId: created.id, fleetId })));
          }
          if (createPermissions.length > 0) {
            await tx
              .insert(userPermissions)
              .values(createPermissions.map((p) => ({ userId: created.id, permission: p })))
              .onConflictDoNothing();
          }
          // 24-hour password setup link
          await tx.insert(userTokens).values({
            userId: created.id,
            tokenHash,
            type: 'password_reset',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          });
          return created;
        });
      let user: Awaited<ReturnType<typeof createUserRow>>;
      try {
        user = await createUserRow();
      } catch (err: unknown) {
        if (!(err instanceof FleetGoneError)) throw err;
        await reply.status(400).send(INVALID_FLEET_IDS_REPLY);
        return;
      }

      if (privileged) {
        sendSecurityNotice(
          { userId: actor.userId },
          'security.UserCreatedPrivileged',
          { newUserEmail: user.email },
          request.log,
        );
      }

      const csmsUrl = apiConfig.CSMS_URL;
      const setPasswordUrl = `${csmsUrl}/reset-password?token=${rawToken}`;

      await sendOperatorInvite(
        { ...user, language: 'en', accessScope: createScope },
        setPasswordUrl,
      ).catch((err: unknown) => {
        request.log.warn({ err, userId: user.id }, 'Invitation email failed');
      });

      const auditActor = getAuditActor(request);
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: user.id,
          entityIdSnapshot: user.id,
          action: 'created',
          ...auditActor,
          after: {
            ...user,
            hasAllSiteAccess: createScope === 'sites' && body.hasAllSiteAccess,
            siteIds: body.hasAllSiteAccess ? [] : createSiteIds,
            accessScope: createScope,
            fleetIds: createFleetIds,
            permissions: createPermissions,
          },
        },
        db,
        request.log,
      );

      await reply.status(201).send({
        ...user,
        hasAllSiteAccess: createScope === 'sites' && body.hasAllSiteAccess,
        siteIds: body.hasAllSiteAccess ? [] : (body.siteIds ?? []),
        accessScope: createScope,
        fleetIds: createFleetIds,
      });
    },
  );

  app.get(
    '/users/:id',
    {
      onRequest: [authorize('users:read')],
      schema: {
        tags: ['Users'],
        summary: 'Get a user by ID',
        operationId: 'getUser',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        response: {
          200: itemResponse(userItem),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;

      const [row] = await db
        .select({
          ...userSelect,
          ...userAvatarColumns,
          loginLockedUntil: users.loginLockedUntil,
          mfaLockedUntil: users.mfaLockedUntil,
        })
        .from(users)
        .where(eq(users.id, id));
      const [found] = row == null ? [] : await withAvatars([row]);
      if (found == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }
      const { loginLockedUntil, mfaLockedUntil, ...user } = found;

      if (!(await canManageUser(await getUserManagementActor(request), id))) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      const [assignments, permRows, { passkeyCount }] = await Promise.all([
        db
          .select({ siteId: userSiteAssignments.siteId })
          .from(userSiteAssignments)
          .where(eq(userSiteAssignments.userId, id)),
        db
          .select({ permission: userPermissions.permission })
          .from(userPermissions)
          .where(eq(userPermissions.userId, id)),
        mfaFactorCounts({ userId: id }),
      ]);

      return {
        ...userForCaller(request, {
          ...user,
          passkeyCount,
          signInLockedUntil: lockedUntil([loginLockedUntil, mfaLockedUntil]),
        }),
        siteIds: assignments.map((a) => a.siteId),
        fleetIds: await fleetIdsOf(user),
        permissions: permRows.map((r) => r.permission),
      };
    },
  );

  app.patch(
    '/users/:id',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Update a user by ID',
        operationId: 'updateUser',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        body: zodSchema(updateUserBody),
        response: {
          200: itemResponse(userItem),
          400: badRequestWith(
            'Invalid input, or a missing or wrong proof',
            [
              ERROR_CODES.ROLE_NOT_FOUND,
              ERROR_CODES.INVALID_SITE_IDS,
              ERROR_CODES.INVALID_FLEET_IDS,
              ERROR_CODES.FLEET_USER_PERMISSION_NOT_ALLOWED,
              ERROR_CODES.FINANCE_ROLE_PERMISSION_NOT_ALLOWED,
              ERROR_CODES.FINANCE_ROLE_ALL_SITES_REQUIRED,
              ...SESSION_PROOF_ERROR_CODES,
            ],
            { ...sessionProofErrorFields, ...fleetPermissionErrorFields },
          ),
          403: errorWith(
            'Self edit forbidden, an API key of the user itself, grant exceeds own access, or the Fleets feature is off',
            [
              ERROR_CODES.SELF_EDIT_FORBIDDEN,
              ERROR_CODES.SESSION_REQUIRED,
              ERROR_CODES.FORBIDDEN,
              ERROR_CODES.PERMISSIONS_EXCEED_OWN,
              ERROR_CODES.FLEET_DISABLED,
            ],
          ),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
          409: errorWith('Email already in use', [ERROR_CODES.DUPLICATE_EMAIL]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as JwtPayload;
      const { id } = request.params as z.infer<typeof userParams>;
      if (isOwnApiKey(request, id)) {
        await reply.status(403).send(OWN_API_KEY_REFUSAL);
        return;
      }
      // Parsed here so the email transform (trim, lowercase) runs.
      const body = parseZodRequest(updateUserBody, request.body);

      // An unknown zone would make every date in the user's notices throw.
      if (!takeCurrentTimezone(body)) {
        await reply.status(400).send({ error: 'Invalid IANA timezone', code: 'VALIDATION_ERROR' });
        return;
      }

      // Block self-edit of sensitive fields (role, status, site access)
      // Users can edit their own name, language, timezone, theme via Profile
      if (id === userId) {
        if (
          body.roleId !== undefined ||
          body.isActive !== undefined ||
          body.hasAllSiteAccess !== undefined ||
          body.siteIds !== undefined ||
          body.accessScope !== undefined ||
          body.fleetIds !== undefined ||
          body.ssoLinkAllowed !== undefined
        ) {
          await reply.status(403).send({
            error: 'Cannot edit your own role, status, or site access',
            code: 'SELF_EDIT_FORBIDDEN',
          });
          return;
        }
        // The own phone and email change only through PATCH /v1/users/me, which asks for
        // the fresh proof: SMS and email codes go there.
        if (body.phone !== undefined || body.email !== undefined) {
          await reply.status(403).send({
            error: 'Change your own phone or email in your profile (PATCH /v1/users/me)',
            code: 'SELF_EDIT_FORBIDDEN',
          });
          return;
        }
      }

      // A site-restricted operator manages only users within its sites. Any
      // other user answers like a missing one.
      const actor = await getUserManagementActor(request);
      // Account changes (status, role, site access, the MFA phone, the email
      // that receives password reset links) also need the target's
      // permissions within the actor's own; the profile fields (name,
      // language, timezone, theme) need the site scope only.
      const changesAccount =
        body.isActive !== undefined ||
        body.roleId !== undefined ||
        body.hasAllSiteAccess !== undefined ||
        body.siteIds !== undefined ||
        body.accessScope !== undefined ||
        body.fleetIds !== undefined ||
        body.phone !== undefined ||
        body.email !== undefined ||
        body.ssoLinkAllowed !== undefined;
      const [before] = await db.select(userSelect).from(users).where(eq(users.id, id));
      const allowed =
        before != null &&
        (changesAccount
          ? await canAdministerUser(request, actor, id)
          : await canManageUser(actor, id));
      if (!allowed) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      // A site-restricted operator never grants access to every site, and
      // never makes a fleet user.
      if (
        (body.hasAllSiteAccess === true ||
          body.accessScope === 'fleets' ||
          body.fleetIds !== undefined) &&
        actor.siteIds != null
      ) {
        await reply.status(403).send({ error: 'Forbidden', code: 'FORBIDDEN' });
        return;
      }
      // SMS codes need the phone: removing it would lock the user out.
      const adminPhoneIn = readPhoneInput(body.phone);
      if (adminPhoneIn.kind === 'invalid') {
        await reply.status(400).send(INVALID_PHONE_REPLY);
        return;
      }
      const adminPhone = phoneToStore(adminPhoneIn);
      if (adminPhone !== undefined && (await smsMfaNeedsPhone(id, adminPhone))) {
        await reply.status(400).send(SMS_MFA_PHONE_REQUIRED);
        return;
      }

      // The unique email constraint is case-insensitive: answer a clean 409
      // instead of a Postgres error.
      const emailChanged = body.email !== undefined && body.email !== before.email.toLowerCase();
      if (emailChanged && body.email !== undefined) {
        const [taken] = await db
          .select({ id: users.id })
          .from(users)
          .where(and(emailEquals(users.email, body.email), ne(users.id, id)))
          .limit(1);
        if (taken != null) {
          await reply.status(409).send({ error: 'Email already in use', code: 'DUPLICATE_EMAIL' });
          return;
        }
      }

      // With `base` the lists hold the caller's edits: the checks below see the
      // lists they leave, and the write applies the edits again to what is
      // stored under the lock.
      const siteEdit = listEdit(body.siteIds, body.base?.siteIds, () => siteIdsOf(id));
      const fleetEdit = listEdit(body.fleetIds, body.base?.fleetIds, () => fleetIdsOf(before));
      if (body.siteIds !== undefined) body.siteIds = await siteEdit.checked();
      if (body.fleetIds !== undefined) body.fleetIds = await fleetEdit.checked();
      if (actor.siteIds != null && body.siteIds?.length === 0) {
        await reply.status(400).send(SITE_REQUIRED_REPLY);
        return;
      }

      // Pre-validate roleId FK so a bad role returns a clean 400 instead
      // of a Postgres FK violation surfaced as 500. A role change resets the
      // user's permissions to the role defaults, so a site-restricted
      // operator may only pick a role whose defaults it holds itself.
      let newRoleDefaults: string[] = [];
      let toFleetManagerRole = false;
      let newRoleName: string | undefined;
      if (body.roleId !== undefined) {
        const [role] = await db
          .select({ id: roles.id, name: roles.name })
          .from(roles)
          .where(eq(roles.id, body.roleId))
          .limit(1);
        if (role == null) {
          await reply.status(400).send({ error: 'Role does not exist', code: 'ROLE_NOT_FOUND' });
          return;
        }
        newRoleDefaults = roleDefaultPermissions(role.name);
        toFleetManagerRole = role.name === FLEET_MANAGER_ROLE_NAME;
        newRoleName = role.name;
      }

      // The role decides the access scope: a role change without accessScope
      // moves the user to the scope of the new role (fleets for the Fleet
      // Manager role, sites for every other), else the scope sent or stored.
      const scopeAfter: UserAccessScope =
        body.accessScope ??
        (newRoleName != null ? accessScopeForRole(newRoleName) : before.accessScope);
      // An access scope sent must be the one of the role the user has after
      // the change.
      if (body.accessScope != null) {
        let roleNameAfter = newRoleName;
        if (roleNameAfter == null) {
          const [stored] = await db
            .select({ name: roles.name })
            .from(roles)
            .where(eq(roles.id, before.roleId));
          roleNameAfter = stored?.name ?? '';
        }
        if (accessScopeForRole(roleNameAfter) !== scopeAfter) {
          await sendRoleScopeRefusal(
            reply,
            scopeAfter,
            body.roleId !== undefined && !toFleetManagerRole ? 'roleId' : 'accessScope',
          );
          return;
        }
      }
      const scopeChanged = scopeAfter !== before.accessScope;
      // A Finance Manager after the change reaches every site (D6) and holds only
      // the finance allow-list (I8); the locked row decides again on commit.
      if (
        newRoleName != null ||
        body.hasAllSiteAccess !== undefined ||
        body.siteIds !== undefined
      ) {
        let financeRoleName = newRoleName;
        if (financeRoleName == null) {
          const [stored] = await db
            .select({ name: roles.name })
            .from(roles)
            .where(eq(roles.id, before.roleId));
          financeRoleName = stored?.name ?? '';
        }
        if (requiresAllSites(financeRoleName)) {
          const allSitesAfter = body.hasAllSiteAccess ?? before.hasAllSiteAccess;
          if (!allSitesAfter || (body.siteIds?.length ?? 0) > 0) {
            await sendFinanceAllSitesRefusal(reply);
            return;
          }
          const outside = financeRolePermissionsOutside(
            body.roleId !== undefined
              ? newRoleDefaults
              : (
                  await db
                    .select({ permission: userPermissions.permission })
                    .from(userPermissions)
                    .where(eq(userPermissions.userId, id))
                ).map((r) => r.permission),
          );
          if (outside.length > 0) {
            await sendFinancePermissionRefusal(reply, outside);
            return;
          }
        }
      }
      // Giving the Fleet Manager role, fleets access or fleets needs the feature on;
      // a user who already holds the role keeps it.
      if (
        (toFleetManagerRole && body.roleId !== before.roleId) ||
        (scopeChanged && scopeAfter === 'fleets') ||
        body.fleetIds !== undefined
      ) {
        if (actor.siteIds != null) {
          await reply.status(403).send({ error: 'Forbidden', code: 'FORBIDDEN' });
          return;
        }
        if (!(await isFleetEnabled())) {
          await reply.status(403).send(FLEET_DISABLED_REPLY);
          return;
        }
      }
      const patchFleetIds = body.fleetIds;
      if (
        scopeAfter === 'fleets'
          ? body.hasAllSiteAccess === true || (body.siteIds?.length ?? 0) > 0
          : (patchFleetIds?.length ?? 0) > 0
      ) {
        await reply.status(400).send({
          error:
            scopeAfter === 'fleets'
              ? 'A fleet user has no site access: leave out hasAllSiteAccess and siteIds'
              : 'fleetIds need accessScope fleets',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      // A fleet user holds only the fleet user permissions: the new role
      // defaults, or its stored permissions when it moves to fleets.
      if (scopeAfter === 'fleets' && (scopeChanged || body.roleId !== undefined)) {
        const permissionsAfter =
          body.roleId !== undefined
            ? newRoleDefaults
            : (
                await db
                  .select({ permission: userPermissions.permission })
                  .from(userPermissions)
                  .where(eq(userPermissions.userId, id))
              ).map((r) => r.permission);
        const outside = fleetUserPermissionsOutside(permissionsAfter);
        if (outside.length > 0) {
          await sendFleetPermissionRefusal(reply, outside);
          return;
        }
      }
      if (body.roleId !== undefined && !(await canGrantPermissions(request, newRoleDefaults))) {
        await reply.status(403).send({
          error: 'Permissions must be a subset of your own permissions',
          code: 'PERMISSIONS_EXCEED_OWN',
        });
        return;
      }
      if (patchFleetIds != null && !(await fleetsExist(patchFleetIds))) {
        await reply.status(400).send(INVALID_FLEET_IDS_REPLY);
        return;
      }

      // Pre-validate site assignments before any write, so a bad siteId
      // returns a clean 400 instead of a Postgres FK violation surfaced as
      // 500. A site outside a restricted operator's sites answers like an
      // unknown one. The lists hold each id once (listEdit), so duplicates don't
      // trip the (userId, siteId) UNIQUE constraint on insert.
      const patchSiteIds = body.siteIds;
      if (patchSiteIds != null && patchSiteIds.length > 0) {
        const found = await db
          .select({ id: sites.id })
          .from(sites)
          .where(inArray(sites.id, patchSiteIds));
        if (
          found.length !== patchSiteIds.length ||
          !(await assertSitesWithinScope(actor.userId, patchSiteIds))
        ) {
          await reply
            .status(400)
            .send({ error: 'One or more siteIds do not exist', code: 'INVALID_SITE_IDS' });
          return;
        }
      }

      // A fresh proof from a session for a role change that grants
      // a permission the user does not hold (the role defaults replace the set, a
      // second path to a grant beside PUT /permissions), and for moving the email,
      // where the reset links go, the phone, where SMS codes go, or reactivating
      // the account, of a user admin-equivalent or Finance Manager before or after.
      let roleGranted: string[] = [];
      // Promoting a user to Finance Manager gives lasting money access: it takes
      // the proof and the notice even when the user already holds every
      // permission of the role (review AUTH-L1).
      const toFinanceRole =
        newRoleName != null && requiresAllSites(newRoleName) && body.roleId !== before.roleId;
      // Allowing the SSO link lets the identity provider sign in as this account.
      const ssoLinkGranted = body.ssoLinkAllowed === true && !before.ssoLinkAllowed;
      const phoneChanged = adminPhone !== undefined && adminPhone !== normalizedPhone(before.phone);
      const reactivated = body.isActive === true && !before.isActive;
      const accountChanged = emailChanged || phoneChanged || reactivated;
      const newRole =
        body.roleId !== undefined ? { name: newRoleName ?? '', defaults: newRoleDefaults } : null;
      let held: string[] = [];
      // The role before the edit, read only where the rule looks at it.
      let roleNameBefore = body.roleId === before.roleId ? (newRoleName ?? '') : '';
      if (newRole != null || accountChanged) {
        const storedRows = await db
          .select({ permission: userPermissions.permission })
          .from(userPermissions)
          .where(eq(userPermissions.userId, id));
        held = storedRows.map((r) => r.permission);
      }
      if (newRole != null) {
        roleGranted = [...new Set(newRole.defaults)].filter((p) => !held.includes(p));
      }
      if (accountChanged) {
        const [storedRole] = await db
          .select({ name: roles.name })
          .from(roles)
          .where(eq(roles.id, before.roleId));
        roleNameBefore = storedRole?.name ?? '';
      }
      // The user page asks for the proof by the same rule. A Finance Manager before or
      // after the change holds lasting money access like an admin-equivalent account.
      const needsProof = updateUserNeedsProof({
        held,
        roleName: roleNameBefore,
        newRole,
        accountChanged,
        ssoLinkGranted,
      });
      if (needsProof && !(await requireSessionProof(request, reply, body.proof))) return;

      const fields: Record<string, unknown> = { updatedAt: new Date() };
      if (body.email !== undefined) fields['email'] = body.email;
      if (body.firstName !== undefined) fields['firstName'] = body.firstName;
      if (body.lastName !== undefined) fields['lastName'] = body.lastName;
      if (adminPhone !== undefined) fields['phone'] = adminPhone;
      if (body.roleId !== undefined) fields['roleId'] = body.roleId;
      if (body.isActive !== undefined) fields['isActive'] = body.isActive;
      if (body.language !== undefined) fields['language'] = body.language;
      if (body.timezone !== undefined) fields['timezone'] = body.timezone;
      if (body.themePreference !== undefined) fields['themePreference'] = body.themePreference;
      if (body.hasAllSiteAccess !== undefined) fields['hasAllSiteAccess'] = body.hasAllSiteAccess;
      if (body.ssoLinkAllowed !== undefined) fields['ssoLinkAllowed'] = body.ssoLinkAllowed;
      if (scopeChanged) fields['accessScope'] = scopeAfter;
      // A fleet user never has all-site access.
      if (scopeChanged && scopeAfter === 'fleets') fields['hasAllSiteAccess'] = false;

      // Moving to fleets drops the site assignments, moving to sites the
      // fleet assignments.
      const siteIdsAfter = scopeChanged && scopeAfter === 'fleets' ? [] : patchSiteIds;
      const fleetIdsAfter = scopeChanged && scopeAfter === 'sites' ? [] : patchFleetIds;
      const fleetAccessChange = scopeChanged || fleetIdsAfter !== undefined;

      // The audit row of a site, fleet, scope or role change keeps the earlier
      // sites, fleets and permissions.
      const accessChange =
        body.roleId !== undefined || siteIdsAfter !== undefined || fleetAccessChange;
      let beforeAccess: { siteIds: string[]; fleetIds: string[]; permissions: string[] } | null =
        null;
      if (accessChange) {
        const beforeSites = await db
          .select({ siteId: userSiteAssignments.siteId })
          .from(userSiteAssignments)
          .where(eq(userSiteAssignments.userId, id));
        beforeAccess = {
          siteIds: beforeSites.map((a) => a.siteId),
          fleetIds: await fleetIdsOf(before),
          permissions: [],
        };
      }
      // The user as stored right before the write: an audit row never names a change of
      // somebody else as this one's.
      let replaced = before;

      // One transaction: the user row, its site assignments and its
      // permissions change together or not at all.
      const roleOrScopeChange =
        body.roleId !== undefined ||
        body.accessScope !== undefined ||
        body.hasAllSiteAccess !== undefined;
      let updated: Awaited<ReturnType<typeof updateUserRow>>;
      try {
        updated = await updateUserRow();
      } catch (err: unknown) {
        if (err instanceof FleetGoneError) {
          await reply.status(400).send(INVALID_FLEET_IDS_REPLY);
          return;
        }
        if (
          await sendLockedUserScopeRefusal(
            reply,
            err,
            body.roleId !== undefined ? 'roleId' : 'accessScope',
          )
        )
          return;
        throw err;
      }
      async function updateUserRow() {
        return db.transaction(async (tx) => {
          const [locked] = await tx
            .select(userSelect)
            .from(users)
            .where(eq(users.id, id))
            .for('update');
          if (locked == null) return null;
          replaced = locked;
          if (beforeAccess != null) {
            const stored = await tx
              .select({ permission: userPermissions.permission })
              .from(userPermissions)
              .where(eq(userPermissions.userId, id));
            beforeAccess.permissions = stored.map((r) => r.permission);
          }
          const [row] = await tx
            .update(users)
            .set(fields)
            .where(eq(users.id, id))
            .returning(userSelect);
          if (row == null) return null;

          // Reset and invite links already sent went to the old address.
          if (emailChanged) await revokeUserEmailLinks(id, tx);

          // A role, scope or fleet change ends the access tokens issued before.
          if (body.roleId !== undefined || fleetAccessChange) await bumpSessionVersion(id, tx);
          // In this transaction, so no renewal gets in after the version moved.
          if (body.roleId !== undefined) await revokeAllUserSessions(id, tx);

          // The user row is locked by the update above: the lists are what is stored now.
          if (siteIdsAfter !== undefined) {
            const stored = await siteIdsOf(id, tx);
            const next = patchSiteIds === siteIdsAfter ? siteEdit.onStored(stored) : siteIdsAfter;
            // Another person moved the user to fleets, or took the other sites.
            if (row.accessScope === 'fleets' && next.length > 0) {
              throw new LockedUserScopeError({ kind: 'role_scope', scope: 'fleets' });
            }
            if (actor.siteIds != null && next.length === 0) {
              throw new LockedUserScopeError({ kind: 'site_required' });
            }
            if (beforeAccess != null) beforeAccess.siteIds = stored;
            await tx.delete(userSiteAssignments).where(eq(userSiteAssignments.userId, id));
            if (next.length > 0) {
              await tx
                .insert(userSiteAssignments)
                .values(next.map((siteId) => ({ userId: id, siteId })));
            }
          }
          if (fleetIdsAfter !== undefined) {
            const stored = (
              await tx
                .select({ fleetId: userFleetAssignments.fleetId })
                .from(userFleetAssignments)
                .where(eq(userFleetAssignments.userId, id))
            ).map((r) => r.fleetId);
            const wanted =
              patchFleetIds === fleetIdsAfter ? fleetEdit.onStored(stored) : fleetIdsAfter;
            const there = await lockFleets(tx, [...new Set([...stored, ...wanted])]);
            // One the user had goes with its fleet; a new one was refused before, had it been gone.
            if (wanted.some((fleet) => !there.has(fleet) && !stored.includes(fleet))) {
              throw new FleetGoneError();
            }
            const next = wanted.filter((fleet) => there.has(fleet));
            if (row.accessScope === 'sites' && next.length > 0) {
              throw new LockedUserScopeError({ kind: 'role_scope', scope: 'sites' });
            }
            if (beforeAccess != null)
              beforeAccess.fleetIds = stored.filter((fleet) => there.has(fleet)).sort();
            await tx.delete(userFleetAssignments).where(eq(userFleetAssignments.userId, id));
            if (next.length > 0) {
              await tx
                .insert(userFleetAssignments)
                .values(next.map((fleetId) => ({ userId: id, fleetId })));
            }
          }

          // Reset permissions to the new role defaults when roleId changes
          if (body.roleId !== undefined) {
            await tx.delete(userPermissions).where(eq(userPermissions.userId, id));
            if (newRoleDefaults.length > 0) {
              await tx
                .insert(userPermissions)
                .values(newRoleDefaults.map((p) => ({ userId: id, permission: p })))
                .onConflictDoNothing();
            }
          }
          // The UPDATE above holds the row lock: decide on what commits.
          if (roleOrScopeChange) await assertLockedUserScope(tx, id);
          return row;
        });
      }

      if (updated == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      // An admin changed the address or number the user's sign-in links and codes go
      // to: tell the user at the previous one.
      if (emailChanged) {
        sendSecurityNotice({ userId: id }, 'security.EmailChanged', {}, request.log, {
          email: before.email,
        });
      }
      if (
        adminPhone !== undefined &&
        normalizedPhone(before.phone) !== normalizedPhone(adminPhone)
      ) {
        sendSecurityNotice(
          { userId: id },
          'security.PhoneChanged',
          { byAdmin: true, phoneRemoved: adminPhone == null },
          request.log,
          { phone: before.phone },
        );
      }

      // Invalidate site access cache (the access scope with it) when site
      // or fleet access fields change
      if (body.hasAllSiteAccess !== undefined || siteIdsAfter !== undefined || fleetAccessChange) {
        invalidateSiteAccessCache(id);
      }
      if (fleetAccessChange) {
        // The permission ceiling follows the scope; streams of the old scope end.
        invalidatePermissionCache(id);
        if (body.roleId === undefined) announceSessionChange(id);
      }

      // Deactivation: end every session, API key and emailed link at once
      // (user-status.service.ts), not after the cache window plus the JWT
      // lifetime. Run for every isActive: false, so a retry completes a
      // failed step.
      if (body.isActive === false) {
        await applyUserDeactivation(id, { log: request.log });
      } else if (body.isActive === true) {
        invalidateUserActiveCache(id);
      }

      if (body.roleId !== undefined) {
        invalidatePermissionCache(id);
        announceSessionChange(id);
      }
      // A withdrawn SSO link voids a bind still waiting on an MFA step (its pending
      // and enrollment tokens end with the session version).
      if (body.ssoLinkAllowed === false && before.ssoLinkAllowed) {
        await voidPendingSsoLink(id, request.log);
        await bumpSessionVersion(id);
        announceSessionChange(id);
      }
      if (roleGranted.length > 0 || toFinanceRole) {
        const variables = {
          targetEmail: updated.email,
          granted: [...(roleGranted.length > 0 ? roleGranted : newRoleDefaults)].sort().join(', '),
        };
        sendSecurityNotice({ userId: id }, 'security.PermissionsGranted', variables, request.log);
        sendSecurityNotice({ userId }, 'security.PermissionsGranted', variables, request.log);
      }

      // Re-fetch site and fleet assignments and permissions for the response
      const [assignments, permRows] = await Promise.all([
        db
          .select({ siteId: userSiteAssignments.siteId })
          .from(userSiteAssignments)
          .where(eq(userSiteAssignments.userId, id)),
        db
          .select({ permission: userPermissions.permission })
          .from(userPermissions)
          .where(eq(userPermissions.userId, id)),
      ]);
      const fleetIdsNow = await fleetIdsOf(updated);

      const auditActor = getAuditActor(request);
      let action: string = 'updated';
      if (body.roleId !== undefined && body.roleId !== replaced.roleId) {
        action = 'role_changed';
      } else if (
        body.hasAllSiteAccess !== undefined ||
        body.siteIds !== undefined ||
        fleetAccessChange
      ) {
        action = 'site_access_changed';
      } else if (
        body.ssoLinkAllowed !== undefined &&
        body.ssoLinkAllowed !== before.ssoLinkAllowed
      ) {
        action = 'sso_link_allowed';
      }
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: updated.id,
          entityIdSnapshot: updated.id,
          action,
          ...auditActor,
          // The sites, fleets and permissions only when this edit can change them, on both sides.
          before: { ...replaced, ...beforeAccess },
          after: {
            ...updated,
            ...(beforeAccess != null && {
              siteIds: assignments.map((a) => a.siteId),
              fleetIds: fleetIdsNow,
              permissions: permRows.map((r) => r.permission),
            }),
          },
        },
        db,
        request.log,
      );

      return {
        ...updated,
        siteIds: assignments.map((a) => a.siteId),
        fleetIds: fleetIdsNow,
        permissions: permRows.map((r) => r.permission),
      };
    },
  );

  app.post(
    '/users/:id/reset-password',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Reset a user password by admin',
        description:
          'Sets the password sent as a temporary password of another user, hashed with argon2, with mustResetPassword=true so the user changes it at the next sign-in. Ends every session and API key of the user. From a signed-in session it needs `proof` (400 VALIDATION_ERROR with proofKinds without it). Your own account answers 403 SELF_EDIT_FORBIDDEN: use POST /v1/users/me/change-password.',
        operationId: 'resetUserPassword',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        body: zodSchema(resetPasswordBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Weak password, or a missing or wrong proof',
            [ERROR_CODES.WEAK_PASSWORD, ...SESSION_PROOF_ERROR_CODES],
            { ...weakPasswordFields, ...sessionProofErrorFields },
          ),
          403: errorWith('Your own account', [ERROR_CODES.SELF_EDIT_FORBIDDEN]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
          409: errorWith('The user signs in with SSO', [ERROR_CODES.USER_SSO_MANAGED]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;
      const { password, proof } = request.body as z.infer<typeof resetPasswordBody>;

      // The own password changes only with the current one.
      if (id === (request.user as JwtPayload).userId) {
        await reply.status(403).send(SELF_RESET_FORBIDDEN);
        return;
      }

      const weakPassword = await validatePassword(password);
      if (weakPassword != null) {
        await reply.status(400).send(weakPassword);
        return;
      }

      if (!(await canAdministerUser(request, await getUserManagementActor(request), id))) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      if (await ssoManagedUser(id)) {
        await reply
          .status(409)
          .send({ error: 'The user signs in with SSO', code: 'USER_SSO_MANAGED' });
        return;
      }

      if (!(await requireSessionProof(request, reply, proof))) return;

      const passwordHash = await argon2.hash(password);

      const [updated] = await db
        .update(users)
        .set({
          passwordHash,
          mustResetPassword: true,
          failedLoginCount: 0,
          loginLockedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, id))
        .returning({ id: users.id });

      if (updated == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      // A reset by an admin ends every session and API key of the user, and
      // tells the user.
      await endUserSessions(updated.id, { apiKeys: true });
      sendPasswordChangedNotice(updated.id, request.log);

      const actor = getAuditActor(request);
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: updated.id,
          entityIdSnapshot: updated.id,
          action: 'password_reset',
          ...actor,
          notes: 'Password reset by admin',
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  app.post(
    '/users/me/change-password',
    {
      onRequest: [selfService()],
      // A stolen session must not brute-force the current password.
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['Users'],
        summary: 'Change the current user password',
        operationId: 'changePassword',
        security: [{ bearerAuth: [] }],
        body: zodSchema(changePasswordBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Weak password',
            [
              ERROR_CODES.WEAK_PASSWORD,
              ERROR_CODES.INVALID_PASSWORD,
              ERROR_CODES.PASSWORD_UNCHANGED,
            ],
            weakPasswordFields,
          ),
          403: errorWith('API keys cannot change the password', [ERROR_CODES.SESSION_REQUIRED]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as { userId: string; roleId: string };
      const { currentPassword, newPassword } = request.body as z.infer<typeof changePasswordBody>;

      const [user] = await db
        .select({
          id: users.id,
          roleId: users.roleId,
          passwordHash: users.passwordHash,
          authSource: users.authSource,
          loginLockedUntil: users.loginLockedUntil,
        })
        .from(users)
        .where(eq(users.id, userId));

      if (user == null) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      // An SSO account while SSO is enabled has no password to change: it
      // answers as for a wrong current password.
      const valid =
        !(await passwordAuthBlocked(user)) &&
        (await checkCurrentPassword(request, { userId }, user, currentPassword));
      if (!valid) {
        await reply
          .status(400)
          .send({ error: 'Current password is incorrect', code: 'INVALID_PASSWORD' });
        return;
      }

      if (newPassword === currentPassword) {
        await reply.status(400).send({
          error: 'The new password must differ from the current one',
          code: 'PASSWORD_UNCHANGED',
        });
        return;
      }

      const weakPassword = await validatePassword(newPassword);
      if (weakPassword != null) {
        await reply.status(400).send(weakPassword);
        return;
      }

      const passwordHash = await argon2.hash(newPassword);
      await db
        .update(users)
        .set({ passwordHash, mustResetPassword: false, updatedAt: new Date() })
        .where(eq(users.id, userId));

      // End every session (other devices included), keep the API keys (a
      // voluntary change), and give this browser a new session.
      const sessionVersion = (await endUserSessions(userId, { apiKeys: false })) ?? 0;
      await issueOperatorSession(app, request, reply, { ...user, sessionVersion });
      sendPasswordChangedNotice(userId, request.log);

      const actor = getAuditActor(request);
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: userId,
          entityIdSnapshot: userId,
          action: 'password_reset',
          ...actor,
          notes: 'User changed own password',
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  app.delete(
    '/users/:id',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Deactivate a user by ID',
        operationId: 'deleteUser',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        response: {
          204: { type: 'null' as const },
          403: errorWith('Self edit forbidden', [ERROR_CODES.SELF_EDIT_FORBIDDEN]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;
      const { userId: actorUserId } = request.user as JwtPayload;

      // Mirror the PATCH self-edit block: an admin shouldn't be able to
      // deactivate themselves and lock the system out (or at minimum lock
      // their own account).
      if (id === actorUserId) {
        await reply
          .status(403)
          .send({ error: 'Cannot deactivate your own account', code: 'SELF_EDIT_FORBIDDEN' });
        return;
      }

      const [user] = await db.select().from(users).where(eq(users.id, id));
      if (
        user == null ||
        !(await canAdministerUser(request, await getUserManagementActor(request), id))
      ) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      await db
        .update(users)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(users.id, id));

      await applyUserDeactivation(id, { log: request.log });

      const actor = getAuditActor(request);
      // A deleted user keeps no picture: the avatar and every stored object go.
      await purgeUserAvatarOnDelete(id, {
        actor,
        log: request.log,
        note: 'Avatar removed with the user',
      });
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: user.id,
          entityIdSnapshot: user.id,
          action: 'deleted',
          ...actor,
          before: user,
        },
        db,
        request.log,
      );

      await reply.status(204).send();
    },
  );

  app.post(
    '/users/:id/resend-invite',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Resend account setup invitation to a user',
        description:
          'Generates a fresh password reset token for another user and sends a new invitation email with the setup link to the stored address, and a security.PasswordResetByAdmin notice. Used to recover from expired or lost invitations. Optional JSON body `{ proof }`: from a signed-in session `proof` is required, a fresh proof of the account (a factor it holds, else its password; 400 VALIDATION_ERROR with proofKinds without it). Your own account answers 403 SELF_EDIT_FORBIDDEN.',
        operationId: 'resendUserInvite',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        response: {
          200: successResponse,
          400: errorWith(
            'A missing or wrong proof',
            SESSION_PROOF_ERROR_CODES,
            sessionProofErrorFields,
          ),
          403: errorWith('Account disabled, or your own account', [
            ERROR_CODES.ACCOUNT_DISABLED,
            ERROR_CODES.SELF_EDIT_FORBIDDEN,
          ]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
          409: errorWith('The user signs in with SSO', [ERROR_CODES.USER_SSO_MANAGED]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;
      // The body is optional (callers before v0.1.48 sent none): parsed here, not by the schema.
      const { proof } = parseZodRequest(resendInviteBody, request.body ?? {});

      if (id === (request.user as JwtPayload).userId) {
        await reply.status(403).send(SELF_RESET_FORBIDDEN);
        return;
      }

      const [user] = await db
        .select({
          id: users.id,
          email: users.email,
          phone: users.phone,
          firstName: users.firstName,
          lastName: users.lastName,
          isActive: users.isActive,
          language: users.language,
          accessScope: users.accessScope,
        })
        .from(users)
        .where(eq(users.id, id));

      if (
        user == null ||
        !(await canAdministerUser(request, await getUserManagementActor(request), id))
      ) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }
      if (!user.isActive) {
        // No point sending a setup email to an account that can't log in.
        await reply.status(403).send({ error: 'Account disabled', code: 'ACCOUNT_DISABLED' });
        return;
      }
      if (await ssoManagedUser(id)) {
        await reply
          .status(409)
          .send({ error: 'The user signs in with SSO', code: 'USER_SSO_MANAGED' });
        return;
      }

      if (!(await requireSessionProof(request, reply, proof))) return;

      await revokeUserEmailLinks(user.id);

      // Generate new 24-hour token
      const { raw: rawToken, hash: tokenHash } = generateUserToken();

      await db.insert(userTokens).values({
        userId: user.id,
        tokenHash,
        type: 'password_reset',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });

      const csmsUrl = apiConfig.CSMS_URL;
      const setPasswordUrl = `${csmsUrl}/reset-password?token=${rawToken}`;

      await sendOperatorInvite(user, setPasswordUrl).catch((err: unknown) => {
        request.log.warn({ err, userId: user.id }, 'Invitation email failed');
      });

      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: user.id,
          entityIdSnapshot: user.id,
          action: 'invite_resent',
          ...getAuditActor(request),
          after: { email: user.email },
        },
        db,
        request.log,
      );
      sendSecurityNotice({ userId: user.id }, 'security.PasswordResetByAdmin', {}, request.log);

      return { success: true };
    },
  );

  app.get(
    '/roles',
    {
      onRequest: [authorize('users:read')],
      schema: {
        tags: ['Users'],
        summary: 'List all available roles',
        description:
          'Every role, each with `assignable`: the fleet_manager role is not assignable while the Fleets feature is off.',
        operationId: 'listRoles',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(roleItem) },
      },
    },
    async () => {
      const [rows, fleetsOn] = await Promise.all([db.select().from(roles), isFleetEnabled()]);
      return rows.map((r) => ({
        ...r,
        assignable: fleetsOn || r.name !== FLEET_MANAGER_ROLE_NAME,
      }));
    },
  );

  // MFA verify endpoint
  const mfaVerifyBody = z.object({
    mfaToken: z.string().min(1).describe('Short-lived MFA pending JWT'),
    code: z
      .string()
      .min(6)
      .max(6)
      .optional()
      .describe('6-digit verification code; send either code or recoveryCode'),
    recoveryCode: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe('A single-use recovery code (xxxxx-xxxxx), instead of code'),
    challengeId: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Challenge ID for email/SMS codes'),
  });

  app.post(
    '/auth/mfa/verify',
    {
      schema: {
        tags: ['Users'],
        summary: 'Verify MFA code and complete login',
        description:
          'Validates the short-lived MFA pending JWT, verifies the supplied TOTP code or email/SMS challenge code (single-use, 5-minute TTL) or a single-use recovery code, and on success issues the real access JWT plus refresh token cookies. A recovery code works even when the method is switched off, uses the code up and returns recoveryCodesRemaining. A wrong code or recovery code counts toward the per-account backoff.',
        operationId: 'verifyMfa',
        security: [],
        body: zodSchema(mfaVerifyBody),
        response: {
          200: zodSchema(loginResponse),
          400: errorWith('Bad request', [
            ERROR_CODES.MFA_CHALLENGE_EXHAUSTED,
            ERROR_CODES.MFA_CODE_INVALID,
            ERROR_CODES.MFA_NOT_CONFIGURED,
            ERROR_CODES.MFA_TOKEN_INVALID,
            ERROR_CODES.TOTP_NOT_CONFIGURED,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          401: errorWith('Unauthorized', [ERROR_CODES.UNAUTHORIZED, ERROR_CODES.MFA_TOKEN_EXPIRED]),
          403: errorWith('Forbidden', [
            ERROR_CODES.ACCOUNT_DISABLED,
            ERROR_CODES.MFA_METHOD_DISABLED,
          ]),
          429: errorWith('Too many wrong codes', [ERROR_CODES.MFA_LOCKED]),
        },
      },
      config: {
        rateLimit: {
          max: apiConfig.AUTH_RATE_LIMIT_MAX,
          timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW,
        },
      },
    },
    async (request, reply) => {
      const { mfaToken, code, recoveryCode, challengeId } = request.body as z.infer<
        typeof mfaVerifyBody
      >;
      if ((code == null) === (recoveryCode == null)) {
        await reply
          .status(400)
          .send({ error: 'Send either code or recoveryCode', code: 'VALIDATION_ERROR' });
        return;
      }

      let payload: { userId?: unknown; roleId: string; mfaPending?: boolean };
      try {
        payload = app.jwt.verify(mfaToken);
      } catch (err) {
        request.log.debug({ err }, 'MFA token did not verify, refusing it');
        await reply
          .status(401)
          .send({ error: 'Invalid or expired MFA token', code: 'MFA_TOKEN_EXPIRED' });
        return;
      }

      // A driver's MFA-pending token shares the signing key: it carries no userId.
      if (payload.mfaPending !== true || typeof payload.userId !== 'string') {
        await reply.status(400).send({ error: 'Invalid MFA token', code: 'MFA_TOKEN_INVALID' });
        return;
      }

      const [user] = await db.select().from(users).where(eq(users.id, payload.userId));
      if (user != null && !mfaPendingTokenCurrent(payload, user.sessionVersion)) {
        await sendMfaTokenExpired(reply);
        return;
      }
      const factorCounts =
        user != null
          ? await mfaFactorCounts({ userId: user.id })
          : { recoveryCodesRemaining: 0, passkeyCount: 0 };
      // A code needs a primary method; a recovery code also serves a passkey-only account.
      const primaryMethod = user?.mfaEnabled === true ? user.mfaMethod : null;
      if (
        user == null ||
        !hasMfa({ ...user, ...factorCounts }) ||
        (code != null && primaryMethod == null)
      ) {
        await reply.status(400).send({ error: 'MFA not configured', code: 'MFA_NOT_CONFIGURED' });
        return;
      }
      if (!user.isActive) {
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: 'mfa',
          reason: 'inactive',
        });
        await reply.status(403).send({ error: 'Account disabled', code: 'ACCOUNT_DISABLED' });
        return;
      }

      const mfaReading = await readMfaConfig();
      const recoveryCodesBefore = factorCounts.recoveryCodesRemaining;
      const gate = mfaMethodGate({ ...user, ...factorCounts }, mfaReading);
      // A recovery code has no method switch: it works whatever the gate says.
      if (recoveryCode == null && gate === 'refused') {
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: 'mfa',
          reason: 'mfa_method_disabled',
        });
        await reply
          .status(403)
          .send({ error: 'MFA method is disabled', code: 'MFA_METHOD_DISABLED' });
        return;
      }

      if (recoveryCode == null && user.mfaMethod === 'totp' && user.totpSecretEnc == null) {
        await reply.status(400).send({ error: 'TOTP not set up', code: 'TOTP_NOT_CONFIGURED' });
        return;
      }

      // Per-account backoff after repeated wrong codes: the try is counted before the
      // check, in the UPDATE that checks the lock, so parallel guesses cannot pass it.
      const attempt = await takeSignInAttempt({ userId: user.id }, 'mfa');
      if (!attempt.granted) {
        const retryAfterSeconds = secondsUntil(attempt.lockedUntil ?? new Date());
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: 'mfa',
          reason: 'locked',
        });
        void reply.header('Retry-After', String(retryAfterSeconds));
        await reply.status(429).send({
          error: 'Too many wrong codes. Try again later.',
          code: 'MFA_LOCKED',
          retryAfterSeconds,
        });
        return;
      }

      let verified = false;
      let exhausted = false;
      let recoveryCodesRemaining: number | undefined;
      if (recoveryCode != null) {
        const result = await consumeRecoveryCode({ userId: user.id }, recoveryCode, {
          actor: accountAuditActor({ userId: user.id }),
          log: request.log,
        });
        verified = result.used;
        if (result.used) recoveryCodesRemaining = result.remaining;
      } else if (code == null) {
        verified = false;
      } else if (user.mfaMethod === 'totp' && user.totpSecretEnc != null) {
        const encKey = apiConfig.SETTINGS_ENCRYPTION_KEY;
        let step: number | null = null;
        try {
          const secret = decryptString(user.totpSecretEnc, encKey);
          step = matchTotpStep(secret, code);
        } catch (err: unknown) {
          // Stored TOTP secret cannot be decrypted (e.g. SETTINGS_ENCRYPTION_KEY
          // rotated, ciphertext corrupted). Surface as a clean MFA failure
          // rather than a 500, but log the underlying error for ops.
          request.log.warn({ err, userId: payload.userId }, 'TOTP secret decrypt failed');
        }
        // A code is accepted once (replay guard, sign-in-backoff.ts).
        if (step != null) verified = await acceptTotpStep({ userId: user.id }, step);
      } else if (challengeId != null) {
        // Tries are counted on the challenge row (MFA_CHALLENGE_MAX_ATTEMPTS),
        // shared by every API process, and the challenge is single use.
        const result = await verifyMfaChallenge(client, challengeId, code, {
          userId: user.id,
          method: user.mfaMethod ?? '',
          purpose: 'sign_in',
          destination: mfaCodeDestination(user.mfaMethod, user),
        });
        verified = result === 'verified';
        exhausted = result === 'exhausted';
      }

      if (!verified) {
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: user.id,
          action: 'login_failed',
          method: recoveryCode != null ? 'recovery_code' : 'mfa',
          reason: exhausted ? 'mfa_challenge_exhausted' : 'mfa_code_invalid',
        });
        await recordAttemptFailure(request, attempt);
        if (exhausted) {
          await reply.status(400).send({
            error: 'Too many failed attempts. Request a new code.',
            code: 'MFA_CHALLENGE_EXHAUSTED',
          });
          return;
        }
        await reply
          .status(400)
          .send({ error: 'Invalid verification code', code: 'MFA_CODE_INVALID' });
        return;
      }
      await clearSignInFailures({ userId: user.id }, 'mfa');

      const [role] = await db
        .select({ id: roles.id, name: roles.name })
        .from(roles)
        .where(eq(roles.id, user.roleId));

      // A switched-off method that was the only factor, or the last recovery code of such
      // an account, leaves no factor: the user proved the old one and now sets up another.
      const factorsAfter = {
        ...user,
        ...factorCounts,
        recoveryCodesRemaining: recoveryCodesRemaining ?? recoveryCodesBefore,
      };
      const enrollmentRequired = needsNewFactor(factorsAfter, mfaReading);
      const enrollment = enrollmentRequired
        ? operatorMfaEnrollment(app, user, mfaReading.config)
        : null;
      if (enrollment != null) {
        return {
          ...enrollment,
          ...(recoveryCodesRemaining != null ? { recoveryCodesRemaining } : {}),
        };
      }

      const token = await issueOperatorSession(app, request, reply, user);
      // An SSO sign-in that waited for this step binds its IdP subject now.
      await completePendingSsoLink(mfaToken, user.id, request.log);
      await rememberSignInDevice(request, reply, 'csms', { userId: user.id });
      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      await recordAuthAudit(request, {
        kind: 'user',
        accountId: user.id,
        action: 'login_succeeded',
        method: recoveryCode != null ? 'recovery_code' : 'mfa',
      });

      return {
        token,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          language: user.language,
          timezone: user.timezone,
          themePreference: user.themePreference,
          uiTheme: user.uiTheme,
          ...(await userAccessFields(user.id)),
        },
        role: role ? { id: role.id, name: role.name } : null,
        ...(recoveryCodesRemaining != null ? { recoveryCodesRemaining } : {}),
      };
    },
  );

  // MFA resend code
  const mfaResendBody = z.object({
    mfaToken: z.string().min(1),
  });

  app.post(
    '/auth/mfa/resend',
    {
      schema: {
        tags: ['Users'],
        summary: 'Resend MFA verification code',
        description:
          'Creates a new mfa_challenges row and dispatches a fresh 6-digit code via the email or SMS channel selected at login. Only applies to email/SMS methods (TOTP needs no resend). Returns 400 if the MFA pending JWT has expired.',
        operationId: 'resendMfa',
        security: [],
        body: zodSchema(mfaResendBody),
        response: {
          200: itemResponse(
            z
              .object({
                challengeId: z
                  .number()
                  .int()
                  .min(1)
                  .describe('Identifier of the new MFA challenge that was created'),
              })
              .loose(),
          ),
          400: errorWith('Bad request', [
            ERROR_CODES.MFA_NOT_CONFIGURED,
            ERROR_CODES.MFA_TOKEN_INVALID,
            ERROR_CODES.MFA_TOTP_NO_RESEND,
          ]),
          401: errorWith('Unauthorized', [ERROR_CODES.UNAUTHORIZED, ERROR_CODES.MFA_TOKEN_EXPIRED]),
          403: errorWith('Forbidden', [
            ERROR_CODES.ACCOUNT_DISABLED,
            ERROR_CODES.MFA_METHOD_DISABLED,
          ]),
          429: errorWith('Too many codes sent', [ERROR_CODES.MFA_RESEND_LIMITED]),
        },
      },
      config: {
        rateLimit: {
          max: apiConfig.AUTH_RATE_LIMIT_MAX,
          timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW,
        },
      },
    },
    async (request, reply) => {
      const { mfaToken } = request.body as z.infer<typeof mfaResendBody>;

      let payload: { userId?: unknown; roleId: string; mfaPending?: boolean };
      try {
        payload = app.jwt.verify(mfaToken);
      } catch (err) {
        request.log.debug({ err }, 'MFA token did not verify, refusing it');
        await reply
          .status(401)
          .send({ error: 'Invalid or expired MFA token', code: 'MFA_TOKEN_EXPIRED' });
        return;
      }

      // A driver's MFA-pending token shares the signing key: it carries no userId.
      if (payload.mfaPending !== true || typeof payload.userId !== 'string') {
        await reply.status(400).send({ error: 'Invalid MFA token', code: 'MFA_TOKEN_INVALID' });
        return;
      }

      const [user] = await db.select().from(users).where(eq(users.id, payload.userId));
      if (user != null && !mfaPendingTokenCurrent(payload, user.sessionVersion)) {
        await sendMfaTokenExpired(reply);
        return;
      }
      if (user == null || !user.mfaEnabled || user.mfaMethod == null) {
        await reply.status(400).send({ error: 'MFA not configured', code: 'MFA_NOT_CONFIGURED' });
        return;
      }

      if (!user.isActive) {
        await reply.status(403).send({ error: 'Account disabled', code: 'ACCOUNT_DISABLED' });
        return;
      }

      if (user.mfaMethod === 'totp') {
        await reply
          .status(400)
          .send({ error: 'Cannot resend TOTP codes', code: 'MFA_TOTP_NO_RESEND' });
        return;
      }

      if (
        mfaMethodGate(
          { ...user, ...(await mfaFactorCounts({ userId: user.id })) },
          await readMfaConfig(),
        ) === 'refused'
      ) {
        await reply
          .status(403)
          .send({ error: 'MFA method is disabled', code: 'MFA_METHOD_DISABLED' });
        return;
      }

      // A cap on the codes sent to one user, counted from the challenge rows
      // under a per-account lock so every process sees the same count.
      const challenge = await createAccountMfaChallenge({ userId: user.id }, user.mfaMethod, {
        purpose: 'sign_in',
        destination: mfaCodeDestination(user.mfaMethod, user),
        destinationProven: true,
      });
      if (isMfaChallengeLimited(challenge)) {
        await sendMfaResendLimited(reply, challenge.retryAfterSeconds);
        return;
      }

      await dispatchSystemNotification(
        client,
        'mfa.VerificationCode',
        mfaCodeRecipient(user.mfaMethod, user),
        { code: challenge.code },
        TEMPLATES_DIR,
      );

      return { challengeId: challenge.challengeId };
    },
  );

  // Admin MFA reset: for a user who lost the authenticator or phone. The
  // user signs in with the password alone and can set MFA up again.
  app.post(
    '/users/:id/unlock',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Lift the sign-in lock of a user',
        description:
          'Resets the failed sign-in counts of the user and the lock they set (signInLockedUntil of GET /v1/users/{id}), and writes an account_unlocked audit row. Requires users:write and every permission of the target user. Optional JSON body `{ proof }`: from a signed-in session `proof` is required, a fresh proof of the account (a factor it holds, else its password; 400 VALIDATION_ERROR with proofKinds without it); an API key sends none.',
        operationId: 'unlockUser',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        response: {
          200: successResponse,
          400: errorWith(
            'A missing or wrong proof',
            SESSION_PROOF_ERROR_CODES,
            sessionProofErrorFields,
          ),
          403: errorWith('Self edit forbidden', [ERROR_CODES.SELF_EDIT_FORBIDDEN]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;
      const { userId: actorUserId } = request.user as JwtPayload;
      // Optional JSON body { proof }: an API key sends none (parsed here, not by the schema).
      const { proof } = parseZodRequest(proofOnlyBody, request.body ?? {});
      // A stolen session must not lift the lock on guesses of its own account's password.
      if (id === actorUserId) {
        await reply.status(403).send({
          error: 'Another administrator unlocks your account',
          code: 'SELF_EDIT_FORBIDDEN',
        });
        return;
      }
      const [before] = await db
        .select({
          loginLockedUntil: users.loginLockedUntil,
          mfaLockedUntil: users.mfaLockedUntil,
        })
        .from(users)
        .where(eq(users.id, id));
      if (
        before == null ||
        !(await canAdministerUser(request, await getUserManagementActor(request), id))
      ) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }
      // A stolen admin session must not lift the lock again and again to go on guessing.
      if (!(await requireSessionProof(request, reply, proof))) return;
      await clearSignInFailures({ userId: id }, 'password');
      await clearSignInFailures({ userId: id }, 'mfa');
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'account_unlocked',
          ...getAuditActor(request),
          before: {
            lockedUntil: lockedUntil([before.loginLockedUntil, before.mfaLockedUntil]),
          },
          after: { lockedUntil: null },
        },
        db,
        request.log,
      );
      return { success: true };
    },
  );

  app.post(
    '/users/:id/mfa/reset',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Turn off the MFA of a user',
        description:
          'Clears the MFA method, TOTP secret, recovery codes and passkeys of the user, ends every session of the user (API keys stay) and writes an mfa_reset audit row. For a user who lost the second factor. Requires users:write and every permission of the target user. Optional JSON body `{ proof }`: from a signed-in session `proof` is required, a fresh proof of the account (a factor it holds, else its password; 400 VALIDATION_ERROR with proofKinds without it); an API key sends none. Never available to the AI assistant or MCP.',
        operationId: 'resetUserMfa',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        response: {
          200: successResponse,
          400: errorWith(
            'A missing or wrong proof',
            SESSION_PROOF_ERROR_CODES,
            sessionProofErrorFields,
          ),
          403: errorWith('Self edit forbidden', [ERROR_CODES.SELF_EDIT_FORBIDDEN]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;
      const { userId: actorUserId } = request.user as JwtPayload;
      // Optional JSON body { proof }: an API key sends none (parsed here, not by the schema).
      const { proof } = parseZodRequest(proofOnlyBody, request.body ?? {});

      // An operator changes its own MFA on its profile, with its password.
      if (id === actorUserId) {
        await reply
          .status(403)
          .send({ error: 'Use your profile to change your MFA', code: 'SELF_EDIT_FORBIDDEN' });
        return;
      }

      const [before] = await db
        .select({ id: users.id, mfaEnabled: users.mfaEnabled, mfaMethod: users.mfaMethod })
        .from(users)
        .where(eq(users.id, id));
      if (
        before == null ||
        !(await canAdministerUser(request, await getUserManagementActor(request), id))
      ) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }
      // A stolen admin session must not strip other admins' second factor.
      if (!(await requireSessionProof(request, reply, proof))) return;
      const beforeCounts = await mfaFactorCounts({ userId: id });

      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            mfaEnabled: false,
            mfaMethod: null,
            totpSecretEnc: null,
            totpLastStep: null,
            mfaFailedCount: 0,
            mfaLockedUntil: null,
            updatedAt: new Date(),
          })
          .where(eq(users.id, id));
        await deleteRecoveryCodes({ userId: id }, tx);
        await deleteWebauthnCredentials({ userId: id }, tx);
      });
      await endUserSessions(id, { apiKeys: false });
      if (before.mfaEnabled || beforeCounts.passkeyCount > 0) {
        sendSecurityNotice(
          { userId: id },
          'security.FactorRemoved',
          { mfaTurnedOff: true, byAdmin: true },
          request.log,
          { textAccountPhone: before.mfaEnabled && before.mfaMethod === 'sms' },
        );
      }

      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'mfa_reset',
          ...getAuditActor(request),
          before: { mfaEnabled: before.mfaEnabled, mfaMethod: before.mfaMethod },
          after: { mfaEnabled: false, mfaMethod: null },
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // MFA profile setup endpoints

  const mfaStatusResponse = z
    .object({
      mfaEnabled: z.boolean().describe('Whether MFA is enabled for the user'),
      mfaMethod: z.string().nullable().describe('Currently enrolled MFA method (email, sms, totp)'),
      availableMethods: z
        .array(z.string())
        .describe('MFA methods the system has enabled and the user may enroll in'),
      recoveryCodesRemaining: z
        .number()
        .int()
        .describe('Unused recovery codes of the user (0 without MFA)'),
      recoveryCodesUsedUp: z
        .boolean()
        .describe(
          'True when the user used every recovery code it was given (time to generate new ones); false when there are codes left or there never were any',
        ),
      requiredByPolicy: z
        .boolean()
        .describe(
          'True when required MFA (Settings > Security > Two-Factor Authentication) covers the user role: MFA cannot be turned off',
        ),
      passkeyCount: z
        .number()
        .int()
        .describe('Passkeys and security keys the user registered (GET /v1/users/me/webauthn)'),
      webauthnEnabled: z
        .boolean()
        .describe(
          'Whether passkeys and security keys can be registered and used as a second factor',
        ),
      passkeyLoginEnabled: z
        .boolean()
        .describe(
          'Whether a passkey can sign in without a password (Settings > Security > Two-Factor Authentication)',
        ),
      factorProofKinds: z
        .array(z.enum(FACTOR_PROOF_KINDS))
        .describe(
          'Proofs that adding a factor (passkey registration, MFA confirm) accepts with a session: the factors of the account, else password, else sso; empty for an account with none of them, which cannot add a factor',
        ),
      lastFactorIsPasskey: z
        .boolean()
        .describe(
          'True when the only factor is one passkey (no email, SMS or TOTP method): removing it turns MFA off and needs a proof (lastFactorProofKinds)',
        ),
      lastFactorProofKinds: z
        .array(z.enum(FACTOR_PROOF_KINDS))
        .describe(
          'Proofs that removing a factor (DELETE /v1/users/me/webauthn/:id) or turning MFA off (DELETE /v1/users/me/mfa) accepts: the factor kinds of factorProofKinds plus recovery_code while recovery codes remain; never password while the account holds a factor',
        ),
      ssoProofUntil: z
        .string()
        .nullable()
        .describe(
          'Until when this session can send the sso proof (ISO 8601): 10 minutes after its SSO sign-in; null without a recent SSO sign-in',
        ),
    })
    .loose();

  app.get(
    '/users/me/mfa',
    {
      onRequest: [selfService()],
      schema: {
        tags: ['Users'],
        summary: 'Get current MFA status',
        operationId: 'getMfaStatus',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(mfaStatusResponse),
          403: errorWith('API key', [ERROR_CODES.SESSION_REQUIRED]),
        },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string; roleId: string };
      const [user] = await db
        .select({
          roleId: users.roleId,
          mfaEnabled: users.mfaEnabled,
          mfaMethod: users.mfaMethod,
          email: users.email,
          phone: users.phone,
        })
        .from(users)
        .where(eq(users.id, userId));

      const mfaConfig = await getMfaConfig();
      // SMS codes need a phone number on the profile.
      const availableMethods = availableMfaMethods(mfaConfig, {
        email: user?.email ?? null,
        phone: user?.phone ?? null,
      });

      const counts = await mfaFactorCounts({ userId });
      const withMfa = user != null && hasMfa({ ...user, passkeyCount: counts.passkeyCount });
      const proofAccount = await proofAccountOf({ userId });
      return {
        mfaEnabled: user?.mfaEnabled ?? false,
        mfaMethod: user?.mfaMethod ?? null,
        availableMethods,
        recoveryCodesRemaining: withMfa ? counts.recoveryCodesRemaining : 0,
        recoveryCodesUsedUp: withMfa ? await recoveryCodesUsedUp({ userId }) : false,
        passkeyCount: counts.passkeyCount,
        webauthnEnabled: mfaConfig.webauthnEnabled,
        passkeyLoginEnabled: mfaConfig.passkeyLoginEnabled,
        factorProofKinds: proofAccount != null ? factorProofKindsOf(proofAccount) : [],
        // The rule of the removal service: no primary method and one passkey.
        lastFactorIsPasskey:
          user != null && !(user.mfaEnabled && user.mfaMethod != null) && counts.passkeyCount === 1,
        lastFactorProofKinds: proofAccount != null ? lastFactorProofKindsOf(proofAccount) : [],
        ssoProofUntil: ssoProofUntil(request)?.toISOString() ?? null,
        // Unreadable settings count as required: turning MFA off is refused then too.
        requiredByPolicy:
          user != null ? (await mfaPolicyForRole(user.roleId)) !== 'not_required' : false,
      };
    },
  );

  const mfaSetupBody = z.object({
    method: z.enum(['email', 'totp', 'sms']).describe('MFA method to set up'),
    proof: factorProof
      .optional()
      .describe(
        'Checked here only when its kind is password, so a wrong password shows before the setup starts. POST /v1/users/me/mfa/confirm needs the proof again',
      ),
  });

  const mfaSetupResponse = z
    .object({
      qrDataUri: z.string().optional().describe('Data URI of the TOTP QR code (TOTP setup only)'),
      secret: z
        .string()
        .optional()
        .describe('TOTP shared secret in case the user cannot scan the QR code'),
      challengeId: z
        .number()
        .optional()
        .describe('Identifier of the email/SMS verification challenge'),
      sentTo: z
        .string()
        .optional()
        .describe('Where the code went, masked, such as a***@example.com'),
    })
    .loose();

  app.post(
    '/users/me/mfa/setup',
    {
      onRequest: [selfServiceOrMfaEnrollment()],
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['Users'],
        summary: 'Start MFA setup',
        description:
          'Begins MFA enrollment for the requested method. For TOTP, returns the new secret and otpauth URI plus a QR code data URL. For email/SMS, dispatches a verification code to the user contact and returns a challengeId. Setup is not active until confirmed via the confirm endpoint, which takes the fresh proof of the account when called with a session. An account with a primary method answers 409 MFA_ALREADY_ENABLED; an account with passkeys only may add one. Takes a session, or the enrollmentToken of a sign-in that answered mfaEnrollmentRequired.',
        operationId: 'setupMfa',
        security: [{ bearerAuth: [] }],
        body: zodSchema(mfaSetupBody),
        response: {
          200: itemResponse(mfaSetupResponse),
          400: errorWith('User not found or no phone for SMS codes', [
            ERROR_CODES.USER_NOT_FOUND,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          401: errorWith('Unauthorized', [
            ERROR_CODES.UNAUTHORIZED,
            ERROR_CODES.ACCOUNT_DEACTIVATED,
          ]),
          403: errorWith('MFA method disabled', [ERROR_CODES.MFA_METHOD_DISABLED]),
          409: errorWith('MFA is already enabled', [ERROR_CODES.MFA_ALREADY_ENABLED]),
          429: errorWith('Too many codes sent', [ERROR_CODES.MFA_RESEND_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as { userId: string; roleId: string };
      const { method, proof } = request.body as z.infer<typeof mfaSetupBody>;
      const enrolling = isMfaEnrollmentRequest(request);

      const mfaConfig = await getMfaConfig();
      const methodEnabled =
        (method === 'email' && mfaConfig.emailEnabled) ||
        (method === 'totp' && mfaConfig.totpEnabled) ||
        (method === 'sms' && mfaConfig.smsEnabled);
      if (!methodEnabled) {
        await reply
          .status(403)
          .send({ error: 'MFA method is disabled', code: 'MFA_METHOD_DISABLED' });
        return;
      }

      const [user] = await db
        .select({
          email: users.email,
          phone: users.phone,
          firstName: users.firstName,
          language: users.language,
          mfaEnabled: users.mfaEnabled,
        })
        .from(users)
        .where(eq(users.id, userId));
      if (user == null) {
        await reply.status(400).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      // Block re-setup when MFA is already enabled. Overwriting
      // `totpSecretEnc` here without a follow-up confirm would replace the
      // live secret the operator's authenticator app still trusts, locking
      // them out at next login. Force the password-gated disable flow
      // first. Mirrors the same guard on the portal driver endpoint. An
      // enrollment token is accepted only while the account has no usable
      // factor (a method switched off), so its old secret is no longer trusted.
      if (user.mfaEnabled && !enrolling) {
        await reply
          .status(409)
          .send({ error: 'MFA is already enabled', code: 'MFA_ALREADY_ENABLED' });
        return;
      }
      if (!enrolling && proof?.kind === 'password') {
        const refused = await checkFactorProof(request, { userId }, proof);
        if (refused != null) {
          await sendFactorProofRefusal(reply, refused);
          return;
        }
      }

      // A code sent to nothing would leave the user unable to confirm.
      if (!hasMfaContact(method, user)) {
        await reply.status(400).send({
          error: 'Add a phone number to your profile before you turn on SMS codes',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      if (method === 'totp') {
        const secret = generateTotpSecret();
        const uri = generateTotpUri(secret, user.email, 'EVtivity CSMS');
        const qrDataUri = await QRCode.toDataURL(uri);

        // Store secret temporarily encrypted
        const encKey = apiConfig.SETTINGS_ENCRYPTION_KEY;
        const encSecret = encryptString(secret, encKey);
        await db
          .update(users)
          .set({ totpSecretEnc: encSecret, updatedAt: new Date() })
          .where(eq(users.id, userId));

        return { qrDataUri, secret };
      }

      // Email or SMS: send verification code, under the resend cap. An SMS code goes
      // to a number the user has not proven yet: the code is bound to it and every
      // account's codes to that number count toward its cap.
      const challenge = await createAccountMfaChallenge({ userId }, method, {
        purpose: 'setup',
        destination: mfaCodeDestination(method, user),
      });
      if (isMfaChallengeLimited(challenge)) {
        await sendMfaResendLimited(reply, challenge.retryAfterSeconds);
        return;
      }

      await dispatchSystemNotification(
        client,
        'mfa.VerificationCode',
        mfaCodeRecipient(method, user),
        { code: challenge.code },
        TEMPLATES_DIR,
      );

      return { challengeId: challenge.challengeId, sentTo: maskedMfaContact(method, user) };
    },
  );

  const mfaConfirmBody = z.object({
    method: z.enum(['email', 'totp', 'sms']).describe('The method being set up'),
    code: z.string().min(6).max(6).describe('The six-digit code of the method'),
    challengeId: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .describe('The challenge of an emailed or texted code'),
    proof: factorProof
      .optional()
      .describe(
        'With a session: fresh proof of the account (its current factor, else its password). Not needed with the enrollmentToken',
      ),
  });

  const mfaConfirmResponse = z
    .object({
      success: z.literal(true).describe('MFA is on'),
      recoveryCodes: z
        .array(z.string())
        .optional()
        .describe(
          'Ten single-use recovery codes (xxxxx-xxxxx), returned this once; absent when the account already has codes (a passkey-only account), which stay valid',
        ),
      token: z.string().optional().describe('Access JWT of the new session, also set as a cookie'),
      user: z
        .object({
          id: z.string().describe('User identifier'),
          email: z.string().describe('Email address'),
          firstName: z.string().nullable().describe('First name'),
          lastName: z.string().nullable().describe('Last name'),
          language: z.string().describe('Preferred UI language code'),
          timezone: z.string().optional().describe('IANA timezone identifier'),
        })
        .loose()
        .optional()
        .describe('With an enrollmentToken: the user now signed in'),
      role: z
        .object({
          id: z.string().describe('Role identifier'),
          name: z.string().describe('Role display name'),
        })
        .loose()
        .nullable()
        .optional()
        .describe('With an enrollmentToken: the role of the user now signed in'),
    })
    .loose();

  app.post(
    '/users/me/mfa/confirm',
    {
      onRequest: [selfServiceOrMfaEnrollment()],
      schema: {
        tags: ['Users'],
        summary: 'Confirm MFA setup with verification code',
        description:
          'Verifies the supplied code against the in-flight MFA setup (TOTP secret or email/SMS challenge). With a session it first needs a fresh proof of the account in proof: its current factor when it has one (a passkey, see POST /v1/users/me/mfa/factor-proof), else its password, else a fresh SSO sign-in (sso); an account with none of them is refused, and a missing or wrong kind of proof answers 400 VALIDATION_ERROR with the accepted proofKinds. On success, persists the secret (encrypted for TOTP), flips mfaEnabled=true on the user and returns ten single-use recovery codes, shown this once; an account that already has recovery codes keeps them and gets none. Returns 400 if the code is invalid or the setup has expired. With the enrollmentToken of a sign-in that answered mfaEnrollmentRequired, it also signs the user in (session cookies, token, user and role) and the token stops working.',
        operationId: 'confirmMfa',
        security: [{ bearerAuth: [] }],
        body: zodSchema(mfaConfirmBody),
        response: {
          200: itemResponse(mfaConfirmResponse),
          400: errorWith(
            'Bad request, or the proof is missing or wrong',
            [
              ERROR_CODES.INVALID_PASSWORD,
              ERROR_CODES.MFA_CHALLENGE_EXHAUSTED,
              ERROR_CODES.MFA_CODE_INVALID,
              ERROR_CODES.TOTP_NOT_CONFIGURED,
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.WEBAUTHN_CHALLENGE_EXPIRED,
              ERROR_CODES.WEBAUTHN_VERIFICATION_FAILED,
            ],
            {
              proofKinds: z
                .array(z.enum(FACTOR_PROOF_KINDS))
                .optional()
                .describe(
                  'VALIDATION_ERROR of a missing or wrong proof: the proof kinds the account accepts',
                ),
            },
          ),
          401: errorWith('Unauthorized', [
            ERROR_CODES.UNAUTHORIZED,
            ERROR_CODES.ACCOUNT_DEACTIVATED,
          ]),
          403: errorWith('MFA method disabled', [ERROR_CODES.MFA_METHOD_DISABLED]),
          409: errorWith('MFA is already enabled', [ERROR_CODES.MFA_ALREADY_ENABLED]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as { userId: string; roleId: string };
      const { method, code, challengeId, proof } = request.body as z.infer<typeof mfaConfirmBody>;
      const enrolling = isMfaEnrollmentRequest(request);

      const mfaConfig = await getMfaConfig();
      const methodEnabled =
        (method === 'email' && mfaConfig.emailEnabled) ||
        (method === 'totp' && mfaConfig.totpEnabled) ||
        (method === 'sms' && mfaConfig.smsEnabled);
      if (!methodEnabled) {
        await reply
          .status(403)
          .send({ error: 'MFA method is disabled', code: 'MFA_METHOD_DISABLED' });
        return;
      }

      const [user] = await db
        .select({
          totpSecretEnc: users.totpSecretEnc,
          mfaEnabled: users.mfaEnabled,
          phone: users.phone,
        })
        .from(users)
        .where(eq(users.id, userId));
      // Switching the method of an active MFA goes through the password-gated
      // disable and a new setup, like the setup step itself. An enrollment
      // token replaces a switched-off method that was the only factor.
      if (user?.mfaEnabled === true && !enrolling) {
        await reply
          .status(409)
          .send({ error: 'MFA is already enabled', code: 'MFA_ALREADY_ENABLED' });
        return;
      }

      // A stolen session cannot add a factor: it must prove the account first.
      if (!enrolling) {
        const refused = await checkFactorProof(request, { userId }, proof);
        if (refused != null) {
          await sendFactorProofRefusal(reply, refused);
          return;
        }
      }

      let verified = false;
      let totpStep: number | null = null;
      if (method === 'totp') {
        if (user?.totpSecretEnc == null) {
          await reply.status(400).send({ error: 'TOTP not set up', code: 'TOTP_NOT_CONFIGURED' });
          return;
        }
        const encKey = apiConfig.SETTINGS_ENCRYPTION_KEY;
        try {
          const secret = decryptString(user.totpSecretEnc, encKey);
          totpStep = matchTotpStep(secret, code);
          verified = totpStep != null;
        } catch (err: unknown) {
          // Stored TOTP secret cannot be decrypted (e.g. SETTINGS_ENCRYPTION_KEY
          // rotated, ciphertext corrupted). Surface as a clean MFA failure
          // rather than a 500, but log the underlying error for ops.
          request.log.warn({ err, userId }, 'TOTP secret decrypt failed');
          verified = false;
        }
      } else if (challengeId != null) {
        // The code must have been sent for the method being confirmed, and an SMS
        // code to the number the user has now.
        verified =
          (await verifyMfaChallenge(client, challengeId, code, {
            userId,
            method,
            purpose: 'setup',
            destination: mfaCodeDestination(method, { phone: user?.phone ?? null }),
          })) === 'verified';
      }

      if (!verified) {
        await reply
          .status(400)
          .send({ error: 'Invalid verification code', code: 'MFA_CODE_INVALID' });
        return;
      }

      // The confirming TOTP code cannot be replayed at the next sign-in. With
      // an enrollment token the same UPDATE raises the session version only
      // while it is still the token's, so of two parallel confirms one wins
      // and the new version ends the token.
      const enrollmentVersion = enrolling ? (request.user as { sv?: unknown }).sv : undefined;
      const enabled = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(users)
          .set({
            mfaEnabled: true,
            mfaMethod: method,
            totpLastStep: totpStep,
            mfaFailedCount: 0,
            mfaLockedUntil: null,
            updatedAt: new Date(),
            ...(enrolling ? { sessionVersion: sql`${users.sessionVersion} + 1` } : {}),
          })
          .where(
            enrolling
              ? and(
                  eq(users.id, userId),
                  eq(
                    users.sessionVersion,
                    typeof enrollmentVersion === 'number' ? enrollmentVersion : 0,
                  ),
                )
              : eq(users.id, userId),
          )
          .returning({ sessionVersion: users.sessionVersion });
        // With the version, so no renewal gets in between.
        if (enrolling && row != null) await revokeAllUserSessions(userId, tx);
        return row;
      });

      // End every other session (session version and refresh tokens) and
      // give this browser a new one; API keys stay.
      let sessionVersion: number;
      if (enrolling) {
        // Another confirm with the same token won: it already issued the session.
        if (enabled == null) {
          await reply.status(401).send({ error: 'Session ended', code: 'UNAUTHORIZED' });
          return;
        }
        announceSessionChange(userId);
        sessionVersion = enabled.sessionVersion;
      } else {
        sessionVersion = (await endUserSessions(userId, { apiKeys: false })) ?? 0;
      }
      const token = await issueOperatorSession(app, request, reply, {
        id: userId,
        roleId: (request.user as JwtPayload).roleId,
        sessionVersion,
      });
      // An SSO sign-in sent to required MFA setup binds its IdP subject now.
      if (enrolling) await completePendingSsoLink(bearerToken(request), userId, request.log);

      const actor = getAuditActor(request);
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: userId,
          entityIdSnapshot: userId,
          action: 'mfa_enabled',
          ...actor,
          after: { mfaMethod: method },
        },
        db,
        request.log,
      );
      // A passkey-only account already had MFA: the method is an added factor.
      const passkeysBefore = await countWebauthnCredentials({ userId });
      sendSecurityNotice(
        { userId },
        'security.FactorAdded',
        { mfaTurnedOn: passkeysBefore === 0, ...factorFlags(method) },
        request.log,
      );

      // An account with passkeys already holds recovery codes: they stay valid.
      const recoveryCodes =
        (await countRecoveryCodes({ userId })) > 0
          ? undefined
          : await issueRecoveryCodes({ userId }, 'generated', { actor, log: request.log });
      if (!enrolling) {
        return { success: true as const, ...(recoveryCodes != null ? { recoveryCodes } : {}) };
      }

      // The enrollment finishes the sign-in that required it.
      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
      await recordAuthAudit(request, {
        kind: 'user',
        accountId: userId,
        action: 'login_succeeded',
        method: 'mfa_enrollment',
      });
      const [signedIn] = await db
        .select({
          id: users.id,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          language: users.language,
          timezone: users.timezone,
          themePreference: users.themePreference,
          uiTheme: users.uiTheme,
          roleId: roles.id,
          roleName: roles.name,
        })
        .from(users)
        .leftJoin(roles, eq(roles.id, users.roleId))
        .where(eq(users.id, userId));
      return {
        success: true as const,
        ...(recoveryCodes != null ? { recoveryCodes } : {}),
        token,
        ...(signedIn != null
          ? {
              user: {
                id: signedIn.id,
                email: signedIn.email,
                firstName: signedIn.firstName,
                lastName: signedIn.lastName,
                language: signedIn.language,
                timezone: signedIn.timezone,
                themePreference: signedIn.themePreference,
                uiTheme: signedIn.uiTheme,
                ...(await userAccessFields(signedIn.id)),
              },
              role:
                signedIn.roleId != null && signedIn.roleName != null
                  ? { id: signedIn.roleId, name: signedIn.roleName }
                  : null,
            }
          : {}),
      };
    },
  );

  const mfaDisableBody = z.object({
    proof: factorProof
      .optional()
      .describe(
        'Fresh proof of a factor the account holds (TOTP, an emailed or texted code, a passkey) or one of its recovery codes: the kinds GET /v1/users/me/mfa lists in lastFactorProofKinds. The password alone is not enough while the account holds a factor',
      ),
  });

  app.delete(
    '/users/me/mfa',
    {
      onRequest: [selfService()],
      // Throttle so a stolen session cookie can't be used to guess the proof.
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['Users'],
        summary: 'Disable MFA',
        description:
          'Requires a fresh proof of a factor the account holds or a recovery code (proof, kinds in lastFactorProofKinds of GET /v1/users/me/mfa), then clears mfaEnabled, mfaMethod, the encrypted TOTP secret, the recovery codes and the passkeys and security keys. The next login will skip the MFA challenge. The password alone is not accepted while the account holds a factor. Returns 400 VALIDATION_ERROR with proofKinds for a missing proof, MFA_CODE_INVALID or MFA_CHALLENGE_EXHAUSTED for a wrong code, WEBAUTHN_CHALLENGE_EXPIRED or WEBAUTHN_VERIFICATION_FAILED for a passkey, 409 MFA_REQUIRED_BY_POLICY while required MFA (Settings > Security > Two-Factor Authentication) covers the user role, and 503 MFA_POLICY_UNAVAILABLE when the MFA settings cannot be read.',
        operationId: 'disableMfa',
        security: [{ bearerAuth: [] }],
        body: zodSchema(mfaDisableBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Bad request',
            [
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.INVALID_PASSWORD,
              ERROR_CODES.MFA_CODE_INVALID,
              ERROR_CODES.MFA_CHALLENGE_EXHAUSTED,
              ERROR_CODES.WEBAUTHN_CHALLENGE_EXPIRED,
              ERROR_CODES.WEBAUTHN_VERIFICATION_FAILED,
              ERROR_CODES.USER_NOT_FOUND,
            ],
            {
              proofKinds: z
                .array(z.enum(FACTOR_PROOF_KINDS))
                .optional()
                .describe(
                  'VALIDATION_ERROR of a missing or wrong proof: the proof kinds the account accepts',
                ),
            },
          ),
          409: errorWith('Required MFA covers the user', [ERROR_CODES.MFA_REQUIRED_BY_POLICY]),
          503: errorWith('MFA settings unavailable', [ERROR_CODES.MFA_POLICY_UNAVAILABLE]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as { userId: string; roleId: string };
      const { proof } = request.body as z.infer<typeof mfaDisableBody>;

      const [user] = await db
        .select({
          roleId: users.roleId,
          mfaEnabled: users.mfaEnabled,
          mfaMethod: users.mfaMethod,
        })
        .from(users)
        .where(eq(users.id, userId));

      if (user == null) {
        await reply.status(400).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      // Required MFA keeps MFA on; an admin MFA reset is the way to change the method.
      const policy = await mfaPolicyForRole(user.roleId);
      if (policy === 'unavailable') {
        await sendMfaPolicyUnavailable(request, reply, userId);
        return;
      }
      if (policy === 'required') {
        await reply.status(409).send({
          error: 'MFA is required for your role and cannot be turned off',
          code: 'MFA_REQUIRED_BY_POLICY',
        });
        return;
      }

      // A factor or a recovery code, never the password alone: a stolen session with a
      // phished password must not strip the factors that protect the account.
      const refused = await checkFactorProof(request, { userId }, proof, 'remove');
      if (refused != null) {
        await sendFactorProofRefusal(reply, refused);
        return;
      }

      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            mfaEnabled: false,
            mfaMethod: null,
            totpSecretEnc: null,
            totpLastStep: null,
            updatedAt: new Date(),
          })
          .where(eq(users.id, userId));
        await deleteRecoveryCodes({ userId }, tx);
        await deleteWebauthnCredentials({ userId }, tx);
      });

      // End every other session and give this browser a new one; API keys stay.
      const sessionVersion = (await endUserSessions(userId, { apiKeys: false })) ?? 0;
      await issueOperatorSession(app, request, reply, {
        id: userId,
        roleId: (request.user as JwtPayload).roleId,
        sessionVersion,
      });

      const actor = getAuditActor(request);
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: userId,
          entityIdSnapshot: userId,
          action: 'mfa_disabled',
          ...actor,
          before: { mfaEnabled: user.mfaEnabled, mfaMethod: user.mfaMethod },
          after: { mfaEnabled: false, mfaMethod: null },
        },
        db,
        request.log,
      );
      sendSecurityNotice(
        { userId },
        'security.FactorRemoved',
        { mfaTurnedOff: true, byAdmin: false },
        request.log,
        { textAccountPhone: user.mfaEnabled && user.mfaMethod === 'sms' },
      );

      return { success: true };
    },
  );

  const recoveryCodesBody = z.object({
    code: z
      .string()
      .min(6)
      .max(6)
      .optional()
      .describe(
        'Code of the current MFA method. For email or SMS, omit it first to have a code sent',
      ),
    challengeId: z.coerce
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Challenge ID of the email or SMS code'),
    credential: authenticationCredential
      .optional()
      .describe(
        'A passkey or security key as the proof instead of a code: the navigator.credentials.get response to POST /v1/users/me/mfa/recovery-codes/webauthn-options',
      ),
  });

  const recoveryCodesResponse = z
    .object({
      recoveryCodes: z
        .array(z.string())
        .optional()
        .describe('Ten new single-use recovery codes (xxxxx-xxxxx), returned this once'),
      challengeId: z
        .number()
        .int()
        .optional()
        .describe('Set when an email or SMS code was sent: send it back with the code'),
    })
    .loose();

  app.post(
    '/users/me/mfa/recovery-codes',
    {
      onRequest: [selfService()],
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['Users'],
        summary: 'Replace the MFA recovery codes',
        description:
          'Proves the current MFA method or a passkey, then replaces the recovery codes with ten new ones and returns them this once; the old codes stop working. TOTP: send the code. Email or SMS: a call without code sends one and returns its challengeId, then send code and challengeId. Passkey or security key: send credential, the response to POST /v1/users/me/mfa/recovery-codes/webauthn-options (400 WEBAUTHN_CHALLENGE_EXPIRED or WEBAUTHN_VERIFICATION_FAILED when it does not verify).',
        operationId: 'regenerateMfaRecoveryCodes',
        security: [{ bearerAuth: [] }],
        body: zodSchema(recoveryCodesBody),
        response: {
          200: itemResponse(recoveryCodesResponse),
          400: errorWith('Bad request', [
            ERROR_CODES.MFA_CODE_INVALID,
            ERROR_CODES.MFA_NOT_CONFIGURED,
            ERROR_CODES.TOTP_NOT_CONFIGURED,
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.WEBAUTHN_CHALLENGE_EXPIRED,
            ERROR_CODES.WEBAUTHN_VERIFICATION_FAILED,
          ]),
          429: errorWith('Too many codes sent', [ERROR_CODES.MFA_RESEND_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as JwtPayload;
      const { code, challengeId, credential } = request.body as z.infer<typeof recoveryCodesBody>;

      // A passkey-only account has no method to send or check a code: its passkey is the proof.
      if (credential != null) {
        if (code != null) {
          await reply
            .status(400)
            .send({ error: 'Send a code or a passkey, not both', code: 'VALIDATION_ERROR' });
          return;
        }
        const proof = await verifyRecoveryCodesPasskey(
          request,
          { userId },
          credential as unknown as AuthenticationResponseJSON,
        );
        if (proof === 'challenge_expired') {
          await reply.status(400).send({
            error: 'The passkey request expired or was already used',
            code: 'WEBAUTHN_CHALLENGE_EXPIRED',
          });
          return;
        }
        if (proof === 'failed') {
          await reply.status(400).send({
            error: 'The passkey or security key could not be verified',
            code: 'WEBAUTHN_VERIFICATION_FAILED',
          });
          return;
        }
        const recoveryCodes = await issueRecoveryCodes({ userId }, 'regenerated', {
          actor: getAuditActor(request),
          log: request.log,
        });
        return { recoveryCodes };
      }

      const [user] = await db
        .select({
          mfaEnabled: users.mfaEnabled,
          mfaMethod: users.mfaMethod,
          totpSecretEnc: users.totpSecretEnc,
          email: users.email,
          phone: users.phone,
          firstName: users.firstName,
          language: users.language,
        })
        .from(users)
        .where(eq(users.id, userId));
      if (user == null || !user.mfaEnabled || user.mfaMethod == null) {
        await reply.status(400).send({ error: 'MFA not configured', code: 'MFA_NOT_CONFIGURED' });
        return;
      }

      if (code == null) {
        if (user.mfaMethod === 'totp') {
          await reply.status(400).send({
            error: 'Send the code from your authenticator app',
            code: 'VALIDATION_ERROR',
          });
          return;
        }
        const challenge = await createAccountMfaChallenge({ userId }, user.mfaMethod, {
          purpose: 'proof',
          destination: mfaCodeDestination(user.mfaMethod, user),
          destinationProven: true,
        });
        if (isMfaChallengeLimited(challenge)) {
          await sendMfaResendLimited(reply, challenge.retryAfterSeconds);
          return;
        }
        await dispatchSystemNotification(
          client,
          'mfa.VerificationCode',
          mfaCodeRecipient(user.mfaMethod, user),
          { code: challenge.code },
          TEMPLATES_DIR,
        );
        return { challengeId: challenge.challengeId };
      }

      if (user.mfaMethod === 'totp' && user.totpSecretEnc == null) {
        await reply.status(400).send({ error: 'TOTP not set up', code: 'TOTP_NOT_CONFIGURED' });
        return;
      }
      // While the proof backoff locks the account the code is not checked, as in the factor
      // proof. The try is counted in the UPDATE that checks the lock, so parallel guesses
      // cannot pass it; it counts apart from sign-in, so wrong guesses never lock the sign-in.
      const attempt = await takeSignInAttempt({ userId }, 'proof');
      if (!attempt.granted) {
        await reply
          .status(400)
          .send({ error: 'Invalid verification code', code: 'MFA_CODE_INVALID' });
        return;
      }

      let verified = false;
      if (user.mfaMethod === 'totp' && user.totpSecretEnc != null) {
        let step: number | null = null;
        try {
          step = matchTotpStep(
            decryptString(user.totpSecretEnc, apiConfig.SETTINGS_ENCRYPTION_KEY),
            code,
          );
        } catch (err: unknown) {
          request.log.warn({ err, userId }, 'TOTP secret decrypt failed');
        }
        // A code is accepted once, as at sign-in.
        if (step != null) verified = await acceptTotpStep({ userId }, step);
      } else if (challengeId != null) {
        verified =
          (await verifyMfaChallenge(client, challengeId, code, {
            userId,
            method: user.mfaMethod,
            purpose: 'proof',
            destination: mfaCodeDestination(user.mfaMethod, user),
          })) === 'verified';
      }
      if (!verified) {
        await recordAttemptFailure(request, attempt);
        await reply
          .status(400)
          .send({ error: 'Invalid verification code', code: 'MFA_CODE_INVALID' });
        return;
      }
      await clearSignInFailures({ userId }, 'proof');

      const recoveryCodes = await issueRecoveryCodes({ userId }, 'regenerated', {
        actor: getAuditActor(request),
        log: request.log,
      });
      return { recoveryCodes };
    },
  );

  // --- AI Config endpoints ---

  const aiConfigResponse = z
    .object({
      configured: z.boolean().describe('Whether the user has saved a personal AI assistant config'),
      provider: z
        .string()
        .nullable()
        .describe('Selected AI provider (anthropic, openai, gemini, deepseek)'),
      apiKey: z
        .null()
        .describe('Provider API key. Never returned: always null (see apiKeyConfigured).'),
      apiKeyConfigured: z.boolean().describe('A provider API key is stored'),
      model: z.string().nullable().describe('Model override applied for this user'),
      effort: z
        .enum(AI_EFFORTS)
        .nullable()
        .describe('Reasoning effort (low, medium, high); null uses the default (medium)'),
      systemPrompt: z
        .string()
        .nullable()
        .describe('Custom system prompt that overrides the default'),
    })
    .loose();

  // --- Notification Preferences ---

  const operatorNotificationPrefsResponse = z
    .object({
      smsEnabled: z.boolean().describe('Whether the operator opted in to SMS notifications'),
      aiDigestEmail: z
        .boolean()
        .describe(
          'Whether the operator gets the daily email of AI insight actions waiting for a decision (default off)',
        ),
    })
    .loose();
  // Either field alone: the one not sent keeps its stored value.
  const operatorNotificationPrefsBody = z.object({
    smsEnabled: z.boolean().optional().describe('Opt in to SMS notifications'),
    aiDigestEmail: z
      .boolean()
      .optional()
      .describe('Opt in to the daily email of AI insight actions waiting for a decision'),
  });

  app.get(
    '/users/me/notification-preferences',
    {
      onRequest: [selfService({ allowApiKey: true })],
      schema: {
        tags: ['Users'],
        summary: 'Get operator notification preferences',
        operationId: 'getUserNotificationPreferences',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(operatorNotificationPrefsResponse) },
      },
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;
      const [prefs] = await db
        .select()
        .from(userNotificationPreferences)
        .where(eq(userNotificationPreferences.userId, userId));
      return {
        smsEnabled: prefs?.smsEnabled ?? true,
        aiDigestEmail: prefs?.aiDigestEmail ?? false,
      };
    },
  );

  app.put(
    '/users/me/notification-preferences',
    {
      onRequest: [selfService()],
      schema: {
        tags: ['Users'],
        summary: 'Update operator notification preferences',
        operationId: 'updateUserNotificationPreferences',
        security: [{ bearerAuth: [] }],
        body: zodSchema(operatorNotificationPrefsBody),
        response: {
          200: itemResponse(operatorNotificationPrefsResponse),
          400: errorWith('No preference sent', [ERROR_CODES.VALIDATION_ERROR]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as JwtPayload;
      const body = request.body as z.infer<typeof operatorNotificationPrefsBody>;
      if (body.smsEnabled === undefined && body.aiDigestEmail === undefined) {
        return reply.status(400).send({
          error: 'Send smsEnabled, aiDigestEmail or both',
          code: ERROR_CODES.VALIDATION_ERROR,
        });
      }
      const changes = {
        ...(body.smsEnabled !== undefined ? { smsEnabled: body.smsEnabled } : {}),
        ...(body.aiDigestEmail !== undefined ? { aiDigestEmail: body.aiDigestEmail } : {}),
      };
      const [previous] = await db
        .select({
          smsEnabled: userNotificationPreferences.smsEnabled,
          aiDigestEmail: userNotificationPreferences.aiDigestEmail,
        })
        .from(userNotificationPreferences)
        .where(eq(userNotificationPreferences.userId, userId));
      const [prefs] = await db
        .insert(userNotificationPreferences)
        .values({ userId, ...changes })
        .onConflictDoUpdate({
          target: [userNotificationPreferences.userId],
          set: { ...changes, updatedAt: new Date() },
        })
        .returning();
      const result = {
        smsEnabled: prefs?.smsEnabled ?? true,
        aiDigestEmail: prefs?.aiDigestEmail ?? false,
      };
      const diff = changedFields(
        {
          smsEnabled: previous?.smsEnabled ?? true,
          aiDigestEmail: previous?.aiDigestEmail ?? false,
        },
        result,
      );
      if (Object.keys(diff.after).length > 0) {
        await writeAudit(
          { table: userAuditLog, idColumn: 'user_id' },
          {
            entityId: userId,
            entityIdSnapshot: userId,
            action: 'updated',
            ...getAuditActor(request),
            before: diff.before,
            after: diff.after,
            notes: 'notification preferences',
          },
          db,
          request.log,
        );
      }
      return result;
    },
  );

  app.get(
    '/users/me/chatbot-ai-config',
    {
      onRequest: [selfService({ fleetUsers: false })],
      schema: {
        tags: ['Users'],
        summary: 'Get personal AI configuration',
        operationId: 'getMyChatbotAiConfig',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(aiConfigResponse) },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string; roleId: string };

      const [row] = await db
        .select({
          provider: chatbotAiConfigs.provider,
          apiKeyEnc: chatbotAiConfigs.apiKeyEnc,
          model: chatbotAiConfigs.model,
          effort: chatbotAiConfigs.effort,
          systemPrompt: chatbotAiConfigs.systemPrompt,
        })
        .from(chatbotAiConfigs)
        .where(eq(chatbotAiConfigs.userId, userId));

      // A row exists with empty chatbot fields when the user deleted their
      // chatbot config but kept a support-ai config in the same row. Treat
      // that as "not configured" so the UI doesn't show empty fields.
      if (row == null || row.apiKeyEnc === '' || row.provider === '') {
        return {
          configured: false,
          provider: null,
          apiKey: null,
          apiKeyConfigured: false,
          model: null,
          effort: null,
          systemPrompt: null,
        };
      }

      // A stored key is never returned (case 759).
      return {
        configured: true,
        provider: row.provider,
        apiKey: null,
        apiKeyConfigured: true,
        model: row.model ?? null,
        effort: isAiEffort(row.effort) ? row.effort : null,
        systemPrompt: row.systemPrompt ?? null,
      };
    },
  );

  const aiConfigBody = z.object({
    provider: z.enum(AI_PROVIDER_IDS).describe('AI provider'),
    apiKey: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Provider API key. Without it the stored key stays, only while the provider is the one it was saved for; otherwise the save is refused with AI_API_KEY_REQUIRED.',
      ),
    model: z.string().optional().describe('Model override (leave empty for provider default)'),
    effort: z
      .enum(AI_EFFORTS)
      .optional()
      .describe('Reasoning effort (low, medium, high); omit for the default (medium)'),
    systemPrompt: z
      .string()
      .max(AI_SYSTEM_PROMPT_MAX_LENGTH)
      .optional()
      .describe('Custom system prompt (max 8000 chars)'),
  });

  app.put(
    '/users/me/chatbot-ai-config',
    {
      onRequest: [selfService({ fleetUsers: false })],
      schema: {
        tags: ['Users'],
        summary: 'Create or update personal AI configuration',
        operationId: 'updateMyChatbotAiConfig',
        security: [{ bearerAuth: [] }],
        body: zodSchema(aiConfigBody),
        response: {
          200: successResponse,
          400: errorWith('Validation error, or no API key sent and none stored for this provider', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.AI_API_KEY_REQUIRED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as { userId: string; roleId: string };
      const { provider, apiKey, model, effort, systemPrompt } = request.body as z.infer<
        typeof aiConfigBody
      >;

      const fields = {
        provider,
        model: model ?? null,
        effort: effort ?? null,
        systemPrompt: personalSystemPrompt('chatbot', systemPrompt),
      };
      const apiKeyEnc = apiKey === undefined ? null : encryptAiKey(apiKey);
      const previous = await readAiConfigState(userId, 'chatbot');

      if (apiKeyEnc === null) {
        // One guarded update: the stored key stays only with its own provider,
        // also when another save or a cleared key runs at the same time.
        const kept = await db
          .update(chatbotAiConfigs)
          .set({ ...fields, updatedAt: new Date() })
          .where(
            and(
              eq(chatbotAiConfigs.userId, userId),
              eq(chatbotAiConfigs.provider, provider),
              ne(chatbotAiConfigs.apiKeyEnc, ''),
            ),
          )
          .returning({ id: chatbotAiConfigs.id });
        if (kept.length === 0) {
          await reply.status(400).send({
            error: 'Enter an API key for this AI provider',
            code: ERROR_CODES.AI_API_KEY_REQUIRED,
          });
          return;
        }
      } else {
        const values = { ...fields, apiKeyEnc, updatedAt: new Date() };
        await db
          .insert(chatbotAiConfigs)
          .values({ userId, ...values })
          .onConflictDoUpdate({ target: chatbotAiConfigs.userId, set: values });
      }

      await writeAiConfigAudit(request, userId, 'chatbot', previous, {
        fields,
        keyReplaced: aiKeyReplaced(previous, apiKey),
      });
      return { success: true };
    },
  );

  app.delete(
    '/users/me/chatbot-ai-config',
    {
      onRequest: [selfService({ fleetUsers: false })],
      schema: {
        tags: ['Users'],
        summary: 'Delete personal AI configuration',
        operationId: 'deleteMyChatbotAiConfig',
        security: [{ bearerAuth: [] }],
        response: { 200: successResponse },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string; roleId: string };

      // Mirror the support-ai DELETE: clear only the chatbot columns if a
      // support AI config exists, else drop the whole row. A blind delete
      // here would also wipe the operator's support AI config, which lives
      // in the same row.
      const [row] = await db
        .select({ supportAiApiKeyEnc: chatbotAiConfigs.supportAiApiKeyEnc })
        .from(chatbotAiConfigs)
        .where(eq(chatbotAiConfigs.userId, userId));

      if (row == null) {
        return { success: true };
      }
      const previous = await readAiConfigState(userId, 'chatbot');

      if (row.supportAiApiKeyEnc == null || row.supportAiApiKeyEnc === '') {
        await db.delete(chatbotAiConfigs).where(eq(chatbotAiConfigs.userId, userId));
      } else {
        // The schema's chatbot columns (provider, apiKeyEnc) are NOT NULL,
        // so we can't null them out while keeping the support AI columns.
        // Use empty strings as the cleared marker; resolveConfig checks
        // truthiness and falls through to system settings when blank.
        await db
          .update(chatbotAiConfigs)
          .set({
            provider: '',
            apiKeyEnc: '',
            model: null,
            effort: null,
            systemPrompt: null,
            updatedAt: new Date(),
          })
          .where(eq(chatbotAiConfigs.userId, userId));
      }

      await writeAiConfigAudit(request, userId, 'chatbot', previous, null);
      return { success: true };
    },
  );

  // --- Support AI Config endpoints ---

  const supportAiConfigResponse = z
    .object({
      configured: z.boolean().describe('Whether the user has saved a personal support AI config'),
      provider: z.string().nullable().describe('Selected AI provider for support case drafting'),
      apiKey: z
        .null()
        .describe('Provider API key. Never returned: always null (see apiKeyConfigured).'),
      apiKeyConfigured: z.boolean().describe('A provider API key is stored'),
      model: z.string().nullable().describe('Model override applied for this user'),
      effort: z
        .enum(AI_EFFORTS)
        .nullable()
        .describe('Reasoning effort (low, medium, high); null uses the default (medium)'),
      systemPrompt: z
        .string()
        .nullable()
        .describe('Custom system prompt that overrides the default'),
      tone: z
        .string()
        .nullable()
        .describe('Tone preset used for drafting (professional, friendly, formal)'),
    })
    .loose();

  app.get(
    '/users/me/support-ai-config',
    {
      onRequest: [selfService({ fleetUsers: false })],
      schema: {
        tags: ['Users'],
        summary: 'Get personal support AI configuration',
        operationId: 'getMySupportAiConfig',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(supportAiConfigResponse) },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string; roleId: string };

      const [row] = await db
        .select({
          supportAiProvider: chatbotAiConfigs.supportAiProvider,
          supportAiApiKeyEnc: chatbotAiConfigs.supportAiApiKeyEnc,
          supportAiModel: chatbotAiConfigs.supportAiModel,
          supportAiEffort: chatbotAiConfigs.supportAiEffort,
          supportAiSystemPrompt: chatbotAiConfigs.supportAiSystemPrompt,
          supportAiTone: chatbotAiConfigs.supportAiTone,
        })
        .from(chatbotAiConfigs)
        .where(eq(chatbotAiConfigs.userId, userId));

      if (row == null || row.supportAiProvider == null) {
        return {
          configured: false,
          provider: null,
          apiKey: null,
          apiKeyConfigured: false,
          model: null,
          effort: null,
          systemPrompt: null,
          tone: null,
        };
      }

      return {
        configured: true,
        provider: row.supportAiProvider,
        // A stored key is never returned (case 759).
        apiKey: null,
        apiKeyConfigured: row.supportAiApiKeyEnc != null && row.supportAiApiKeyEnc !== '',
        model: row.supportAiModel ?? null,
        effort: isAiEffort(row.supportAiEffort) ? row.supportAiEffort : null,
        systemPrompt: row.supportAiSystemPrompt ?? null,
        tone: row.supportAiTone ?? null,
      };
    },
  );

  const supportAiConfigBody = z.object({
    provider: z.enum(AI_PROVIDER_IDS).describe('AI provider for support case assistance'),
    apiKey: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Provider API key. Without it the stored key stays, only while the provider is the one it was saved for; otherwise the save is refused with AI_API_KEY_REQUIRED.',
      ),
    model: z.string().optional().describe('Model override (leave empty for provider default)'),
    effort: z
      .enum(AI_EFFORTS)
      .optional()
      .describe('Reasoning effort (low, medium, high); omit for the default (medium)'),
    systemPrompt: z
      .string()
      .max(AI_SYSTEM_PROMPT_MAX_LENGTH)
      .optional()
      .describe('Custom system prompt for support AI (max 8000 chars)'),
    tone: z
      .enum(['professional', 'friendly', 'formal'])
      .optional()
      .describe('Response tone — one of professional, friendly, formal'),
  });

  app.put(
    '/users/me/support-ai-config',
    {
      onRequest: [selfService({ fleetUsers: false })],
      schema: {
        tags: ['Users'],
        summary: 'Create or update personal support AI configuration',
        operationId: 'updateMySupportAiConfig',
        security: [{ bearerAuth: [] }],
        body: zodSchema(supportAiConfigBody),
        response: {
          200: successResponse,
          400: errorWith('Validation error, or no API key sent and none stored for this provider', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.AI_API_KEY_REQUIRED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as { userId: string; roleId: string };
      const { provider, apiKey, model, effort, systemPrompt, tone } = request.body as z.infer<
        typeof supportAiConfigBody
      >;

      const supportAiFields = {
        supportAiProvider: provider,
        supportAiModel: model ?? null,
        supportAiEffort: effort ?? null,
        supportAiSystemPrompt: personalSystemPrompt('support', systemPrompt),
        supportAiTone: tone ?? null,
        updatedAt: new Date(),
      };
      const supportAiApiKeyEnc = apiKey === undefined ? null : encryptAiKey(apiKey);
      const previous = await readAiConfigState(userId, 'support');

      if (supportAiApiKeyEnc === null) {
        // One guarded update, like the assistant configuration above.
        const kept = await db
          .update(chatbotAiConfigs)
          .set(supportAiFields)
          .where(
            and(
              eq(chatbotAiConfigs.userId, userId),
              eq(chatbotAiConfigs.supportAiProvider, provider),
              ne(chatbotAiConfigs.supportAiApiKeyEnc, ''),
            ),
          )
          .returning({ id: chatbotAiConfigs.id });
        if (kept.length === 0) {
          await reply.status(400).send({
            error: 'Enter an API key for this AI provider',
            code: ERROR_CODES.AI_API_KEY_REQUIRED,
          });
          return;
        }
      } else {
        // Check if a row exists for this user
        const [existing] = await db
          .select({ id: chatbotAiConfigs.id })
          .from(chatbotAiConfigs)
          .where(eq(chatbotAiConfigs.userId, userId));

        if (existing != null) {
          // Update only support AI columns
          await db
            .update(chatbotAiConfigs)
            .set({ ...supportAiFields, supportAiApiKeyEnc })
            .where(eq(chatbotAiConfigs.userId, userId));
        } else {
          // Insert new row with support AI columns and placeholder general AI columns
          await db.insert(chatbotAiConfigs).values({
            userId,
            provider: provider,
            apiKeyEnc: '',
            ...supportAiFields,
            supportAiApiKeyEnc,
          });
        }
      }

      await writeAiConfigAudit(request, userId, 'support', previous, {
        fields: {
          provider,
          model: model ?? null,
          effort: effort ?? null,
          systemPrompt: supportAiFields.supportAiSystemPrompt,
          tone: tone ?? null,
        },
        keyReplaced: aiKeyReplaced(previous, apiKey),
      });
      return { success: true };
    },
  );

  app.delete(
    '/users/me/support-ai-config',
    {
      onRequest: [selfService({ fleetUsers: false })],
      schema: {
        tags: ['Users'],
        summary: 'Delete personal support AI configuration',
        operationId: 'deleteMySupportAiConfig',
        security: [{ bearerAuth: [] }],
        response: { 200: successResponse },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string; roleId: string };

      // Clear support AI columns
      const [row] = await db
        .select({
          provider: chatbotAiConfigs.provider,
          apiKeyEnc: chatbotAiConfigs.apiKeyEnc,
        })
        .from(chatbotAiConfigs)
        .where(eq(chatbotAiConfigs.userId, userId));

      if (row == null) {
        return { success: true };
      }
      const previous = await readAiConfigState(userId, 'support');

      // If general AI config is also empty, delete the whole row
      if (row.apiKeyEnc === '') {
        await db.delete(chatbotAiConfigs).where(eq(chatbotAiConfigs.userId, userId));
      } else {
        // Clear only support AI columns
        await db
          .update(chatbotAiConfigs)
          .set({
            supportAiProvider: null,
            supportAiApiKeyEnc: null,
            supportAiModel: null,
            supportAiEffort: null,
            supportAiSystemPrompt: null,
            supportAiTone: null,
            updatedAt: new Date(),
          })
          .where(eq(chatbotAiConfigs.userId, userId));
      }

      await writeAiConfigAudit(request, userId, 'support', previous, null);
      return { success: true };
    },
  );

  // ------ Permission endpoints ------

  const permissionGroupItem = z
    .object({
      resource: z
        .string()
        .describe('Resource of the group, the part before the colon, e.g. stations'),
      kind: z
        .enum(['page', 'settings'])
        .describe('page for a CSMS page, settings for a Settings tab'),
      labelKey: z.string().describe('CSMS locale key of the group label'),
      permissions: z
        .array(z.string())
        .describe('The read and write permission strings of the resource'),
    })
    .loose();

  const permissionsArraySchema = z.object({
    permissions: z
      .array(z.string())
      .min(0)
      .max(MAX_PERMISSIONS)
      .describe('Array of permission strings from the catalog'),
    base: z
      .object({
        permissions: z
          .array(z.string())
          .max(MAX_PERMISSIONS)
          .describe('The permissions the caller loaded'),
      })
      .optional()
      .describe(
        'What the caller loaded. With it only the difference between this list and `permissions` is applied to the stored permissions, so a permission somebody else gave or took meanwhile stays. Left out, `permissions` replaces the stored list',
      ),
    proof: accountProof.describe(
      'Fresh proof of the signed-in account, required from a session when the new list adds a permission',
    ),
  });

  app.get(
    '/permissions',
    {
      onRequest: [authorize('users:read')],
      schema: {
        tags: ['Users'],
        summary: 'Get the permission catalog with groups',
        operationId: 'getPermissionCatalog',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(permissionGroupItem) },
      },
    },
    () => {
      return permissionCatalog.groups();
    },
  );

  app.get(
    '/users/me/permissions',
    {
      onRequest: [selfService({ allowApiKey: true })],
      schema: {
        tags: ['Users'],
        summary: 'Get current user permissions',
        description:
          'The permissions the signed-in user acts with. For a fleet user, the stored ones cut to the fleet user list; for a Finance Manager, cut to the finance allow-list.',
        operationId: 'getMyPermissions',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(z.string()) },
      },
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;

      const rows = await db
        .select({ permission: userPermissions.permission })
        .from(userPermissions)
        .where(eq(userPermissions.userId, userId));
      const stored = rows.map((r) => r.permission);
      // A fleet user acts with the fleet user permissions only, a Finance Manager
      // with the finance allow-list only, stale rows included.
      const fleetCut = (await isFleetUser(userId)) ? withinFleetUserCeiling(stored) : stored;
      return (await isFinanceUser(userId)) ? withinFinanceRolePermissions(fleetCut) : fleetCut;
    },
  );

  app.get(
    '/users/:id/permissions',
    {
      onRequest: [authorize('users:read')],
      schema: {
        tags: ['Users'],
        summary: 'Get a user permissions by user ID',
        operationId: 'getUserPermissions',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        response: {
          200: arrayResponse(z.string()),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof userParams>;

      const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id));

      if (user == null || !(await canManageUser(await getUserManagementActor(request), id))) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      const rows = await db
        .select({ permission: userPermissions.permission })
        .from(userPermissions)
        .where(eq(userPermissions.userId, id));

      return rows.map((r) => r.permission);
    },
  );

  app.put(
    '/users/:id/permissions',
    {
      onRequest: [authorize('users:write')],
      schema: {
        tags: ['Users'],
        summary: 'Replace a user permissions',
        description:
          'Replaces the permissions of another user, each one you hold; with `base` only the difference from it is applied, and the reply is the list now stored. A fleets-scope user takes only the fleet user permissions (400 FLEET_USER_PERMISSION_NOT_ALLOWED), a finance_manager user only invoices, credit notes, payments and reports, sessions:read, drivers:read, fleets:read, fleetBilling:read and audit:read (400 FINANCE_ROLE_PERMISSION_NOT_ALLOWED); a user whose role and access scope do not match answers 400 VALIDATION_ERROR with details.field roleId. From a signed-in session, a list that adds a permission needs `proof` (400 VALIDATION_ERROR with proofKinds without it); removing needs none. The user and the caller get a security.PermissionsGranted notice.',
        operationId: 'updateUserPermissions',
        security: [{ bearerAuth: [] }],
        params: zodSchema(userParams),
        body: zodSchema(permissionsArraySchema),
        response: {
          200: arrayResponse(z.string()),
          400: badRequestWith(
            'Invalid permissions, a permission a fleet user or Finance Manager cannot hold, a Finance Manager without access to every site, or a missing or wrong proof',
            [
              ERROR_CODES.INVALID_PERMISSIONS,
              ERROR_CODES.FLEET_USER_PERMISSION_NOT_ALLOWED,
              ERROR_CODES.FINANCE_ROLE_PERMISSION_NOT_ALLOWED,
              ERROR_CODES.FINANCE_ROLE_ALL_SITES_REQUIRED,
              ...SESSION_PROOF_ERROR_CODES,
            ],
            { ...sessionProofErrorFields, ...fleetPermissionErrorFields },
          ),
          403: errorWith('Forbidden', [
            ERROR_CODES.FORBIDDEN,
            ERROR_CODES.SELF_EDIT_FORBIDDEN,
            ERROR_CODES.PERMISSIONS_EXCEED_OWN,
          ]),
          404: errorWith('User not found', [ERROR_CODES.USER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { userId } = request.user as JwtPayload;
      const { id } = request.params as z.infer<typeof userParams>;
      const {
        permissions: sent,
        base,
        proof,
      } = request.body as z.infer<typeof permissionsArraySchema>;

      // Cannot edit own permissions
      if (id === userId) {
        await reply
          .status(403)
          .send({ error: 'Cannot edit your own permissions', code: 'SELF_EDIT_FORBIDDEN' });
        return;
      }

      const actor = await getUserManagementActor(request);
      const [user] = await db
        .select({ id: users.id, accessScope: users.accessScope, roleName: roles.name })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .where(eq(users.id, id));

      // The target's current permissions must be within the actor's own too:
      // no one rewrites (or strips) the permissions of a more privileged user.
      if (user == null || !(await canAdministerUser(request, actor, id))) {
        await reply.status(404).send({ error: 'User not found', code: 'USER_NOT_FOUND' });
        return;
      }

      const stored = await db
        .select({ permission: userPermissions.permission })
        .from(userPermissions)
        .where(eq(userPermissions.userId, id));
      const storedSet = new Set(stored.map((r) => r.permission));
      const applied = (rows: { permission: string }[]): string[] =>
        base == null
          ? [...new Set(sent)]
          : mergeEdits(
              sent,
              base.permissions,
              rows.map((r) => r.permission),
            );
      const permissions = applied(stored);

      // Validate all permissions are in the catalog
      const invalid = permissions.filter((p) => !permissionCatalog.isKnown(p));
      if (invalid.length > 0) {
        await reply.status(400).send({
          error: `Invalid permissions: ${invalid.join(', ')}`,
          code: 'INVALID_PERMISSIONS',
          details: { permissions: invalid },
        });
        return;
      }
      if (user.accessScope === 'fleets') {
        const outside = fleetUserPermissionsOutside(permissions);
        if (outside.length > 0) {
          await sendFleetPermissionRefusal(reply, outside);
          return;
        }
      }
      if (requiresAllSites(user.roleName)) {
        const outside = financeRolePermissionsOutside(permissions);
        if (outside.length > 0) {
          await sendFinancePermissionRefusal(reply, outside);
          return;
        }
      }

      // An operator grants only permissions it holds.
      if (!(await canGrantPermissions(request, permissions))) {
        await reply.status(403).send({
          error: 'Permissions must be a subset of your own permissions',
          code: 'PERMISSIONS_EXCEED_OWN',
        });
        return;
      }

      // A grant takes a fresh proof from a session; a removal
      // needs none. The stored list decides what is new.
      const granted = [...new Set(permissions)].filter((p) => !storedSet.has(p));
      if (granted.length > 0 && !(await requireSessionProof(request, reply, proof))) return;

      // One transaction: the before snapshot, the replacement and the
      // session version (access tokens of the old permissions end) commit
      // together or not at all.
      let written: { before: { permission: string }[]; permissions: string[] };
      try {
        written = await db.transaction(async (tx) => {
          // One change of a user at a time, so the difference applies to what is stored now.
          await tx.select({ id: users.id }).from(users).where(eq(users.id, id)).for('update');
          const before = await tx
            .select({ permission: userPermissions.permission })
            .from(userPermissions)
            .where(eq(userPermissions.userId, id));
          // Only what was checked above is new: a permission taken away since
          // then does not come back with this save.
          const held = new Set(before.map((r) => r.permission));
          const next = applied(before).filter((p) => held.has(p) || granted.includes(p));
          await tx.delete(userPermissions).where(eq(userPermissions.userId, id));
          if (next.length > 0) {
            await tx
              .insert(userPermissions)
              .values(next.map((p) => ({ userId: id, permission: p })))
              .onConflictDoNothing();
          }
          // Decided on the locked user row, so a concurrent move to fleets or
          // to the Fleet Manager role cannot leave a mix.
          await assertLockedUserScope(tx, id);
          await bumpSessionVersion(id, tx);
          return { before, permissions: next };
        });
      } catch (err: unknown) {
        if (await sendLockedUserScopeRefusal(reply, err, 'roleId')) return;
        throw err;
      }
      invalidatePermissionCache(id);
      announceSessionChange(id);

      const auditActor = getAuditActor(request);
      await writeAudit(
        { table: userAuditLog, idColumn: 'user_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'permissions_changed',
          ...auditActor,
          before: { permissions: written.before.map((r) => r.permission) },
          after: { permissions: written.permissions },
        },
        db,
        request.log,
      );

      if (granted.length > 0) {
        const [target] = await db
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, id));
        const variables = { targetEmail: target?.email ?? id, granted: granted.sort().join(', ') };
        sendSecurityNotice({ userId: id }, 'security.PermissionsGranted', variables, request.log);
        sendSecurityNotice({ userId }, 'security.PermissionsGranted', variables, request.log);
      }

      return written.permissions;
    },
  );
}

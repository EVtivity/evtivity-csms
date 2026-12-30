// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import formbody from '@fastify/formbody';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import {
  db,
  getSsoConfig,
  users,
  roles,
  userPermissions,
  writeAudit,
  userAuditLog,
} from '@evtivity/database';
import { generateId, permissionCatalog } from '@evtivity/lib';
import { FINANCE_ROLE_NAME, FLEET_MANAGER_ROLE_NAME } from '@evtivity/lib/user-access-scope';
import { config as apiConfig } from '../lib/config.js';
import { linkSsoSubject, rememberPendingSsoLink } from '../lib/sso-link.js';
import { emailEquals } from '../lib/email-match.js';
import { recordAuthAudit } from '../lib/auth-audit.js';
import { beginOperatorMfa, type OperatorMfaPending } from '../lib/operator-mfa.js';
import {
  isMfaPolicyUnavailable,
  isMfaSetupUnavailable,
  type OperatorMfaEnrollment,
  type MfaPolicyUnavailable,
  type MfaSetupUnavailable,
} from '../lib/mfa-enrollment.js';
import { issueOperatorSession } from '../lib/operator-session.js';
import { isSecureRequest } from '../lib/auth-cookies.js';
import {
  RedisSamlRequestCache,
  SAML_REQUEST_TTL_MS,
  buildSaml,
  samlBindingHash,
  ssoEmailDomainAllowed,
} from '../lib/saml-request-cache.js';

import { zodSchema } from '../lib/zod-schema.js';

const ssoLoginQuery = z.object({
  state: z
    .string()
    .max(128)
    .optional()
    .describe(
      'A random value (16 to 64 letters, digits, - or _) the CSMS keeps for this browser tab; it comes back in the URL fragment of an SSO sign-in that needs MFA, and the login page ignores a fragment without it',
    ),
});

/**
 * The value the CSMS keeps in sessionStorage before it starts SSO and sends as
 * `state`: the IdP returns it as RelayState, and the callback puts it in the
 * fragment it hands the login page, which ignores a fragment without its own
 * value (a fragment planted by a link of someone else's sign-in).
 */
export const SSO_STATE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** The state of a login request or a callback body, when it has the expected form. */
export function ssoState(value: unknown): string | null {
  return typeof value === 'string' && SSO_STATE_PATTERN.test(value) ? value : null;
}

/**
 * The cookie that binds an SSO sign-in to the browser that started it: the login
 * sets a random value, stores its hash with the SAML request id, and the
 * callback issues nothing unless the reply's request id has this browser's
 * value. A SAML reply of someone else's sign-in posted from another page
 * (login CSRF) finds no matching cookie.
 */
export const SSO_BINDING_COOKIE = 'csms_sso_binding';
/**
 * The same cookie bound to the API host: a sibling subdomain cannot set or
 * overwrite a `__Host-` cookie. Browsers accept the prefix only with Secure,
 * Path=/ and no Domain, so it is used over HTTPS without COOKIE_DOMAIN.
 */
export const SSO_BINDING_HOST_COOKIE = '__Host-csms_sso_binding';
const SSO_BINDING_PATH = '/v1/auth/sso';

interface SsoBindingCookie {
  name: string;
  options: {
    httpOnly: true;
    secure: boolean;
    path: string;
    sameSite: 'none' | false;
    domain?: string;
  };
}

/**
 * The IdP posts the reply from its own site, so the cookie must travel on a
 * cross-site POST: SameSite=None, which browsers accept only with Secure. Over
 * plain HTTP (local development) the cookie has no SameSite attribute: Firefox
 * and Safari send it, and Chrome sends it on a top-level POST within two minutes
 * of setting it. An IdP on the same site (a local test IdP) works either way.
 * With COOKIE_DOMAIN the cookie is shared with the subdomains of that domain.
 */
export function ssoBindingCookie(secure: boolean): SsoBindingCookie {
  const domain = apiConfig.COOKIE_DOMAIN;
  if (secure && domain == null) {
    return {
      name: SSO_BINDING_HOST_COOKIE,
      options: { httpOnly: true, secure: true, path: '/', sameSite: 'none' },
    };
  }
  return {
    name: SSO_BINDING_COOKIE,
    options: {
      httpOnly: true,
      secure,
      path: SSO_BINDING_PATH,
      sameSite: secure ? 'none' : false,
      ...(domain != null ? { domain } : {}),
    },
  };
}

function getBaseUrl(): string {
  // Use the configured CSMS URL instead of trusting X-Forwarded-Host headers
  return apiConfig.CSMS_URL.replace(/\/+$/, '');
}

export function ssoAuthRoutes(app: FastifyInstance): void {
  // The SAML callback is the only route that reads a form: the identity provider
  // posts it. Registered in this scope, so every other route answers 415 to a form
  // (no login CSRF through a plain HTML form).
  void app.register(formbody);

  app.get(
    '/auth/sso/login',
    {
      schema: {
        tags: ['Settings'],
        summary: 'Initiate SAML SSO login',
        operationId: 'ssoLogin',
        security: [],
        querystring: zodSchema(ssoLoginQuery),
        response: {
          302: {
            type: 'null' as const,
            description:
              'To the identity provider, or back to /login?error=sso_disabled when single sign-on is off, or to /login?error=sso_config_error when it cannot start',
          },
        },
      },
    },
    async (request, reply) => {
      const config = await getSsoConfig();
      if (config == null) {
        // The browser came here by itself: an error page of the API would be a dead end.
        await reply.redirect('/login?error=sso_disabled');
        return;
      }

      // The request id is stored so the callback accepts only a reply to it, with
      // the hash of this browser's binding cookie.
      const binding = crypto.randomBytes(32).toString('base64url');
      // The IdP returns RelayState unchanged; '/' when the CSMS sent no state.
      const state = ssoState((request.query as z.infer<typeof ssoLoginQuery>).state);
      let loginUrl: string;
      try {
        const saml = buildSaml(
          config,
          `${getBaseUrl()}/v1/auth/sso/callback`,
          new RedisSamlRequestCache(undefined, samlBindingHash(binding)),
        );
        loginUrl = await saml.getAuthorizeUrlAsync(state ?? '/', request.hostname, {});
      } catch (err) {
        request.log.error({ err }, 'Single sign-on could not start, back to the sign-in page');
        await reply.redirect('/login?error=sso_config_error');
        return;
      }
      const bindingCookie = ssoBindingCookie(isSecureRequest(request));
      void reply.setCookie(bindingCookie.name, binding, {
        ...bindingCookie.options,
        maxAge: SAML_REQUEST_TTL_MS / 1000,
      });
      await reply.redirect(loginUrl);
    },
  );

  app.post(
    '/auth/sso/callback',
    {
      schema: {
        tags: ['Settings'],
        summary: 'SAML SSO assertion callback',
        operationId: 'ssoCallback',
        security: [],
      },
      config: { rawBody: false },
    },
    async (request, reply) => {
      const config = await getSsoConfig();
      if (config == null) {
        await reply.redirect('/login?error=sso_disabled');
        return;
      }

      const requestCache = new RedisSamlRequestCache();
      const saml = buildSaml(config, `${getBaseUrl()}/v1/auth/sso/callback`, requestCache);

      const body = request.body as Record<string, string>;
      const samlResponse = body['SAMLResponse'];
      const relayState = ssoState(body['RelayState']);
      if (typeof samlResponse !== 'string' || samlResponse === '') {
        await reply.redirect('/login?error=sso_config_error');
        return;
      }

      // The binding cookie is used once, whatever the outcome.
      const bindingCookie = ssoBindingCookie(isSecureRequest(request));
      const bindingValue = request.cookies[bindingCookie.name];
      const binding = bindingValue != null && bindingValue !== '' ? bindingValue : null;
      void reply.clearCookie(bindingCookie.name, bindingCookie.options);
      if (binding == null) {
        request.log.warn('SSO reply without the binding cookie of this browser, refusing it');
        await reply.redirect('/login?error=sso_session_mismatch');
        return;
      }

      let profile: Record<string, unknown>;
      try {
        const result = await saml.validatePostResponseAsync({ SAMLResponse: samlResponse });
        if (result.profile == null) {
          await reply.redirect('/login?error=sso_no_email');
          return;
        }
        // Each reply signs in once: a second post of the same reply finds
        // its request id already consumed.
        if (!(await requestCache.consumeRead())) {
          request.log.warn('SAML reply was already used, redirecting to login');
          await reply.redirect('/login?error=sso_config_error');
          return;
        }
        // Login CSRF: the reply must answer a sign-in this browser started.
        if (!(await requestCache.bindingMatches(binding))) {
          request.log.warn('SAML reply answers a sign-in another browser started, refusing it');
          await reply.redirect('/login?error=sso_session_mismatch');
          return;
        }
        profile = result.profile;
      } catch (err) {
        request.log.warn({ err }, 'SAML response did not validate, redirecting to login');
        await reply.redirect('/login?error=sso_config_error');
        return;
      }

      // Extract attributes using mapping
      const mapping = config.attributeMapping;
      const emailKey = mapping['email'] ?? 'email';
      const firstNameKey = mapping['firstName'] ?? 'firstName';
      const lastNameKey = mapping['lastName'] ?? 'lastName';

      const email = extractAttribute(profile, emailKey);
      const firstName = extractAttribute(profile, firstNameKey) ?? '';
      const lastName = extractAttribute(profile, lastNameKey) ?? '';

      if (email == null || email === '') {
        await reply.redirect('/login?error=sso_no_email');
        return;
      }

      // The IdP subject binds the account: the email
      // attribute alone never picks an existing account.
      const subject = ssoSubjectOf(profile);
      if (subject == null) {
        request.log.warn('SAML reply without a NameID, refusing it');
        await reply.redirect('/login?error=sso_config_error');
        return;
      }

      const accountColumns = {
        id: users.id,
        roleId: users.roleId,
        isActive: users.isActive,
        email: users.email,
        phone: users.phone,
        firstName: users.firstName,
        language: users.language,
        mfaEnabled: users.mfaEnabled,
        mfaMethod: users.mfaMethod,
        sessionVersion: users.sessionVersion,
        ssoSubject: users.ssoSubject,
        ssoLinkAllowed: users.ssoLinkAllowed,
      };
      // The account with this email (case-insensitive) when it is bound to this
      // subject; else the account bound to the subject (its IdP email changed);
      // else the email's account, which the link rules below decide on.
      const [byEmail] = await db
        .select(accountColumns)
        .from(users)
        .where(emailEquals(users.email, email))
        .limit(1);
      const [bySubject] =
        byEmail?.ssoSubject === subject
          ? [byEmail]
          : await db
              .select(accountColumns)
              .from(users)
              .where(eq(users.ssoSubject, subject))
              .limit(1);
      const existingUser = bySubject ?? byEmail;

      if (existingUser != null) {
        if (!existingUser.isActive) {
          await recordAuthAudit(request, {
            kind: 'user',
            accountId: existingUser.id,
            action: 'login_failed',
            method: 'sso',
            reason: 'inactive',
          });
          await reply.redirect('/login?error=sso_account_disabled');
          return;
        }

        // The allowed domains bind every SSO sign-in, not only new accounts.
        if (!ssoEmailDomainAllowed(email, config.allowedDomains)) {
          await recordAuthAudit(request, {
            kind: 'user',
            accountId: existingUser.id,
            action: 'login_failed',
            method: 'sso',
            reason: 'domain_not_allowed',
          });
          await reply.redirect('/login?error=sso_domain_not_allowed');
          return;
        }

        // An account not yet bound to this subject: one bound to another subject is
        // refused, an SSO-created one or one an admin (or the user) allowed is
        // linked now, a password account otherwise needs that link first.
        // The bind waits for the MFA step: a sign-in that never passes it binds nothing.
        const needsLink = existingUser.ssoSubject !== subject;
        if (needsLink) {
          // Only an allowed link binds, SSO-created accounts included, so a
          // cleared binding stays cleared until an admin allows it.
          const linkable = existingUser.ssoSubject == null && existingUser.ssoLinkAllowed;
          if (!linkable) {
            await recordAuthAudit(request, {
              kind: 'user',
              accountId: existingUser.id,
              action: 'login_failed',
              method: 'sso',
              reason:
                existingUser.ssoSubject != null ? 'sso_subject_mismatch' : 'sso_link_required',
            });
            await reply.redirect('/login?error=sso_link_required');
            return;
          }
        }

        // The IdP assertion replaces the password, not the second factor: a
        // user with MFA completes the same challenge as a password login
        // before a session is issued. The pending state travels in the URL
        // fragment, which the browser never sends to a server.
        const mfaPending = await beginOperatorMfa(app, existingUser);
        if (mfaPending != null) {
          // Bound when that MFA challenge or enrollment completes for this account.
          const stepToken =
            'mfaToken' in mfaPending
              ? mfaPending.mfaToken
              : 'enrollmentToken' in mfaPending
                ? mfaPending.enrollmentToken
                : null;
          if (needsLink && stepToken != null) {
            await rememberPendingSsoLink(stepToken, existingUser.id, subject);
          }
          await redirectToMfa(request, reply, existingUser.id, mfaPending, relayState);
          return;
        }

        // No MFA step: bound before the session is issued (a failed bind issues none).
        if (needsLink && !(await linkSsoSubject(existingUser.id, subject, request.log))) {
          await recordAuthAudit(request, {
            kind: 'user',
            accountId: existingUser.id,
            action: 'login_failed',
            method: 'sso',
            reason: 'sso_link_required',
          });
          await reply.redirect('/login?error=sso_link_required');
          return;
        }

        // Issue JWT and set cookies. The SSO sign-in time proves the account
        // for a security change (the `sso` proof) for the next 10 minutes.
        await issueOperatorSession(app, request, reply, {
          ...existingUser,
          ssoAuthAt: Math.floor(Date.now() / 1000),
        });

        await db
          .update(users)
          .set({ lastLoginAt: new Date() })
          .where(eq(users.id, existingUser.id));
        await recordAuthAudit(request, {
          kind: 'user',
          accountId: existingUser.id,
          action: 'login_succeeded',
          method: 'sso',
        });

        await reply.redirect('/');
        return;
      }

      // User not found
      if (!config.autoProvision) {
        await reply.redirect('/login?error=sso_user_not_found');
        return;
      }

      if (!ssoEmailDomainAllowed(email, config.allowedDomains)) {
        await reply.redirect('/login?error=sso_domain_not_allowed');
        return;
      }

      // Auto-provision: validate the default role exists
      if (config.defaultRoleId === '') {
        await reply.redirect('/login?error=sso_config_error');
        return;
      }

      const [defaultRole] = await db
        .select({ id: roles.id, name: roles.name })
        .from(roles)
        .where(eq(roles.id, config.defaultRoleId))
        .limit(1);

      // A stored Fleet Manager default (set around the settings route) never
      // provisions a fleet user: SSO users have the site scope. A stored Finance
      // Manager default never provisions a money role either.
      if (
        defaultRole == null ||
        defaultRole.name === FLEET_MANAGER_ROLE_NAME ||
        defaultRole.name === FINANCE_ROLE_NAME
      ) {
        await reply.redirect('/login?error=sso_config_error');
        return;
      }

      // The account and its role's default permissions are written together:
      // an account without permissions could sign in but see nothing.
      const newUserId = generateId('user');
      const roleDefaults = permissionCatalog.defaultsFor(defaultRole.name);
      const newUser = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(users)
          .values({
            id: newUserId,
            email,
            firstName,
            lastName,
            passwordHash: '', // SSO users have no password
            authSource: 'sso',
            ssoSubject: subject,
            roleId: defaultRole.id,
            isActive: true,
            hasAllSiteAccess: false,
            lastLoginAt: new Date(),
          })
          .returning();
        if (roleDefaults.length > 0) {
          await tx
            .insert(userPermissions)
            .values(roleDefaults.map((permission) => ({ userId: newUserId, permission })))
            .onConflictDoNothing();
        }
        return row;
      });

      if (newUser != null) {
        await writeAudit(
          { table: userAuditLog, idColumn: 'user_id' },
          {
            entityId: newUser.id,
            entityIdSnapshot: newUser.id,
            action: 'created',
            actor: 'system',
            actorLabel: `sso:${config.issuer}`.slice(0, 100),
            after: { ...newUser, permissions: roleDefaults },
            notes: 'auto-provisioned via SSO',
          },
          db,
          request.log,
        );
      }

      // A new account has no MFA: required MFA sends it to set up a method first.
      const newUserMfa = await beginOperatorMfa(app, {
        id: newUserId,
        roleId: defaultRole.id,
        email,
        phone: null,
        firstName,
        language: newUser?.language ?? 'en',
        mfaEnabled: false,
        mfaMethod: null,
        sessionVersion: newUser?.sessionVersion ?? 0,
      });
      if (newUserMfa != null) {
        await redirectToMfa(request, reply, newUserId, newUserMfa, relayState);
        return;
      }

      await issueOperatorSession(app, request, reply, {
        id: newUserId,
        roleId: defaultRole.id,
        sessionVersion: newUser?.sessionVersion ?? 0,
        ssoAuthAt: Math.floor(Date.now() / 1000),
      });
      await recordAuthAudit(request, {
        kind: 'user',
        accountId: newUserId,
        action: 'login_succeeded',
        method: 'sso',
      });

      await reply.redirect('/');
    },
  );
}

/**
 * Sends an SSO login that needs MFA to the login page: the MFA challenge or
 * the MFA setup in the URL fragment, or an error when required MFA has no
 * method to set up or the MFA settings could not be read. No session is issued.
 */
async function redirectToMfa(
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  pending: OperatorMfaPending | OperatorMfaEnrollment | MfaSetupUnavailable | MfaPolicyUnavailable,
  state: string | null,
): Promise<void> {
  if (isMfaPolicyUnavailable(pending)) {
    // requiredMfaEnrollment logged the settings read failure at error.
    await recordAuthAudit(request, {
      kind: 'user',
      accountId: userId,
      action: 'login_failed',
      method: 'sso',
      reason: 'mfa_policy_unavailable',
    });
    await reply.redirect('/login?error=sso_mfa_policy_unavailable');
    return;
  }
  if (isMfaSetupUnavailable(pending)) {
    await recordAuthAudit(request, {
      kind: 'user',
      accountId: userId,
      action: 'login_failed',
      method: 'sso',
      reason: 'mfa_setup_unavailable',
    });
    await reply.redirect('/login?error=sso_mfa_setup_unavailable');
    return;
  }
  await reply.redirect(`/login#${ssoMfaFragment(pending, state)}`);
}

/**
 * The URL fragment that hands an SSO login's MFA pending state to the CSMS
 * login page, which shows the MFA challenge (`sso-mfa.ts` in the CSMS), or
 * the enrollment token of required MFA, which opens the MFA setup page.
 */
export function ssoMfaFragment(
  pending: OperatorMfaPending | OperatorMfaEnrollment,
  state: string | null = null,
): string {
  if ('mfaEnrollmentRequired' in pending) {
    // Required MFA: the login page sends the user to set up MFA with this token.
    const enrollment = new URLSearchParams({
      ssoMfaEnrollmentToken: pending.enrollmentToken,
      ssoMfaEnrollmentMethods: pending.availableMethods.join(','),
    });
    if (state != null) enrollment.set('ssoState', state);
    return enrollment.toString();
  }
  const params = new URLSearchParams({
    ssoMfaToken: pending.mfaToken,
    ssoMfaMethod: pending.mfaMethod,
  });
  if (pending.challengeId != null) params.set('ssoMfaChallengeId', String(pending.challengeId));
  if (pending.sentTo != null) params.set('ssoMfaSentTo', pending.sentTo);
  params.set('ssoMfaFactors', pending.factors.join(','));
  if (pending.mfaMethodDisabled === true) params.set('ssoMfaMethodDisabled', '1');
  if (state != null) params.set('ssoState', state);
  return params.toString();
}

/**
 * The IdP subject of an assertion: its issuer and NameID, or null without a
 * NameID. Stored at an account's first SSO sign-in and matched after.
 */
export function ssoSubjectOf(profile: Record<string, unknown>): string | null {
  const nameId = profile['nameID'];
  if (typeof nameId !== 'string' || nameId.trim() === '') return null;
  const issuer = typeof profile['issuer'] === 'string' ? profile['issuer'] : '';
  return `${issuer}|${nameId}`;
}

function extractAttribute(profile: Record<string, unknown>, key: string): string | null {
  const value = profile[key];
  if (typeof value === 'string') return value;
  // Some IdPs nest attributes under a different path
  // node-saml may expose them at the top level or under profile attributes
  if (value == null) {
    // Try common SAML attribute name patterns
    const altKeys = [
      `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/${key}`,
      `http://schemas.xmlsoap.org/claims/${key}`,
      key.toLowerCase(),
    ];
    for (const alt of altKeys) {
      const altValue = profile[alt];
      if (typeof altValue === 'string') return altValue;
    }
  }
  return null;
}

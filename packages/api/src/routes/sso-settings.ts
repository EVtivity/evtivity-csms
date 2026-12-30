// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, eq, like } from 'drizzle-orm';
import {
  db,
  settings,
  roles,
  users,
  userPermissions,
  clearSsoSettingsCache,
  writeAudit,
  settingAuditLog,
} from '@evtivity/database';
import { encryptString, permissionCatalog, tryParseJson } from '@evtivity/lib';
import { FINANCE_ROLE_NAME, FLEET_MANAGER_ROLE_NAME } from '@evtivity/lib/user-access-scope';
import { decryptForRead, readSettingsWithSecretFlags } from '../lib/settings-crypto.js';
import { saveCheckedSettings, type SettingWrite } from '../lib/checked-settings.js';
import { refuseUnmeantFields, zodSchema } from '../lib/zod-schema.js';
import { successResponse, itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize } from '../middleware/rbac.js';
import { config as apiConfig } from '../lib/config.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { canGrantPermissions } from '../lib/user-management-scope.js';
import { factorProof } from '../lib/mfa-factor-proof.js';
import {
  SESSION_PROOF_ERROR_CODES,
  isApiKeyRequest,
  requireSessionProof,
  sessionProofErrorFields,
} from '../lib/session-proof.js';
import { isEmailDomain, isSsoEntryPoint, ssoValueIsChecked } from '@evtivity/lib/sso-settings';
import { readSsoCertificate, ssoCertificateText } from '../lib/sso-certificate.js';
import { sendSecurityNotice } from '../lib/security-notice.js';

// SSO decides who signs in as which operator: company-wide, so a
// site-restricted user gets this 404 before any read or write
// (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_SETTING_NOT_FOUND = {
  error: 'Setting not found',
  code: 'SETTING_NOT_FOUND',
} as const;

const SSO_KEYS = [
  'sso.enabled',
  'sso.provider',
  'sso.entryPoint',
  'sso.issuer',
  'sso.certEnc',
  'sso.autoProvision',
  'sso.defaultRoleId',
  'sso.attributeMapping',
  'sso.allowedDomains',
];

// A field left out keeps its stored value; the rules check the resulting whole.
const ssoSettingsBody = z.object({
  enabled: z.boolean().optional().describe('Enable or disable SSO. Omitted keeps the stored value'),
  provider: z
    .string()
    .optional()
    .describe(
      'Identity provider hint: okta, azure-ad, google-workspace, custom. Omitted keeps the stored one',
    ),
  entryPoint: z
    .string()
    .optional()
    .describe('IdP SSO URL (entry point). Omitted keeps the stored one'),
  issuer: z.string().optional().describe('SP entity ID. Omitted keeps the stored one'),
  cert: z
    .string()
    .optional()
    .describe('IdP X.509 certificate PEM (stored encrypted). Only sent when changed.'),
  autoProvision: z
    .boolean()
    .optional()
    .describe('Auto-create users from SAML assertions. Omitted keeps the stored value'),
  defaultRoleId: z
    .string()
    .optional()
    .describe('Role assigned to auto-provisioned users. Omitted keeps the stored one'),
  attributeMapping: z
    .record(z.string(), z.string())
    .optional()
    .describe('Maps IdP SAML attributes to user fields. Omitted keeps the stored mapping'),
  allowedDomains: z
    .array(z.string().min(1).max(253))
    .max(100)
    .optional()
    .describe(
      'Email domains SSO may sign in or create accounts for (empty: every domain). Omitted keeps the stored list. Recommended: name your company domains.',
    ),
  proof: factorProof
    .optional()
    .describe(
      'Fresh proof of the account, required from a signed-in session (not from an API key) when anything but the provider hint changes: a factor it holds, else its password',
    ),
});

/** The settings the rules check: what a save leaves. */
interface SsoValues {
  enabled: boolean;
  entryPoint: string;
  issuer: string;
  autoProvision: boolean;
  defaultRoleId: string;
  allowedDomains: string[];
}

/** The stored values with the sent ones on top. */
function ssoAfter(stored: Map<string, unknown>, sent: z.infer<typeof ssoSettingsBody>): SsoValues {
  const text = (key: string): string => {
    const value = stored.get(key);
    return typeof value === 'string' ? value : '';
  };
  return {
    enabled: sent.enabled ?? stored.get('sso.enabled') === true,
    entryPoint: (sent.entryPoint ?? text('sso.entryPoint')).trim(),
    issuer: (sent.issuer ?? text('sso.issuer')).trim(),
    autoProvision: sent.autoProvision ?? stored.get('sso.autoProvision') === true,
    defaultRoleId: sent.defaultRoleId ?? text('sso.defaultRoleId'),
    allowedDomains: sent.allowedDomains ?? domainList(stored.get('sso.allowedDomains')),
  };
}

/**
 * What is wrong with the settings, by field. A switched-on single sign-on must be complete,
 * otherwise its button leads nowhere; `ssoValueIsChecked` says which values a save checks.
 */
function ssoFieldErrors(
  body: SsoValues,
  cert: string,
  wasEnabled: boolean,
  changed: ReadonlySet<string>,
): Record<string, string> {
  const { enabled } = body;
  const checks = (...keys: string[]): boolean =>
    ssoValueIsChecked(
      { enabled, wasEnabled },
      keys.some((key) => changed.has(key)),
    );
  const fields: Record<string, string> = {};
  const entryPoint = body.entryPoint.trim();
  if (checks('sso.entryPoint') && (enabled || entryPoint !== '') && !isSsoEntryPoint(entryPoint)) {
    fields['entryPoint'] = 'The web address of the identity provider must be an https URL';
  }
  if (checks('sso.issuer') && enabled && body.issuer.trim() === '') {
    fields['issuer'] = 'The service provider entity ID is required';
  }
  if (checks('sso.certEnc') && readSsoCertificate(cert) == null) {
    fields['cert'] = cert === '' ? 'The certificate is required' : 'The certificate cannot be read';
  }
  if (
    checks('sso.autoProvision', 'sso.defaultRoleId') &&
    enabled &&
    body.autoProvision &&
    body.defaultRoleId === ''
  ) {
    fields['defaultRoleId'] = 'Creating accounts automatically needs a default role';
  }
  const domains = body.allowedDomains.map((d) => d.trim().toLowerCase());
  const wrong = domains.filter((d) => d !== '' && !isEmailDomain(d));
  if (checks('sso.allowedDomains') && wrong.length > 0) {
    fields['allowedDomains'] = `Not an email domain: ${wrong.join(', ')}`;
  }
  return fields;
}

/** The identity provider fields (the notice says whether one changed). */
const IDP_FIELDS = ['sso.entryPoint', 'sso.issuer', 'sso.certEnc'] as const;

/**
 * The identity provider and account mapping fields an API key may never change:
 * which provider signs in, and which of its users maps to which account.
 */
const SESSION_ONLY_FIELDS = [...IDP_FIELDS, 'sso.attributeMapping'] as const;

/** The allowed domains as a sorted lowercase list (empty: every domain). */
function domainList(value: unknown): string[] {
  return JSON.parse(comparable('sso.allowedDomains', value)) as string[];
}

/** Whether new allowed domains let in an email the stored list refused. */
function widensDomains(stored: unknown, next: unknown): boolean {
  const before = domainList(stored);
  if (before.length === 0) return false;
  const after = domainList(next);
  return after.length === 0 || after.some((d) => !before.includes(d));
}

/** A stored value in the shape the body sends it, for the change comparison. */
function comparable(key: string, value: unknown): string {
  if (key === 'sso.allowedDomains') {
    const list = Array.isArray(value)
      ? value.map(String)
      : typeof value === 'string'
        ? value.split(',')
        : [];
    return JSON.stringify(
      list
        .map((d) => d.trim().toLowerCase())
        .filter((d) => d !== '')
        .sort(),
    );
  }
  if (value == null || value === '') return JSON.stringify(null);
  // Stored as a JSON text: compared by its content, not its spacing.
  if (key === 'sso.attributeMapping' && typeof value === 'string') {
    return JSON.stringify(tryParseJson(value) ?? value);
  }
  return JSON.stringify(value);
}

/**
 * The active users who are told of an SSO change: every all-site user who may
 * change SSO itself (`settings.security:write`).
 */
async function ssoAdminIds(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userPermissions, eq(userPermissions.userId, users.id))
    .where(
      and(
        eq(users.isActive, true),
        eq(users.hasAllSiteAccess, true),
        eq(userPermissions.permission, 'settings.security:write'),
      ),
    );
  return rows.map((r) => r.id);
}

function getEncryptionKey(): string {
  const key = apiConfig.SETTINGS_ENCRYPTION_KEY;
  if (key === '') {
    throw new Error('SETTINGS_ENCRYPTION_KEY environment variable is required');
  }
  return key;
}

export function ssoSettingsRoutes(app: FastifyInstance): void {
  app.get(
    '/sso/settings',
    {
      onRequest: [authorize('settings.security:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get SSO (SAML 2.0) settings',
        description:
          'Returns the stored sso.* settings. The IdP certificate is never returned: sso.certEnc is null and sso.certConfigured says whether one is stored and sso.certExpiresAt when it ends.',
        operationId: 'getSsoSettings',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(z.record(z.string(), z.unknown())),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const rows = await db.select().from(settings).where(like(settings.key, 'sso.%'));
      // The certificate (`sso.certEnc`) is never returned (case 759): null, and
      // sso.certConfigured says whether one is stored.
      const certRow = rows.find((row) => row.key === 'sso.certEnc');
      const cert = certRow != null ? decryptForRead(certRow.key, certRow.value) : null;
      return {
        ...readSettingsWithSecretFlags(rows.filter((row) => SSO_KEYS.includes(row.key))),
        // Null without a certificate, for an unreadable one and for a bare public key.
        'sso.certExpiresAt':
          (typeof cert === 'string' ? readSsoCertificate(cert)?.expiresAt : null)?.toISOString() ??
          null,
      };
    },
  );

  app.put(
    '/sso/settings',
    {
      onRequest: [authorize('settings.security:write')],
      preValidation: [refuseUnmeantFields(ssoSettingsBody)],
      schema: {
        tags: ['Settings'],
        summary: 'Update SSO (SAML 2.0) settings',
        description:
          'A field left out keeps its stored value, and the rules check the resulting settings.',
        operationId: 'updateSsoSettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(ssoSettingsBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Settings that cannot work (details names each field), an unknown default role, or a missing or wrong proof',
            SESSION_PROOF_ERROR_CODES,
            sessionProofErrorFields,
          ),
          403: errorWith(
            'API key changing the identity provider or account mapping, or a role beyond your own',
            [ERROR_CODES.SESSION_REQUIRED, ERROR_CODES.PERMISSIONS_EXCEED_OWN],
          ),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          500: errorWith('Encryption key missing', [ERROR_CODES.ENCRYPTION_KEY_MISSING]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const sent = request.body as z.infer<typeof ssoSettingsBody>;
      // A second try of the check never asks for a one-time code again.
      let proven = false;
      const saved = await saveCheckedSettings('sso.', async (rows) => {
        // The certificate decrypted, to tell what the save changes.
        const stored = new Map([...rows].map(([key, value]) => [key, decryptForRead(key, value)]));
        const body = ssoAfter(stored, sent);
        const sentValues: Record<string, unknown> = {
          'sso.enabled': sent.enabled,
          'sso.provider': sent.provider,
          'sso.entryPoint': sent.entryPoint?.trim(),
          'sso.issuer': sent.issuer?.trim(),
          'sso.autoProvision': sent.autoProvision,
          'sso.defaultRoleId': sent.defaultRoleId,
          'sso.attributeMapping':
            sent.attributeMapping === undefined ? undefined : JSON.stringify(sent.attributeMapping),
        };
        const written: SettingWrite[] = Object.entries(sentValues).flatMap(([key, value]) =>
          value === undefined ? [] : [{ key, value }],
        );
        if (sent.allowedDomains !== undefined) {
          written.push({
            key: 'sso.allowedDomains',
            value: [
              ...new Set(
                sent.allowedDomains.map((d) => d.trim().toLowerCase()).filter((d) => d !== ''),
              ),
            ].sort(),
          });
        }

        const certChanged =
          sent.cert !== undefined && sent.cert !== '' && sent.cert !== stored.get('sso.certEnc');
        const changed = new Set(
          written
            .filter(({ key, value }) => comparable(key, stored.get(key)) !== comparable(key, value))
            .map(({ key }) => key),
        );
        if (certChanged) changed.add('sso.certEnc');

        // An API key must never point SSO at its own identity provider, remap its
        // users onto other accounts, or let in more domains: it could then sign in
        // as any account. Narrowing the domains stays open.
        const allowedDomainsWritten = written.find((w) => w.key === 'sso.allowedDomains');
        if (
          isApiKeyRequest(request) &&
          (SESSION_ONLY_FIELDS.some((key) => changed.has(key)) ||
            (allowedDomainsWritten != null &&
              widensDomains(stored.get('sso.allowedDomains'), allowedDomainsWritten.value)))
        ) {
          await reply.status(403).send({
            error:
              'The identity provider, account mapping and a wider domain list change only from a signed-in session',
            code: 'SESSION_REQUIRED',
          });
          return null;
        }

        // Auto-provisioned users get the role's defaults: no one sets a role that
        // grants more than it holds itself (API key scope included). A role stored before never
        // stops the save that switches single sign-on off.
        if (
          body.defaultRoleId !== '' &&
          ((body.enabled && body.autoProvision) || changed.has('sso.defaultRoleId'))
        ) {
          const [role] = await db
            .select({ name: roles.name })
            .from(roles)
            .where(eq(roles.id, body.defaultRoleId));
          if (role == null) {
            await reply
              .status(400)
              .send({ error: 'Default role does not exist', code: 'VALIDATION_ERROR' });
            return null;
          }
          // A fleet user is set up by an admin with its fleets; SSO never creates one.
          if (role.name === FLEET_MANAGER_ROLE_NAME) {
            await reply.status(400).send({
              error: 'The Fleet Manager role cannot be the default role of SSO users',
              code: 'VALIDATION_ERROR',
              details: { field: 'defaultRoleId' },
            });
            return null;
          }
          // A Finance Manager moves money: an admin sets one up, SSO never creates one.
          if (role.name === FINANCE_ROLE_NAME) {
            await reply.status(400).send({
              error: 'The Finance Manager role cannot be the default role of SSO users',
              code: 'VALIDATION_ERROR',
              details: { field: 'defaultRoleId' },
            });
            return null;
          }
          if (!(await canGrantPermissions(request, permissionCatalog.defaultsFor(role.name)))) {
            await reply.status(403).send({
              error: 'The default role must not grant more than your own permissions',
              code: 'PERMISSIONS_EXCEED_OWN',
              details: { role: role.name },
            });
            return null;
          }
        }

        const cert = certChanged ? sent.cert : stored.get('sso.certEnc');
        const fields = ssoFieldErrors(
          body,
          typeof cert === 'string' ? cert : '',
          stored.get('sso.enabled') === true,
          changed,
        );
        if (Object.keys(fields).length > 0) {
          await reply.status(400).send({
            error: `Invalid single sign-on settings: ${Object.values(fields).join('. ')}`,
            code: 'VALIDATION_ERROR',
            details: fields,
          });
          return null;
        }

        // Who signs in as whom: from a session, every change but the provider hint
        // takes a fresh proof. Checked last, so a refused save
        // never uses up a one-time code.
        const protectedChange = [...changed].some((key) => key !== 'sso.provider');
        if (protectedChange && !proven) {
          if (!(await requireSessionProof(request, reply, sent.proof))) return null;
          proven = true;
        }

        if (certChanged && sent.cert !== undefined) {
          try {
            const encrypted = encryptString(ssoCertificateText(sent.cert), getEncryptionKey());
            written.push({ key: 'sso.certEnc', value: encrypted });
          } catch (err) {
            request.log.error(
              { err, key: 'sso.certEnc' },
              'Encrypting the SSO certificate failed, nothing saved',
            );
            await reply.status(500).send({
              error: 'SETTINGS_ENCRYPTION_KEY not configured on server',
              code: 'ENCRYPTION_KEY_MISSING',
            });
            return null;
          }
        }

        return { written, stored, changed, body };
      });
      if (saved == null) return;
      const { written, stored, changed, body } = saved;
      clearSsoSettingsCache();

      // One setting.updated row per changed key. The certificate counts as changed
      // when it differs from the stored one; its row records only that it is configured.
      const actor = getAuditActor(request);
      await Promise.allSettled(
        written
          .filter(({ key }) => changed.has(key))
          .map(({ key, value }) => {
            const secret = key.endsWith('Enc');
            return writeAudit(
              { table: settingAuditLog, idColumn: 'setting_key' },
              {
                entityId: key,
                entityIdSnapshot: key,
                action: 'updated',
                ...actor,
                before: secret
                  ? { key, configured: stored.has(key) }
                  : { key, value: stored.get(key) ?? null },
                after: secret ? { key, configured: true } : { key, value },
              },
              db,
              request.log,
            );
          }),
      );
      if (changed.size > 0) {
        const idpChanged = IDP_FIELDS.some((key) => changed.has(key));
        // Fail-open: the change stands, a lost notice is logged.
        void ssoAdminIds()
          .then((ids) => {
            for (const userId of ids) {
              sendSecurityNotice(
                { userId },
                'security.SsoSettingsChanged',
                { idpChanged, ssoEnabled: body.enabled, autoProvision: body.autoProvision },
                request.log,
              );
            }
          })
          .catch((err: unknown) => {
            request.log.warn({ err }, 'SSO change notice recipients failed, the change stands');
          });
      }
      return { success: true };
    },
  );
}

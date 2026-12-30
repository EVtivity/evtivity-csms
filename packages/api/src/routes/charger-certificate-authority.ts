// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The authority that signs the certificates chargers sign in with: created here or imported,
// replaced the same way. Company-wide, from a signed-in session with a fresh proof only. No route
// returns the private key, and no error, log line or audit row names any part of it.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { inArray } from 'drizzle-orm';
import { client, db, settingAuditLog, settings, writeAudit } from '@evtivity/database';
import { decryptSettingOrNull, encryptString, publishChargerTrustChanged } from '@evtivity/lib';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { MAX_TRUSTED_AUTHORITIES } from '@evtivity/lib/charger-authority-limit';
import { LC_OPERATOR_CA_SETTING_KEY } from '@evtivity/lib/local-controller';
import {
  CHARGER_CA_PROBLEMS,
  MAX_ORGANIZATION_LENGTH,
  checkImportedChargerCa,
  describeLocalContractCa,
  generateChargerCa,
  parseLcOperatorCa,
  parseLocalContractCa,
  type ImportedChargerCa,
} from '@evtivity/ocpp';
import {
  AUTHORITY_AUDIT_KEY,
  listChargerAuthorities,
  stopTrustingChargerAuthority,
  storeChargerAuthority,
  type ChargerAuthority,
  type NewAuthority,
} from '@evtivity/services/charger-authority';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { certificatesOnly, keepCertificatesOnly } from '../lib/certificate-only.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { getUserSiteIds, requireAllSiteAccess } from '../lib/site-access.js';
import { factorProof } from '../lib/mfa-factor-proof.js';
import {
  SESSION_PROOF_ERROR_CODES,
  isApiKeyRequest,
  requireSessionProof,
  sessionProofErrorFields,
} from '../lib/session-proof.js';
import { config } from '../lib/config.js';
import { allServedHosts } from '../lib/local-controller-dns.js';
import { PNC_LOCAL_CA_KEY } from './pnc-local.js';
import {
  READINESS_CHECKS,
  READINESS_REASONS,
  chargerCertificateReadiness,
  type ReadinessCheck,
} from '../services/charger-certificate-readiness.js';

export const ALL_SITES_SETTING_NOT_FOUND = {
  error: 'Setting not found',
  code: 'SETTING_NOT_FOUND',
} as const;

const IMPORT_PROBLEMS = [...CHARGER_CA_PROBLEMS, 'used_elsewhere', 'stored', 'not_rsa'] as const;
type ImportProblem = (typeof IMPORT_PROBLEMS)[number];

const authorityItem = z
  .object({
    id: z.string().describe('Authority ID'),
    status: z
      .enum(['signing', 'trusted', 'removed'])
      .describe('signing: signs and is trusted. trusted: only trusted. removed: neither'),
    source: z.enum(['generated', 'imported']).describe('Created by the CSMS or imported'),
    rsaOnly: z.boolean().describe('Signs only for chargers that know only RSA'),
    signsByHand: z
      .boolean()
      .describe('Its private key is not in the CSMS: an operator signs each request'),
    keyType: z.enum(['ec', 'rsa']).describe('The kind of its private key'),
    organizationName: z.string().describe('Organization in the certificates it signs'),
    subject: z.string().describe('Subject distinguished name'),
    serialNumber: z.string().describe('Serial number (hex)'),
    fingerprint: z.string().describe('SHA-256 fingerprint of its certificate'),
    validFrom: z.string().describe('Validity start (ISO 8601)'),
    validTo: z.string().describe('Validity end (ISO 8601)'),
    certificate: z.string().describe('Its certificate and the ones above it, PEM (public)'),
    createdAt: z.string().describe('When it was stored (ISO 8601)'),
    removedAt: z.string().nullable().describe('When the CSMS stopped trusting it (ISO 8601)'),
    stations: z.number().int().describe('Stations whose current certificate it signed'),
    lastCertificateEnds: z
      .string()
      .nullable()
      .describe('When the last of these certificates ends (ISO 8601)'),
    onlyWayIn: z
      .number()
      .int()
      .describe('Stations that can sign in only with a certificate it signed'),
    mayStillSwitch: z
      .number()
      .int()
      .describe('Stations that may still switch to security profile 3 with a certificate of it'),
  })
  .loose();
const authorityList = z.object({ data: z.array(authorityItem) }).loose();

const readiness = z
  .object({
    ready: z.boolean().describe('Whether chargers can get certificates now'),
    signsByHand: z
      .boolean()
      .describe('The operators sign the requests of the chargers outside of the CSMS'),
    checks: z.array(
      z
        .object({
          check: z.enum(READINESS_CHECKS),
          state: z
            .enum(['ok', 'waiting', 'warning', 'problem'])
            .describe('waiting and problem keep certificates from working'),
          reason: z.enum(READINESS_REASONS).nullable(),
          detail: z
            .string()
            .nullable()
            .describe(
              'The web address, or for users of all sites the OCPP server processes it is about',
            ),
        })
        .loose(),
    ),
  })
  .loose();

export const proofField = factorProof
  .optional()
  .describe('Fresh proof of the account, required from a signed-in session');
const organizationName = z
  .string()
  .min(1)
  .max(MAX_ORGANIZATION_LENGTH)
  .regex(/\S/)
  .describe('Organization written into every certificate it signs');
const rsaOnly = z
  .boolean()
  .default(false)
  .describe(
    'For chargers that know only RSA, beside the authority for all others. It must be an RSA authority',
  );
const createBody = z.object({ organizationName, rsaOnly, proof: proofField });

const importFields = {
  organizationName,
  rsaOnly,
  certificate: z.string().min(1).max(16384).describe('PEM certificate of the authority, one'),
  chain: z
    .array(z.string().min(1).max(16384))
    .max(5)
    .default([])
    .describe('The certificates above it up to its root, PEM, one in each entry; none for a root'),
  privateKey: z
    .string()
    .max(16384)
    .optional()
    .describe(
      'PEM private key of the authority. Without it an operator signs each request outside of the CSMS',
    ),
  password: z
    .string()
    .max(1024)
    .optional()
    .describe('Password of an encrypted private key; used once, never stored'),
};
const checkBody = z.object(importFields);
const importBody = z.object({ ...importFields, proof: proofField });
/** Refuses a private key in the fields for certificates: only its own field may hold it. */
function keepPublicParts(body: z.infer<typeof checkBody>): void {
  keepCertificatesOnly(body, 'certificate');
  body.chain = body.chain.map(certificatesOnly);
}

const checkResult = z
  .object({
    problem: z.enum(IMPORT_PROBLEMS).nullable().describe('Why it cannot be imported'),
    subject: z.string().nullable(),
    issuer: z.string().nullable(),
    fingerprint: z.string().nullable(),
    validTo: z.string().nullable(),
    hasNameConstraints: z
      .boolean()
      .nullable()
      .describe('Whether it excludes any host names, as an authority the CSMS creates does'),
  })
  .loose();
const seenCount = z.number().int().min(0);
const stopBody = z.object({
  onlyWayIn: seenCount.describe('onlyWayIn of the list, as the person confirmed it'),
  mayStillSwitch: seenCount.describe('mayStillSwitch of the list, as the person confirmed it'),
  proof: proofField,
});
const idParams = z.object({
  id: ID_PARAMS.chargerCertificateAuthorityId.describe('Authority ID'),
});

const trustErrors = {
  400: errorWith(
    'Invalid authority, or a missing or wrong proof',
    [...SESSION_PROOF_ERROR_CODES, ERROR_CODES.CHARGER_CA_INVALID, ERROR_CODES.CERTIFICATE_ONLY],
    {
      ...sessionProofErrorFields,
      problem: z.enum(IMPORT_PROBLEMS).optional().describe('Why it cannot be imported'),
    },
  ),
  403: errorWith('API key changing the authority', [
    ERROR_CODES.INSUFFICIENT_PERMISSIONS,
    ERROR_CODES.SESSION_REQUIRED,
  ]),
  404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
};
const writeErrors = {
  ...trustErrors,
  500: errorWith('Encryption key missing', [ERROR_CODES.ENCRYPTION_KEY_MISSING]),
};
const NOT_STORED = errorWith(
  'The authority is stored already, or the CSMS trusts as many as a Local Controller takes (details.limit)',
  [ERROR_CODES.CHARGER_CA_EXISTS, ERROR_CODES.CHARGER_CA_LIMIT_REACHED],
);

function view({ chain, certificate, ...rest }: ChargerAuthority): z.infer<typeof authorityItem> {
  const key = new X509Certificate(certificate).publicKey.asymmetricKeyType;
  return {
    ...rest,
    keyType: key === 'rsa' ? 'rsa' : 'ec',
    certificate: [certificate, chain].filter((pem) => pem != null).join('\n'),
    validFrom: rest.validFrom.toISOString(),
    validTo: rest.validTo.toISOString(),
    createdAt: rest.createdAt.toISOString(),
    removedAt: rest.removedAt?.toISOString() ?? null,
    lastCertificateEnds: rest.lastCertificateEnds?.toISOString() ?? null,
  };
}

async function readAll(): Promise<z.infer<typeof authorityList>> {
  return { data: (await listChargerAuthorities(client)).map(view) };
}

/** The names of the OCPP server processes say how the CSMS is installed. */
const withoutProcessNames = (check: ReadinessCheck): ReadinessCheck =>
  check.check === 'tls' || check.check === 'trust' ? { ...check, detail: null } : check;

/** An API key is refused: it cannot give the fresh proof a person gives. */
async function refuseApiKey(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (!isApiKeyRequest(request)) return false;
  await reply.status(403).send({
    error: 'What the chargers trust changes only from a signed-in session',
    code: 'SESSION_REQUIRED',
  });
  return true;
}

/**
 * Who may change what the chargers trust: all sites, a signed-in session, a fresh proof. True when it
 * may go on.
 */
export async function mayChangeTrust(
  request: FastifyRequest,
  reply: FastifyReply,
  proof: z.infer<typeof proofField>,
): Promise<boolean> {
  if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return false;
  if (await refuseApiKey(request, reply)) return false;
  return requireSessionProof(request, reply, proof);
}

/** The checks of every write here, in order. True when it may go on. */
async function mayWrite(
  request: FastifyRequest,
  reply: FastifyReply,
  proof: z.infer<typeof proofField>,
): Promise<boolean> {
  if (!(await mayChangeTrust(request, reply, proof))) return false;
  if (config.SETTINGS_ENCRYPTION_KEY !== '') return true;
  await reply.status(500).send({
    error: 'SETTINGS_ENCRYPTION_KEY not configured',
    code: 'ENCRYPTION_KEY_MISSING',
  });
  return false;
}

/**
 * The certificates of the other authorities the CSMS runs: the one of the Local Controllers signs
 * server certificates, the one of Plug and Charge contracts. Neither may sign for chargers too.
 */
async function otherAuthorities(): Promise<X509Certificate[]> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [LC_OPERATOR_CA_SETTING_KEY, PNC_LOCAL_CA_KEY]));
  return rows.flatMap(({ key, value }) => {
    const json = decryptSettingOrNull(value, config.SETTINGS_ENCRYPTION_KEY);
    if (json == null) return [];
    if (key === LC_OPERATOR_CA_SETTING_KEY) {
      const ca = parseLcOperatorCa(json);
      return ca == null ? [] : [new X509Certificate(ca.certificate)];
    }
    const ca = parseLocalContractCa(json);
    return ca == null
      ? []
      : describeLocalContractCa(ca).map((entry) => new X509Certificate(entry.certificate));
  });
}

async function checkImport(
  body: z.infer<typeof checkBody>,
): Promise<{ ca: ImportedChargerCa } | { problem: ImportProblem }> {
  const checked = await checkImportedChargerCa(body);
  if ('problem' in checked) return checked;
  const { publicKey } = new X509Certificate(checked.ca.certificate);
  if ((await otherAuthorities()).some((other) => other.publicKey.equals(publicKey))) {
    return { problem: 'used_elsewhere' };
  }
  const known = (await listChargerAuthorities(client)).some(
    (stored) => stored.fingerprint === checked.ca.fingerprint,
  );
  if (known) return { problem: 'stored' };
  return body.rsaOnly && publicKey.asymmetricKeyType !== 'rsa' ? { problem: 'not_rsa' } : checked;
}

const auditFields = (
  ca: Pick<NewAuthority, 'subject' | 'fingerprint' | 'validTo' | 'source' | 'rsaOnly'>,
) => ({
  subject: ca.subject,
  source: ca.source,
  rsaOnly: ca.rsaOnly,
  fingerprint: ca.fingerprint,
  validTo: ca.validTo.toISOString(),
});

/** Tells the OCPP servers and the open pages; the event has no site, so only all-site users get it. */
async function authoritiesChanged(request: FastifyRequest): Promise<void> {
  await publishChargerTrustChanged(getPubSub(), request.log);
  announceCsmsEvent('certificate:authority', {
    eventType: 'certificate.changed',
    stationId: null,
    siteId: null,
    sessionId: null,
  });
}

/** Stores it, audits it without the private key and tells the OCPP servers. False after the 409. */
async function store(
  request: FastifyRequest,
  reply: FastifyReply,
  made: Omit<NewAuthority, 'privateKeyEnc'> & { privateKey: string | null },
): Promise<boolean> {
  const { privateKey, ...authority } = made;
  const before = (await listChargerAuthorities(client)).find(
    (ca) => ca.status === 'signing' && ca.rsaOnly === authority.rsaOnly,
  );
  const { userId } = request.user as JwtPayload;
  const stored = await storeChargerAuthority(
    client,
    {
      ...authority,
      privateKeyEnc:
        privateKey == null ? null : encryptString(privateKey, config.SETTINGS_ENCRYPTION_KEY),
    },
    userId,
  );
  if (stored === 'exists') {
    await reply
      .status(409)
      .send({ error: 'This authority is or was stored already', code: 'CHARGER_CA_EXISTS' });
    return false;
  }
  if (stored === 'too_many') {
    await reply.status(409).send({
      error: 'The CSMS trusts as many authorities as a Local Controller takes',
      code: 'CHARGER_CA_LIMIT_REACHED',
      details: { limit: MAX_TRUSTED_AUTHORITIES },
    });
    return false;
  }
  const none = { subject: null, source: null, rsaOnly: null, fingerprint: null, validTo: null };
  await writeAudit<unknown, unknown>(
    { table: settingAuditLog, idColumn: 'setting_key' },
    {
      entityId: AUTHORITY_AUDIT_KEY,
      entityIdSnapshot: AUTHORITY_AUDIT_KEY,
      action: 'updated',
      ...getAuditActor(request),
      before: before == null ? none : auditFields(before),
      after: { ...auditFields(authority), signsByHand: privateKey == null },
    },
    db,
    request.log,
  );
  await authoritiesChanged(request);
  return true;
}

export function chargerCertificateAuthorityRoutes(app: FastifyInstance): void {
  app.get(
    '/settings/charger-certificate-authority',
    {
      onRequest: [authorize('settings.system:read')],
      schema: {
        tags: ['Settings'],
        summary: 'List the authorities of the charger certificates',
        description:
          'The certificate authorities that sign the client certificates of chargers (security profile 3), newest first, with the stations that depend on each. Certificates only: a private key is never returned.',
        operationId: 'listChargerCertificateAuthorities',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(authorityList),
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      return readAll();
    },
  );

  app.get(
    '/certificates/readiness',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'Check the setup of charger certificates',
        description:
          'Whether chargers can get certificates now, and what is missing: encrypted connections, the web address of the chargers, whether they reach the OCPP server directly, the root of the server certificate, the authority, and whether every OCPP server process trusts it. The CSMS opens one TLS connection to its own configured web address (OCPP_STATION_TLS_URL) and sends nothing on it.',
        operationId: 'getChargerCertificateReadiness',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(readiness) },
      },
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;
      const found = await chargerCertificateReadiness();
      if ((await getUserSiteIds(userId)) == null) return found;
      return { ...found, checks: found.checks.map(withoutProcessNames) };
    },
  );

  app.post(
    '/settings/charger-certificate-authority',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Create an authority for charger certificates',
        description:
          'Makes an ECDSA P-384 authority valid for 10 years that signs the certificates of chargers from now on, or with rsaOnly an RSA one that signs only for chargers that know only RSA. It excludes the host names the CSMS serves. The one before stays trusted. The private key is stored encrypted and never returned. Takes a fresh proof from a signed-in session; an API key is refused.',
        operationId: 'createChargerCertificateAuthority',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createBody),
        response: { 200: itemResponse(authorityList), ...writeErrors, 409: NOT_STORED },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createBody>;
      if (!(await mayWrite(request, reply, body.proof))) return;
      const made = await generateChargerCa(
        body.organizationName,
        await allServedHosts(),
        new Date(),
        {
          rsa: body.rsaOnly,
        },
      );
      const stored = await store(request, reply, {
        ...made,
        source: 'generated',
        rsaOnly: body.rsaOnly,
        organizationName: body.organizationName.trim(),
        chain: null,
      });
      return stored ? readAll() : undefined;
    },
  );

  app.post(
    '/settings/charger-certificate-authority/check',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Check an authority before importing it',
        description:
          'Says whether the authority can sign charger certificates, and what it is. Stores nothing. An API key is refused.',
        operationId: 'checkChargerCertificateAuthority',
        security: [{ bearerAuth: [] }],
        body: zodSchema(checkBody),
        response: {
          200: itemResponse(checkResult),
          403: writeErrors[403],
          404: writeErrors[404],
        },
      },
    },
    async (request, reply): Promise<z.infer<typeof checkResult> | undefined> => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      if (await refuseApiKey(request, reply)) return;
      const body = request.body as z.infer<typeof checkBody>;
      keepPublicParts(body);
      const checked = await checkImport(body);
      if ('problem' in checked) {
        return {
          problem: checked.problem,
          subject: null,
          issuer: null,
          fingerprint: null,
          validTo: null,
          hasNameConstraints: null,
        };
      }
      const { subject, issuer, fingerprint, validTo, hasNameConstraints } = checked.ca;
      return {
        problem: null,
        subject,
        issuer,
        fingerprint,
        validTo: validTo.toISOString(),
        hasNameConstraints,
      };
    },
  );

  app.put(
    '/settings/charger-certificate-authority',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Import an authority for charger certificates',
        description:
          'Stores an authority of the company with its private key, encrypted; it signs the certificates of chargers from now on, and the one before stays trusted. It must be allowed to sign certificates, belong to the private key, be valid for at least 13 months and come with the certificates above it up to its root. Without its private key an operator signs each request outside of the CSMS and uploads the certificate. Takes a fresh proof from a signed-in session; an API key is refused.',
        operationId: 'importChargerCertificateAuthority',
        security: [{ bearerAuth: [] }],
        body: zodSchema(importBody),
        response: { 200: itemResponse(authorityList), ...writeErrors, 409: NOT_STORED },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof importBody>;
      keepPublicParts(body);
      if (!(await mayWrite(request, reply, body.proof))) return;
      const checked = await checkImport(body);
      if ('problem' in checked && checked.problem !== 'stored') {
        await reply.status(400).send({
          error: 'This authority cannot be imported',
          code: 'CHARGER_CA_INVALID',
          problem: checked.problem,
        });
        return;
      }
      if ('problem' in checked) {
        await reply
          .status(409)
          .send({ error: 'This authority is or was stored already', code: 'CHARGER_CA_EXISTS' });
        return;
      }
      const stored = await store(request, reply, {
        ...checked.ca,
        source: 'imported',
        rsaOnly: body.rsaOnly,
      });
      return stored ? readAll() : undefined;
    },
  );

  app.post(
    '/settings/charger-certificate-authority/:id/stop-trusting',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Stop trusting a replaced authority',
        description:
          'Every certificate it signed is refused from now on, and the connections opened with one are closed. Stations without another way to sign in stay out until somebody changes them on site (onlyWayIn in the list). Cannot be undone. The authority that signs must be replaced first, except the one for chargers that know only RSA. Works without the encryption key of the settings. Takes a fresh proof from a signed-in session; an API key is refused.',
        operationId: 'stopTrustingChargerCertificateAuthority',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(stopBody),
        response: {
          200: itemResponse(authorityList),
          ...trustErrors,
          404: errorWith('Authority not found', [
            ERROR_CODES.CHARGER_CA_NOT_FOUND,
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
          409: errorWith(
            'The authority signs, or other numbers of chargers depend on it than confirmed (details)',
            [ERROR_CODES.CHARGER_CA_SIGNING, ERROR_CODES.CERTIFICATE_COUNT_CHANGED],
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof stopBody>;
      // No encryption key needed: a lost one is a reason to stop trusting.
      if (!(await mayChangeTrust(request, reply, body.proof))) return;
      const result = await stopTrustingChargerAuthority(client, id, body, getAuditActor(request));
      if (result === 'not_found') {
        await reply
          .status(404)
          .send({ error: 'Authority not found', code: 'CHARGER_CA_NOT_FOUND' });
        return;
      }
      if (result === 'signing') {
        await reply.status(409).send({
          error: 'Replace the authority that signs before you stop trusting it',
          code: 'CHARGER_CA_SIGNING',
        });
        return;
      }
      if (result !== 'stopped') {
        await reply.status(409).send({
          error: 'Another number of chargers depends on the authority now',
          code: 'CERTIFICATE_COUNT_CHANGED',
          details: { ...result },
        });
        return;
      }
      await authoritiesChanged(request);
      return readAll();
    },
  );
}

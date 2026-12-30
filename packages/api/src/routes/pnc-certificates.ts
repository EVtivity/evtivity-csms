// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, and, count, getTableColumns, inArray, sql as dsql, isNull } from 'drizzle-orm';
import type { AnyColumn, SQL } from 'drizzle-orm';
import {
  client,
  db,
  pkiCaCertificates,
  pkiCsrRequests,
  stationCertificates,
  writeAudit,
  certificateAuditLog,
  isPncEnabled,
  certificateInstalls,
  chargingStations,
  inOperatorStation,
} from '@evtivity/database';
import { getAuditActor } from '../lib/audit-actor.js';
import { keepCertificatesOnly } from '../lib/certificate-only.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { LC_CERTIFICATE_TYPE } from '@evtivity/lib/local-controller';
import { awaitPubSubReply, PNC_COMMANDS_CHANNEL, PNC_COMMAND_RESULTS_CHANNEL } from '@evtivity/lib';
import { HAND_SIGN_PROBLEMS, acceptHandSignedCertificate, csrSubject } from '@evtivity/ocpp';
import type { PncCommand, PncCommandResult } from '@evtivity/lib';
import { paginationQuery } from '../lib/pagination.js';
import {
  caCertificateListSort,
  csrRequestListSort,
  stationCertificateListSort,
} from '../lib/sorts/certificate-list-sort.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import {
  checkStationSiteAccess,
  getUserSiteIds,
  requireAllSiteAccess,
} from '../lib/site-access.js';
import type { JwtPayload } from '../plugins/auth.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';

import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { routePath } from '../plugins/encoded-path-guard.js';

// The V2G root trust store serves every station: changing it is company-wide,
// so a site-restricted user gets this 404 before any write
// (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_CA_CERT_NOT_FOUND = {
  error: 'CA certificate not found',
  code: 'CA_CERT_NOT_FOUND',
} as const;
// OCPP 2.1 InstallCertificateUseEnumType + V2G CertificateUseEnumType
const PKI_CERTIFICATE_TYPES = [
  'V2GRootCertificate',
  'MORootCertificate',
  'CSMSRootCertificate',
  'V2GCertificateChain',
  'ManufacturerRootCertificate',
  'OEMRootCertificate',
  'ChargingStationCertificate',
] as const;

/** The certificates a station asks for: OCPP CertificateSigningUseEnumType, and the Local Controller one. */
const REQUESTED_CERTIFICATE_TYPES = [
  'ChargingStationCertificate',
  'V2GCertificate',
  'V2G20Certificate',
  LC_CERTIFICATE_TYPE,
] as const;

const caCertItem = z
  .object({
    id: z.number().int().min(1).describe('CA certificate ID'),
    certificateType: z.enum(PKI_CERTIFICATE_TYPES).describe('Certificate type'),
    certificate: z.string().max(20000).describe('PEM-encoded certificate'),
    serialNumber: z.string().max(255).nullable().describe('Certificate serial number'),
    issuer: z.string().max(500).nullable().describe('Issuer distinguished name'),
    subject: z.string().max(500).nullable().describe('Subject distinguished name'),
    validFrom: z.string().nullable().describe('Validity start timestamp (ISO 8601)'),
    validTo: z.string().nullable().describe('Validity end timestamp (ISO 8601)'),
    hashAlgorithm: z
      .enum(['SHA256', 'SHA384', 'SHA512'])
      .nullable()
      .describe('Hash algorithm used'),
    issuerNameHash: z
      .string()
      .max(255)
      .nullable()
      .describe('Hash of the issuer distinguished name'),
    issuerKeyHash: z.string().max(255).nullable().describe('Hash of the issuer public key'),
    status: z.enum(['active', 'expired', 'revoked']).describe('Certificate status'),
    source: z
      .enum(['manual_upload', 'hubject', 'station'])
      .nullable()
      .describe('Certificate source'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
  })
  .loose();

const csrItem = z
  .object({
    id: z.number().int().min(1).describe('CSR request ID'),
    stationId: z.string().nullable().describe('Charging station ID associated with this CSR'),
    stationOcppId: z.string().nullable().describe('OCPP station ID of the station that asked'),
    subject: z.string().nullable().describe('Subject the station asks the certificate for'),
    csr: z.string().max(20000).describe('PEM-encoded certificate signing request'),
    certificateType: z.enum(REQUESTED_CERTIFICATE_TYPES).describe('Certificate type requested'),
    requestId: z.number().int().min(0).nullable().describe('OCPP request ID from the station'),
    status: z
      .enum(['pending', 'submitted', 'signed', 'rejected', 'expired'])
      .describe('CSR status'),
    signedCertificateChain: z
      .string()
      .max(40000)
      .nullable()
      .describe('PEM-encoded signed certificate chain (when signed)'),
    providerReference: z
      .string()
      .max(255)
      .nullable()
      .describe('Reference ID from the PKI provider'),
    errorMessage: z.string().max(1000).nullable().describe('Error message if signing failed'),
    stationStatus: z
      .enum(['sent', 'installed', 'refused'])
      .nullable()
      .describe(
        'What the station said to the signed certificate: sent (no answer yet), installed or refused; null while none was sent, and for requests signed before v0.1.57',
      ),
    stationStatusReason: z
      .string()
      .nullable()
      .describe('The reason the station gave for refusing the certificate'),
    endsInstallation: z
      .boolean()
      .describe('An open certificate installation waits for this request: Reject ends it'),
    submittedAt: z
      .string()
      .nullable()
      .describe('Timestamp when CSR was submitted to provider (ISO 8601)'),
    completedAt: z
      .string()
      .nullable()
      .describe('Timestamp when CSR processing completed (ISO 8601)'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
  })
  .loose();

const stationCertItem = z
  .object({
    id: z.number().int().min(1).describe('Station certificate ID'),
    stationId: z.string().describe('Charging station ID'),
    stationOcppId: z.string().nullable().describe('OCPP station ID of the station'),
    certificateType: z.enum(PKI_CERTIFICATE_TYPES).describe('Certificate type'),
    certificate: z.string().max(20000).describe('PEM-encoded certificate'),
    serialNumber: z.string().max(255).nullable().describe('Certificate serial number'),
    issuer: z.string().max(500).nullable().describe('Issuer distinguished name'),
    subject: z.string().max(500).nullable().describe('Subject distinguished name'),
    validFrom: z.string().nullable().describe('Validity start timestamp (ISO 8601)'),
    validTo: z.string().nullable().describe('Validity end timestamp (ISO 8601)'),
    hashAlgorithm: z
      .enum(['SHA256', 'SHA384', 'SHA512'])
      .nullable()
      .describe('Hash algorithm used'),
    issuerNameHash: z
      .string()
      .max(255)
      .nullable()
      .describe('Hash of the issuer distinguished name'),
    issuerKeyHash: z.string().max(255).nullable().describe('Hash of the issuer public key'),
    parentCaId: z.number().int().min(1).nullable().describe('FK to parent CA certificate'),
    source: z
      .enum(['manual_upload', 'hubject', 'station'])
      .nullable()
      .describe('Certificate source'),
    status: z.enum(['active', 'expired', 'revoked']).describe('Certificate status'),
    confirmedAt: z
      .string()
      .nullable()
      .describe(
        'When the station accepted the certificate or signed in with it; null while it was only sent',
      ),
    refusedByStation: z
      .boolean()
      .describe('Revoked because the station refused it, not by a person'),
    revokedReason: z
      .string()
      .nullable()
      .optional()
      .describe('Why it ended; not_listed: the station listed its root certificates without it'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
  })
  .loose();

const caCertQuery = paginationQuery.extend({
  certificateType: z.enum(PKI_CERTIFICATE_TYPES).optional().describe('Filter by certificate type'),
  status: z
    .enum(['active', 'expired', 'revoked'])
    .optional()
    .describe('Filter by certificate status'),
  ...caCertificateListSort.query,
});

const csrQuery = paginationQuery.extend({
  status: z
    .enum(['pending', 'submitted', 'signed', 'rejected', 'expired'])
    .optional()
    .describe('Filter by CSR status'),
  stationId: ID_PARAMS.stationId.optional().describe('Filter by charging station ID'),
  certificateType: z
    .enum(REQUESTED_CERTIFICATE_TYPES)
    .optional()
    .describe('Filter by certificate type'),
  signable: z
    .enum(['true', 'false'])
    .optional()
    .describe(
      'true leaves out the requests the authority of the CSMS may not sign: their name, key or number is not allowed',
    ),
  ...csrRequestListSort.query,
});

const stationCertQuery = paginationQuery.extend({
  stationId: ID_PARAMS.stationId.optional().describe('Filter by charging station ID'),
  status: z
    .enum(['active', 'expired', 'revoked'])
    .optional()
    .describe('Filter by certificate status'),
  ...stationCertificateListSort.query,
});

const uploadCaCertBody = z.object({
  certificate: z.string().min(1).max(20000).describe('PEM-encoded certificate'),
  certificateType: z.enum(PKI_CERTIFICATE_TYPES).describe('Certificate type'),
  source: z
    .enum(['manual_upload', 'hubject', 'station'])
    .optional()
    .describe('Certificate source (defaults to manual_upload)'),
});

const signCsrBody = z.object({
  signedCertificateChain: z
    .string()
    .min(1)
    .max(40000)
    .describe('PEM-encoded signed certificate chain'),
});

const idParams = z.object({ id: z.coerce.number().int().min(1).describe('Resource ID') });

/**
 * Tells the OCPP servers to drop their cached CA certificates (contract
 * certificate validation) after an upload or delete. Non-critical: the
 * cache expires within 60 s anyway.
 */
// The OCPP server fetches the roots from the provider (Hubject's EST endpoint
// has its own request timeout) and stores them before replying.
const ROOT_REFRESH_TIMEOUT_MS = 30_000;

const rootRefreshResult = z
  .object({
    success: z.literal(true),
    fetched: z.number().int().describe('Certificates the PKI provider returned'),
    added: z
      .number()
      .int()
      .describe('Root certificates stored by this refresh (already stored roots are skipped)'),
  })
  .loose();

/**
 * Asks the OCPP server, which holds the PKI providers, to refresh the root
 * certificates, and waits for its reply. Null when no OCPP server replied.
 */
async function requestRootCertificateRefresh(): Promise<PncCommandResult | null> {
  const pubsub = getPubSub();
  const command: PncCommand = { commandId: crypto.randomUUID(), action: 'refreshRootCertificates' };
  return awaitPubSubReply<PncCommandResult>(pubsub, {
    replyChannel: PNC_COMMAND_RESULTS_CHANNEL,
    commandId: command.commandId,
    timeoutMs: ROOT_REFRESH_TIMEOUT_MS,
    send: () => pubsub.publish(PNC_COMMANDS_CHANNEL, JSON.stringify(command)),
  });
}

async function invalidateCaCertificateCache(log: FastifyBaseLogger): Promise<void> {
  try {
    await getPubSub().publish('cache_invalidate', JSON.stringify({ cache: 'pkiCaCertificates' }));
  } catch (err: unknown) {
    log.warn({ err }, 'Failed to publish CA certificate cache invalidation');
  }
}

/**
 * Condition that keeps rows whose station column points to a station at one of
 * `siteIds`. Rows without a station and unsited stations drop out, so a
 * site-restricted user sees only certificates of its own sites. `siteIds`
 * must not be empty.
 */
function stationInSites(stationIdColumn: AnyColumn, siteIds: string[]): SQL {
  return inArray(
    stationIdColumn,
    db
      .select({ id: chargingStations.id })
      .from(chargingStations)
      .where(inArray(chargingStations.siteId, siteIds)),
  );
}

function sameCertificate(pem: string, certificate: crypto.X509Certificate): boolean {
  try {
    return new crypto.X509Certificate(pem).fingerprint256 === certificate.fingerprint256;
  } catch {
    // fail-open: a stored text that does not parse is no duplicate
    return false;
  }
}

const CHARGER_CERTIFICATE_TYPE = 'ChargingStationCertificate';

/** An open run asked for this request, so the station waits for its certificate. */
const ENDS_INSTALLATION = dsql<boolean>`${pkiCsrRequests.status} = 'pending'
  AND ${pkiCsrRequests.certificateType} = ${CHARGER_CERTIFICATE_TYPE} AND EXISTS (
    SELECT 1 FROM ${certificateInstalls} i
    WHERE i.station_id = ${pkiCsrRequests.stationId} AND i.kind <> 'server_root'
      AND i.state NOT IN ('done', 'failed', 'cancelled') AND i.requested_at <= ${pkiCsrRequests.updatedAt}
  )`;

/**
 * Whether the caller holds the permissions of an installation, for a request that lets a charger
 * in or ends one; false after the 403.
 */
async function mayInstall(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  for (const permission of ['stations:write', 'settings.stationConfig:write']) {
    if (await requestHasPermission(request, permission)) continue;
    await reply
      .status(403)
      .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
    return false;
  }
  return true;
}

/** Without Plug and Charge only the requests for the certificate a charger signs in with exist. */
const shownType = async (type: string): Promise<boolean> =>
  type === CHARGER_CERTIFICATE_TYPE || (await isPncEnabled());

/** A CSR the user may act on: its type is shown, it has a station and the station is in scope. */
async function csrInScope(
  { stationId, certificateType }: { stationId: string | null; certificateType: string },
  userId: string,
): Promise<boolean> {
  if (!(await shownType(certificateType))) return false;
  if ((await getUserSiteIds(userId)) == null) return true;
  if (stationId == null) return false;
  return checkStationSiteAccess(stationId, userId);
}

/**
 * Whether a route exists only while Plug and Charge is on: not its settings, and not the requests,
 * whose routes leave out every type but the certificate a charger signs in with (`shownType`).
 */
export const needsPnc = (url: string): boolean =>
  url.startsWith('/v1/pnc/') &&
  !url.startsWith('/v1/pnc/settings') &&
  !url.startsWith('/v1/pnc/csr-requests');

export function pncCertificateRoutes(app: FastifyInstance): void {
  // Gate the entire PnC certificate API on the pnc.enabled feature flag.
  // Certificate routes return 403 PNC_DISABLED when the feature is off.
  // Settings routes are exempt and registered separately in pnc-settings.ts,
  // so operators can still configure the provider while PnC is disabled.
  // Without this gate, an operator with certificates:write can still manage
  // CA certs and CSRs even after PnC has been disabled. The requests of chargers for the
  // certificate they sign in with (security profile 3) have nothing to do with Plug and Charge:
  // their routes stay open and leave out every other type (`shownType`).
  app.addHook('preHandler', async (request, reply) => {
    const url = routePath(request);
    if (!needsPnc(url)) return;
    const enabled = await isPncEnabled();
    if (!enabled) {
      await reply.status(403).send({
        error: 'Plug and Charge is disabled',
        code: 'PNC_DISABLED',
      });
    }
  });

  // --- CA Certificates ---

  app.get(
    '/pnc/ca-certificates',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['PnC'],
        summary: 'List CA certificates',
        operationId: 'listPncCaCertificates',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(caCertQuery),
        response: { 200: paginatedResponse(caCertItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof caCertQuery>;
      const offset = (query.page - 1) * query.limit;

      const conditions = [];
      if (query.certificateType != null) {
        conditions.push(eq(pkiCaCertificates.certificateType, query.certificateType));
      }
      if (query.status != null) {
        conditions.push(eq(pkiCaCertificates.status, query.status));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [rows, [countResult]] = await Promise.all([
        db
          .select()
          .from(pkiCaCertificates)
          .where(where)
          .orderBy(...caCertificateListSort.orderBy(query))
          .limit(query.limit)
          .offset(offset),
        db.select({ count: count() }).from(pkiCaCertificates).where(where),
      ]);

      return { data: rows, total: countResult?.count ?? 0 } satisfies PaginatedResponse<
        (typeof rows)[number]
      >;
    },
  );

  app.post(
    '/pnc/ca-certificates',
    {
      onRequest: [authorize('certificates:write')],
      schema: {
        tags: ['PnC'],
        summary: 'Upload a CA certificate',
        operationId: 'uploadPncCaCertificate',
        security: [{ bearerAuth: [] }],
        body: zodSchema(uploadCaCertBody),
        response: {
          200: itemResponse(caCertItem),
          400: errorWith('Invalid certificate', [
            ERROR_CODES.CERTIFICATE_EXPIRED,
            ERROR_CODES.CERTIFICATE_ONLY,
            ERROR_CODES.CERTIFICATE_UNREADABLE,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('CA certificate not found', [ERROR_CODES.CA_CERT_NOT_FOUND]),
          409: errorWith('The certificate is stored already', [ERROR_CODES.CA_CERTIFICATE_EXISTS]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_CA_CERT_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof uploadCaCertBody>;
      keepCertificatesOnly(body, 'certificate');

      // Parse the PEM up front and extract metadata (serial, issuer, subject,
      // validity window, hashes) so list responses match the declared Zod
      // shape instead of returning null for every field. The earlier code
      // accepted any 1-20000 char blob and stored it without checking, which
      // also let malformed pastes propagate to InstallCertificate.
      let parsed: crypto.X509Certificate;
      try {
        parsed = new crypto.X509Certificate(body.certificate);
      } catch (err) {
        request.log.debug({ err }, 'Uploaded CA certificate did not parse, refusing it');
        await reply.status(400).send({
          error: 'certificate is not a valid PEM-encoded X.509 certificate',
          code: 'CERTIFICATE_UNREADABLE',
        });
        return;
      }

      const validFrom = new Date(parsed.validFrom);
      const validTo = new Date(parsed.validTo);

      if (validTo <= new Date()) {
        await reply
          .status(400)
          .send({ error: 'The certificate is expired', code: 'CERTIFICATE_EXPIRED' });
        return;
      }

      // The same certificate is stored once per type. The lock holds back a
      // second upload of it until this one is stored.
      const row = await db.transaction(async (tx) => {
        await tx.execute(
          dsql`SELECT pg_advisory_xact_lock(hashtext(${`ca-certificate-${parsed.fingerprint256}`}))`,
        );
        const stored = await tx
          .select({ certificate: pkiCaCertificates.certificate })
          .from(pkiCaCertificates)
          .where(
            and(
              eq(pkiCaCertificates.certificateType, body.certificateType),
              eq(pkiCaCertificates.serialNumber, parsed.serialNumber),
            ),
          );
        if (stored.some((c) => sameCertificate(c.certificate, parsed))) return null;
        const [inserted] = await tx
          .insert(pkiCaCertificates)
          .values({
            certificateType: body.certificateType,
            certificate: body.certificate,
            source: body.source ?? 'manual_upload',
            serialNumber: parsed.serialNumber,
            issuer: parsed.issuer,
            subject: parsed.subject,
            validFrom: Number.isNaN(validFrom.getTime()) ? null : validFrom,
            validTo: Number.isNaN(validTo.getTime()) ? null : validTo,
            // OCSP-spec hashes (issuer Name DER hash, issuer SPKI hash) are
            // not derivable from the X509Certificate API without ASN.1
            // re-encoding, and they're not consulted by the OCSP flow on our
            // side anyway — stations include their own hashes in the
            // GetCertificateStatus OcspRequestData. Leave null rather than
            // populate with a wrong-shape hash.
          })
          .returning();
        return inserted;
      });
      if (row === null) {
        await reply.status(409).send({
          error: 'This CA certificate is stored already',
          code: 'CA_CERTIFICATE_EXISTS',
        });
        return;
      }

      if (row != null) {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: certificateAuditLog, idColumn: 'certificate_id' },
          {
            entityId: String(row.id),
            entityIdSnapshot: String(row.id),
            action: 'ca_certificate_added',
            ...actor,
            after: row,
          },
          db,
          request.log,
        );
        await invalidateCaCertificateCache(request.log);
      }

      return row;
    },
  );

  app.delete(
    '/pnc/ca-certificates/:id',
    {
      onRequest: [authorize('certificates:write')],
      schema: {
        tags: ['PnC'],
        summary: 'Delete a CA certificate',
        operationId: 'deletePncCaCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: successResponse,
          404: errorWith('CA certificate not found', [ERROR_CODES.CA_CERT_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_CA_CERT_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof idParams>;

      const [deleted] = await db
        .delete(pkiCaCertificates)
        .where(eq(pkiCaCertificates.id, id))
        .returning({ id: pkiCaCertificates.id });

      if (deleted == null) {
        await reply
          .status(404)
          .send({ error: 'CA certificate not found', code: 'CA_CERT_NOT_FOUND' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: certificateAuditLog, idColumn: 'certificate_id' },
        {
          entityId: null,
          entityIdSnapshot: String(deleted.id),
          action: 'ca_certificate_deleted',
          ...actor,
        },
        db,
        request.log,
      );
      await invalidateCaCertificateCache(request.log);

      return { success: true };
    },
  );

  // --- CSR Requests ---

  app.get(
    '/pnc/csr-requests',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['PnC'],
        summary: 'List CSR requests',
        description:
          'Without Plug and Charge only the requests for the certificate a charger signs in with (ChargingStationCertificate).',
        operationId: 'listPncCsrRequests',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(csrQuery),
        response: { 200: paginatedResponse(csrItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof csrQuery>;
      const offset = (query.page - 1) * query.limit;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return { data: [], total: 0 };

      const conditions = [];
      if (siteIds != null) {
        conditions.push(stationInSites(pkiCsrRequests.stationId, siteIds));
      }
      if (query.status != null) {
        conditions.push(eq(pkiCsrRequests.status, query.status));
      }
      if (query.certificateType != null) {
        conditions.push(eq(pkiCsrRequests.certificateType, query.certificateType));
      }
      if (query.signable === 'true') conditions.push(isNull(pkiCsrRequests.refusal));
      if (!(await isPncEnabled())) {
        conditions.push(eq(pkiCsrRequests.certificateType, CHARGER_CERTIFICATE_TYPE));
      }
      if (query.stationId != null) {
        conditions.push(eq(pkiCsrRequests.stationId, query.stationId));
      } else {
        // The fleet list leaves out conformance test stations. A list for
        // one station (the conformance runner's lookup) names it.
        conditions.push(inOperatorStation(pkiCsrRequests.stationId));
      }

      const where = and(...conditions);

      const [rows, [countResult]] = await Promise.all([
        db
          .select({
            ...getTableColumns(pkiCsrRequests),
            stationOcppId: chargingStations.stationId,
            endsInstallation: ENDS_INSTALLATION,
          })
          .from(pkiCsrRequests)
          .leftJoin(chargingStations, eq(chargingStations.id, pkiCsrRequests.stationId))
          .where(where)
          .orderBy(...csrRequestListSort.orderBy(query))
          .limit(query.limit)
          .offset(offset),
        db.select({ count: count() }).from(pkiCsrRequests).where(where),
      ]);

      return {
        data: rows.map((row) => ({ ...row, subject: csrSubject(row.csr) })),
        total: countResult?.count ?? 0,
      } satisfies PaginatedResponse<(typeof rows)[number]>;
    },
  );

  app.post(
    '/pnc/csr-requests/:id/sign',
    {
      onRequest: [authorize('certificates:write')],
      schema: {
        tags: ['PnC'],
        summary: 'Sign a CSR request',
        description:
          'Sends the operator-supplied PEM certificate to the station (CertificateSigned with the requestId of its SignCertificate request). The certificate must carry the public key of the request and be valid now. It is stored before it is sent, so the station can sign in with it even when its answer is lost; the answer shows in stationStatus. A certificate the authority of the CSMS signed must carry the name of the charger and no host name; while an installation of the charger is open, that sends it, on security profile 3 when no car charges and the charger may reconnect. A request for the certificate a charger signs in with needs stations:write and settings.stationConfig:write too, as an installation does; one of a blocked charger, or one a charger made without a password (security profile 0), is refused. A request already signed can be signed again until the station installed its certificate. Returns 404 for any other request.',
        operationId: 'signPncCsrRequest',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(signCsrBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Invalid signed certificate',
            [
              ERROR_CODES.CERTIFICATE_EXPIRED,
              ERROR_CODES.CERTIFICATE_NOT_YET_VALID,
              ERROR_CODES.CERTIFICATE_CHAIN_ORDER,
              ERROR_CODES.CERTIFICATE_NOT_ALLOWED,
              ERROR_CODES.CERTIFICATE_NOT_FOR_REQUEST,
              ERROR_CODES.CERTIFICATE_ONLY,
              ERROR_CODES.CERTIFICATE_UNREADABLE,
              ERROR_CODES.VALIDATION_ERROR,
            ],
            {
              problem: z
                .enum(HAND_SIGN_PROBLEMS)
                .optional()
                .describe('What is wrong with a certificate that is not allowed'),
            },
          ),
          403: errorWith('A certificate a charger signs in with needs more permissions', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          409: errorWith('The certificate was revoked', [ERROR_CODES.CERTIFICATE_REVOKED]),
          404: errorWith('Csr not found', [ERROR_CODES.CSR_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof signCsrBody>;
      keepCertificatesOnly(body, 'signedCertificateChain');

      const [csrRow] = await db
        .select({
          stationId: pkiCsrRequests.stationId,
          certificateType: pkiCsrRequests.certificateType,
        })
        .from(pkiCsrRequests)
        .where(eq(pkiCsrRequests.id, id));

      const { userId } = request.user as JwtPayload;
      if (csrRow == null || !(await csrInScope(csrRow, userId))) {
        await reply.status(404).send({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
        return;
      }
      // The certificate lets the charger in: the permissions of an installation.
      if (
        csrRow.certificateType === CHARGER_CERTIFICATE_TYPE &&
        !(await mayInstall(request, reply))
      ) {
        return;
      }
      // A Local Controller server certificate is signed only on its
      // controller page, which checks its DNS name, key and validity (plan 8.3).
      if (csrRow.certificateType === LC_CERTIFICATE_TYPE) {
        await reply.status(400).send({
          error: 'Sign a Local Controller certificate on its Local Controller page',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const result = await acceptHandSignedCertificate(client, getPubSub(), {
        csrId: id,
        certificateChain: body.signedCertificateChain,
      });
      if (typeof result !== 'string') {
        await reply.status(400).send({
          error: 'This certificate cannot be used for the charger',
          code: 'CERTIFICATE_NOT_ALLOWED',
          problem: result.problem,
        });
        return;
      }
      switch (result) {
        case 'not_open':
          await reply.status(404).send({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
          return;
        case 'not_a_certificate':
          await reply.status(400).send({
            error: 'signedCertificateChain is not a valid PEM-encoded certificate',
            code: 'CERTIFICATE_UNREADABLE',
          });
          return;
        case 'other_key':
          await reply.status(400).send({
            error: 'The certificate does not belong to this request: its public key differs',
            code: 'CERTIFICATE_NOT_FOR_REQUEST',
          });
          return;
        case 'expired':
          await reply
            .status(400)
            .send({ error: 'The certificate is expired', code: 'CERTIFICATE_EXPIRED' });
          return;
        case 'wrong_order':
          await reply.status(400).send({
            error: "The station's certificate must come first in the chain",
            code: 'CERTIFICATE_CHAIN_ORDER',
          });
          return;
        case 'not_yet_valid':
          await reply
            .status(400)
            .send({ error: 'The certificate is not valid yet', code: 'CERTIFICATE_NOT_YET_VALID' });
          return;
        case 'revoked':
          await reply
            .status(409)
            .send({ error: 'The certificate was revoked', code: 'CERTIFICATE_REVOKED' });
          return;
        case 'sent':
          break;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: certificateAuditLog, idColumn: 'certificate_id' },
        {
          entityId: String(id),
          entityIdSnapshot: String(id),
          action: 'csr_signed',
          ...actor,
          after: { certificateType: csrRow.certificateType },
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  app.post(
    '/pnc/csr-requests/:id/reject',
    {
      onRequest: [authorize('certificates:write')],
      schema: {
        tags: ['PnC'],
        summary: 'Reject a pending CSR request',
        description:
          'Marks the pending CSR rejected. Nothing is sent to the station: OCPP has no rejection message, so a station that gets no CertificateSigned resends its SignCertificate request. A request an open installation waits for (endsInstallation) needs stations:write and settings.stationConfig:write too, as Cancel does: the installation ends with it. Returns 404 if the CSR is not pending.',
        operationId: 'rejectPncCsrRequest',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: successResponse,
          403: errorWith('Ending an installation needs more permissions', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Csr not found', [ERROR_CODES.CSR_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const { userId } = request.user as JwtPayload;

      // Check the CSR's station site before changing anything.
      const [csrRow] = await db
        .select({
          stationId: pkiCsrRequests.stationId,
          certificateType: pkiCsrRequests.certificateType,
          endsInstallation: ENDS_INSTALLATION,
        })
        .from(pkiCsrRequests)
        .where(and(eq(pkiCsrRequests.id, id), eq(pkiCsrRequests.status, 'pending')));
      if (csrRow == null || !(await csrInScope(csrRow, userId))) {
        await reply.status(404).send({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
        return;
      }
      if (csrRow.endsInstallation && !(await mayInstall(request, reply))) return;

      const [updated] = await db
        .update(pkiCsrRequests)
        .set({
          status: 'rejected',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(pkiCsrRequests.id, id), eq(pkiCsrRequests.status, 'pending')))
        .returning({ id: pkiCsrRequests.id });

      if (updated == null) {
        await reply.status(404).send({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: certificateAuditLog, idColumn: 'certificate_id' },
        {
          entityId: String(updated.id),
          entityIdSnapshot: String(updated.id),
          action: 'csr_rejected',
          ...actor,
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // --- Station Certificates (global list for PnC management page) ---

  app.get(
    '/pnc/station-certificates',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['PnC'],
        summary: 'List station certificates',
        operationId: 'listPncStationCertificates',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(stationCertQuery),
        response: { 200: paginatedResponse(stationCertItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof stationCertQuery>;
      const offset = (query.page - 1) * query.limit;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return { data: [], total: 0 };

      const conditions = [];
      if (siteIds != null) {
        conditions.push(stationInSites(stationCertificates.stationId, siteIds));
      }
      if (query.stationId != null) {
        conditions.push(eq(stationCertificates.stationId, query.stationId));
      } else {
        // The fleet list leaves out conformance test stations; a list for
        // one station names it.
        conditions.push(inOperatorStation(stationCertificates.stationId));
      }
      if (query.status != null) {
        conditions.push(eq(stationCertificates.status, query.status));
      }

      const where = and(...conditions);

      const [rows, [countResult]] = await Promise.all([
        db
          .select({
            ...getTableColumns(stationCertificates),
            stationOcppId: chargingStations.stationId,
          })
          .from(stationCertificates)
          .leftJoin(chargingStations, eq(chargingStations.id, stationCertificates.stationId))
          .where(where)
          .orderBy(...stationCertificateListSort.orderBy(query))
          .limit(query.limit)
          .offset(offset),
        db.select({ count: count() }).from(stationCertificates).where(where),
      ]);

      return { data: rows, total: countResult?.count ?? 0 } satisfies PaginatedResponse<
        (typeof rows)[number]
      >;
    },
  );

  // --- Refresh Root Certificates ---

  app.post(
    '/pnc/refresh-root-certificates',
    {
      onRequest: [authorize('certificates:write')],
      schema: {
        tags: ['PnC'],
        summary: 'Refresh root certificates from provider',
        description:
          'With Hubject as the PKI provider, the OCPP server fetches the V2G root certificates it publishes and stores the self-signed roots not yet in pki_ca_certificates, in any status, so a revoked root is not re-added. Used to pick up newly issued or rotated roots without manual upload. The providers Manual and Local Contract CA publish none, so fetched is 0. Returns the number fetched and added, or 502 when the provider call fails or no OCPP server replies within 30 seconds.',
        operationId: 'refreshPncRootCertificates',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(rootRefreshResult),
          404: errorWith('CA certificate not found', [ERROR_CODES.CA_CERT_NOT_FOUND]),
          502: errorWith('The PKI provider refresh failed or no OCPP server replied', [
            ERROR_CODES.PKI_ROOT_REFRESH_FAILED,
          ]),
        },
      },
      // Each refresh fans out to the configured PKI provider (e.g., a
      // metered Hubject endpoint). Without a per-user rate limit a stuck
      // operator UI or a quick double-click can rapid-fire requests and
      // burn through the upstream quota.
      config: {
        rateLimit: {
          max: 3,
          timeWindow: '1 minute',
          keyGenerator: (request) => {
            const userId = (request.user as unknown as Record<string, unknown> | undefined)?.[
              'userId'
            ];
            return typeof userId === 'string' ? userId : request.ip;
          },
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_CA_CERT_NOT_FOUND))) return;
      let result: PncCommandResult | null;
      try {
        result = await requestRootCertificateRefresh();
      } catch (err: unknown) {
        request.log.error({ err }, 'Root certificate refresh request failed');
        result = null;
      }
      if (result == null || result.error != null) {
        if (result?.error != null) {
          request.log.warn({ error: result.error }, 'Root certificate refresh failed');
        }
        await reply.status(502).send({
          error: 'Root certificate refresh from the PKI provider failed',
          code: 'PKI_ROOT_REFRESH_FAILED',
        });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: certificateAuditLog, idColumn: 'certificate_id' },
        {
          entityId: null,
          entityIdSnapshot: 'root_refresh',
          action: 'root_certificates_refreshed',
          ...actor,
          after: { fetched: result.fetched, added: result.added },
        },
        db,
        request.log,
      );
      if (result.added > 0) {
        await invalidateCaCertificateCache(request.log);
      }

      return { success: true, fetched: result.fetched, added: result.added };
    },
  );
}

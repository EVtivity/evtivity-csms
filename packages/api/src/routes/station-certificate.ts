// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificate one charger signs in with: its status and installation, Install Certificate,
// Renew Now, Cancel, Check Again and Revoke Certificate. What may start and what may be cancelled
// is decided by the functions the worker decides with (certificate-install-step.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { certificateAuditLog, client, db, writeAudit, stationAuditLog } from '@evtivity/database';
import {
  OCPP201_NETWORK_INTERFACES,
  publishChargerTrustChanged,
  publishStationDisconnect,
} from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import {
  allowExpiredCertificate,
  cancelCertificateInstall,
  checkStationCertificateSupport,
  openCertificateInstall,
  readInstallStart,
  revokeStationCertificates,
  startCertificateInstall,
} from '@evtivity/services/certificate-install';
import type { InstallStart } from '@evtivity/services/certificate-install';
import { cancellable } from '@evtivity/services/certificate-install-step';
import type { InstallProgress, InstallState } from '@evtivity/services/certificate-install-step';
import { CERTIFICATE_DEVICE_SQL } from '@evtivity/services/certificate-devices';
import type { CertificateDevice } from '@evtivity/services/certificate-devices';
import type { Permission } from '@evtivity/lib';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import type { ErrorCode } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { checkStationSiteAccess } from '../lib/site-access.js';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import {
  certificateDeviceView,
  certificateDeviceViewSchema,
} from '../services/certificate-device-view.js';

const stationParams = z.object({ id: ID_PARAMS.stationId.describe('Station ID') });
const installBody = z.object({
  ocppInterface: z
    .enum(OCPP201_NETWORK_INTERFACES)
    .optional()
    .describe('Network interface of the new network profile; required for OCPP 2.0.1'),
});

const time = z.string().nullable();
const runView = z
  .object({
    id: z.string(),
    kind: z
      .enum(['install', 'renewal', 'server_root'])
      .describe('server_root: brings a root certificate, no certificate of the charger'),
    state: z
      .enum([
        'queued',
        'preparing',
        'requested',
        'signed',
        'installed',
        'switching',
        'returning',
        'not_back',
        'done',
        'failed',
        'cancelled',
      ])
      .describe('done, failed and cancelled are final; every other state is open'),
    reason: z.string().nullable().describe('Why it waits or how it ended, as a code'),
    detail: z.string().nullable().describe('The words of the station'),
    cancellable: z.boolean(),
    awaySince: time.describe(
      'Since when the station is offline in the middle of its change to the certificate',
    ),
    keepsProfile: z
      .boolean()
      .describe('The station was told to use security profile 3 and may do so at any start'),
    keepsCertificate: z.boolean().describe('The station accepted the certificate and holds it'),
    startedBy: z.enum(['operator', 'batch', 'automatic', 'setup_code']),
    startedByName: z.string().nullable(),
    authorityName: z.string().nullable().describe('Subject of the authority that signed'),
    certificateValidTo: time,
    createdAt: z.string(),
    stateSince: z.string(),
    requestedAt: time,
    signedAt: time,
    installedAt: time,
    finishedAt: time,
  })
  .loose();
const view = z
  .object({
    device: certificateDeviceViewSchema,
    securityProfile: z.number().int(),
    ocppProtocol: z.enum(['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1']),
    support: z
      .enum(['unknown', 'supported', 'not_supported'])
      .describe('Whether the station has certificate functions; unknown until it was asked'),
    supportCheckedAt: time,
    problem: z.string().nullable().describe('Why no installation can start now, as a code'),
    needsInterface: z.boolean().describe('The start needs the network interface (OCPP 2.0.1)'),
    trustsServer: z.boolean().describe('It is connected over TLS to the OCPP server itself'),
    charging: z.boolean(),
    activeCertificates: z
      .number()
      .int()
      .describe('Certificates that are not revoked, expired ones included'),
    canAllowExpired: z
      .boolean()
      .describe('Its certificate of this CSMS has expired: Allow Expired Certificate works'),
    expiredAllowedUntil: time.describe(
      'Allow Expired Certificate: until then the charger may sign in with its expired certificate, only to renew it',
    ),
    run: runView.nullable().describe('The open installation, else the last one'),
  })
  .loose();

const NOT_FOUND = { error: 'Station not found', code: 'STATION_NOT_FOUND' } as const;

interface Row extends CertificateDevice, Record<string, unknown> {
  securityProfile: number;
  support: 'unknown' | 'supported' | 'not_supported';
  supportCheckedAt: string | null;
  activeCertificates: number;
  expiredAllowedUntil: string | null;
  /** The charger signed in with its certificate at least once. */
  certificateUsed: boolean;
}
interface LastRun extends Record<string, unknown> {
  id: string;
  kind: 'install' | 'renewal' | 'server_root';
  state: InstallState;
  reason: string | null;
  detail: string | null;
  progress: InstallProgress;
  started_by: 'operator' | 'batch' | 'automatic' | 'setup_code';
  user_id: string | null;
  started_by_name: string | null;
  authority_name: string | null;
  valid_to: string | null;
  confirmed: boolean;
  created_at: string;
  state_since: string;
  requested_at: string | null;
  signed_at: string | null;
  installed_at: string | null;
  finished_at: string | null;
}

const iso = (value: string | null): string | null =>
  value == null ? null : new Date(value).toISOString();

function viewOfRun(run: LastRun): z.infer<typeof runView> {
  const { progress } = run;
  return {
    id: run.id,
    kind: run.kind,
    state: run.state,
    reason: run.reason,
    detail: run.detail,
    cancellable: cancellable(run),
    awaySince: iso(progress.awaySince ?? null),
    keepsProfile:
      progress.mayHoldProfile === true ||
      (progress.prioritySent === true && progress.oldListBack !== true),
    keepsCertificate: run.confirmed,
    startedBy: run.started_by,
    startedByName: run.started_by_name,
    authorityName: run.authority_name,
    certificateValidTo: iso(run.valid_to),
    createdAt: new Date(run.created_at).toISOString(),
    stateSince: new Date(run.state_since).toISOString(),
    requestedAt: iso(run.requested_at),
    signedAt: iso(run.signed_at),
    installedAt: iso(run.installed_at),
    finishedAt: iso(run.finished_at),
  };
}

/** Everything the card of one charger or Local Controller shows: what it signs in with. */
async function read(request: FastifyRequest, id: string): Promise<z.infer<typeof view> | null> {
  const [[row], runs, start] = await Promise.all([
    db.execute<Row>(sql`
      WITH controller_cert AS (
        SELECT NULL::text AS station_id, NULL::timestamptz AS valid_to,
               NULL::timestamptz AS renewed_at WHERE false
      )
      SELECT d.*, cs.security_profile AS "securityProfile", cs.certificate_support AS support,
             cs.certificate_support_checked_at AS "supportCheckedAt",
             (
               SELECT count(*)::int FROM station_certificates sc
               WHERE sc.station_id = cs.id AND sc.status <> 'revoked'
                 AND sc.certificate_type = 'ChargingStationCertificate'
             ) AS "activeCertificates",
             (
               SELECT max(sc.expired_allowed_until) FROM station_certificates sc
               WHERE sc.station_id = cs.id AND sc.status <> 'revoked'
                 AND sc.expired_allowed_until > now() AND sc.id = d."certificateId"
             ) AS "expiredAllowedUntil",
             EXISTS (
               SELECT 1 FROM station_certificates sc
               WHERE sc.id = d."certificateId" AND sc.last_used_at IS NOT NULL
             ) AS "certificateUsed"
      FROM ${sql.raw(CERTIFICATE_DEVICE_SQL)} JOIN charging_stations cs ON cs.id = d.id
      WHERE d.id = ${id}
    `),
    db.execute<LastRun>(sql`
      SELECT i.*, i.reason_detail AS detail, a.subject AS authority_name, sc.valid_to,
             sc.confirmed_at IS NOT NULL AND NOT sc.refused_by_station AS confirmed,
             nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') AS started_by_name
      FROM certificate_installs i
      LEFT JOIN users u ON u.id = i.user_id
      LEFT JOIN station_certificates sc ON sc.id = i.certificate_id
      LEFT JOIN charger_certificate_authorities a ON a.id = sc.authority_id
      -- The end of a root run says nothing about the certificate.
      WHERE i.station_id = ${id}
        AND (i.kind <> 'server_root' OR i.state NOT IN ('done', 'failed', 'cancelled'))
      ORDER BY i.created_at DESC, i.id DESC LIMIT 1
    `),
    readInstallStart(client, id),
  ]);
  if (row == null || start == null) return null;
  // A user of all sites is no name for a user of one.
  const [shown] = await hideInvisibleUsers(request, runs, ['user_id']);
  const run = shown?.user_id === null ? { ...shown, started_by_name: null } : shown;
  const problem = problemOf(start, row.notSupported);
  return {
    device: certificateDeviceView(row),
    securityProfile: row.securityProfile,
    ocppProtocol: start.protocol,
    support: row.support,
    supportCheckedAt: iso(row.supportCheckedAt),
    problem,
    needsInterface: start.needsInterface,
    trustsServer: start.trustsServer,
    charging: start.charging,
    activeCertificates: row.activeCertificates,
    canAllowExpired:
      row.health === 'expired' &&
      row.renewal === 'csms' &&
      row.certificateUsed &&
      // Without a renewal it would only be let in, and out again.
      problem == null &&
      row.expiredAllowedUntil == null,
    expiredAllowedUntil: iso(row.expiredAllowedUntil),
    // An offline charger is not looked at before it is back, so its run has no reason yet.
    run:
      run == null
        ? null
        : viewOfRun(
            run.state === 'queued' && !start.online
              ? { ...run, reason: 'waiting_for_connection' }
              : run,
          ),
  };
}

/** The station said that it has no certificate functions, until its next firmware. */
const problemOf = (
  start: InstallStart,
  notSupported: CertificateDevice['notSupported'],
): string | null => start.problem ?? (notSupported === 'not_supported' ? notSupported : null);

/** The error of a start the page would not have offered. */
const PROBLEM_CODES: Record<string, ErrorCode> = {
  no_authority: ERROR_CODES.CHARGER_CA_NOT_CONFIGURED,
  tls_address_missing: ERROR_CODES.OCPP_TLS_NOT_READY,
  server_root_unknown: ERROR_CODES.OCPP_TLS_NOT_READY,
  address_ends_encryption: ERROR_CODES.OCPP_TLS_NOT_READY,
  address_other_host: ERROR_CODES.OCPP_TLS_NOT_READY,
  gateway_ends_encryption: ERROR_CODES.OCPP_TLS_NOT_READY,
  profile_change_pending: ERROR_CODES.SECURITY_PROFILE_CHANGE_PENDING,
};

const cannotStart = (reply: FastifyReply, problem: string): FastifyReply =>
  reply.status(409).send({
    error: `No certificate can be installed on this station: ${problem}`,
    code: PROBLEM_CODES[problem] ?? ERROR_CODES.CERTIFICATE_NOT_SUPPORTED,
    reason: problem,
  });

/**
 * A run changes the security profile of the station, so every write takes the permission of station
 * configuration beside certificates:write.
 */
const MAY_CHANGE = [
  'certificates:write',
  'stations:write',
  'settings.stationConfig:write',
] as const satisfies readonly Permission[];

async function inScope(
  request: FastifyRequest,
  reply: FastifyReply,
  stationId: string,
): Promise<boolean> {
  const { userId } = request.user as JwtPayload;
  if (await checkStationSiteAccess(stationId, userId)) return true;
  await reply.status(404).send(NOT_FOUND);
  return false;
}

async function sendView(
  request: FastifyRequest,
  reply: FastifyReply,
  id: string,
): Promise<FastifyReply> {
  const found = await read(request, id);
  return found == null ? reply.status(404).send(NOT_FOUND) : reply.send(found);
}

const FORBIDDEN = errorWith(
  'Installing needs certificates:write, stations:write and settings.stationConfig:write',
  [ERROR_CODES.INSUFFICIENT_PERMISSIONS],
);
const STATION_404 = errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]);

export function stationCertificateRoutes(app: FastifyInstance): void {
  app.get(
    '/stations/:id/certificate-install',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'Get the certificate a charger signs in with and its installation',
        description:
          'The status of the certificate, why no installation can start now, and the open or last installation with its steps.',
        operationId: 'getStationCertificateInstall',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: { 200: itemResponse(view), 404: STATION_404 },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      if (!(await inScope(request, reply, id))) return;
      return sendView(request, reply, id);
    },
  );

  app.post(
    '/stations/:id/certificate-install',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        tags: ['Certificates'],
        summary: 'Install or renew the certificate of a charger',
        description:
          'Starts the installation of a client certificate signed by the authority of the CSMS, or its renewal on security profile 3. The worker moves it forward: the charger makes its own private key, gets the certificate, and changes to security profile 3 when no car charges. The old way to sign in stays open until the charger has signed in with the certificate. An offline charger starts when it is back.',
        operationId: 'installStationClientCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        body: zodSchema(installBody),
        response: {
          200: itemResponse(view),
          400: errorWith('Network interface missing', [ERROR_CODES.VALIDATION_ERROR]),
          403: FORBIDDEN,
          404: STATION_404,
          409: errorWith(
            'The installation cannot start',
            [
              ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
              ERROR_CODES.CERTIFICATE_NOT_SUPPORTED,
              ERROR_CODES.CHARGER_CA_NOT_CONFIGURED,
              ERROR_CODES.OCPP_TLS_NOT_READY,
              ERROR_CODES.SECURITY_PROFILE_CHANGE_PENDING,
            ],
            { reason: z.string().optional().describe('The problem as the GET names it') },
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { ocppInterface } = request.body as z.infer<typeof installBody>;
      if (!(await inScope(request, reply, id))) return;
      const now = await read(request, id);
      if (now == null) return reply.status(404).send(NOT_FOUND);
      if (now.problem != null) {
        return cannotStart(reply, now.problem);
      }
      if (now.needsInterface && ocppInterface == null) {
        return reply.status(400).send({
          error: 'ocppInterface is required to install a certificate on an OCPP 2.0.1 station',
          code: 'VALIDATION_ERROR',
        });
      }
      const kind = now.securityProfile === 3 ? 'renewal' : 'install';
      const { userId } = request.user as JwtPayload;
      const runId = await startCertificateInstall(client, {
        stationId: id,
        kind,
        startedBy: 'operator',
        userId,
        ocppInterface: now.needsInterface ? (ocppInterface ?? null) : null,
      });
      if (runId == null) {
        return reply.status(409).send({
          error: 'A certificate is already being installed on this station',
          code: 'CERTIFICATE_INSTALL_RUNNING',
        });
      }
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'updated',
          ...getAuditActor(request),
          after: { certificateInstallation: 'started', kind },
          notes: `Certificate installation ${runId} started`,
        },
        db,
        request.log,
      );
      return sendView(request, reply, id);
    },
  );

  app.post(
    '/stations/:id/certificate-install/cancel',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        tags: ['Certificates'],
        summary: 'Cancel the installation of a certificate',
        description:
          'Works until the charger is told to change to security profile 3. Its old way to sign in stays as it was.',
        operationId: 'cancelStationCertificateInstall',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(view),
          403: FORBIDDEN,
          404: errorWith('Station or installation not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.CERTIFICATE_INSTALL_NOT_FOUND,
          ]),
          409: errorWith('Too late', [ERROR_CODES.CERTIFICATE_INSTALL_TOO_LATE]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      if (!(await inScope(request, reply, id))) return;
      const runId = await openCertificateInstall(client, id);
      const result =
        runId == null ? 'not_found' : await cancelCertificateInstall(client, runId, request.log);
      if (result === 'not_found') {
        return reply.status(404).send({
          error: 'No certificate is being installed on this station',
          code: 'CERTIFICATE_INSTALL_NOT_FOUND',
        });
      }
      if (result === 'too_late') {
        return reply.status(409).send({
          error: 'The station is already changing to its certificate',
          code: 'CERTIFICATE_INSTALL_TOO_LATE',
        });
      }
      await writeAudit(
        { table: stationAuditLog, idColumn: 'station_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'updated',
          ...getAuditActor(request),
          after: { certificateInstallation: 'cancelled' },
          notes: `Certificate installation ${String(runId)} cancelled`,
        },
        db,
        request.log,
      );
      return sendView(request, reply, id);
    },
  );

  app.post(
    '/stations/:id/certificate-install/check',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        tags: ['Certificates'],
        summary: 'Ask a charger whether it can take a certificate',
        description:
          'Asks the connected charger for its certificate functions and stores the answer. The questions change nothing on it. An answer that does not come leaves the stored one.',
        operationId: 'checkStationCertificateSupport',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(view),
          403: FORBIDDEN,
          404: STATION_404,
          409: errorWith('Offline, or an installation asks already', [
            ERROR_CODES.STATION_OFFLINE,
            ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
          ]),
          504: errorWith('No answer', [ERROR_CODES.COMMAND_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      if (!(await inScope(request, reply, id))) return;
      if ((await openCertificateInstall(client, id)) != null) {
        return reply.status(409).send({
          error: 'A certificate is already being installed on this station',
          code: 'CERTIFICATE_INSTALL_RUNNING',
        });
      }
      const outcome = await checkStationCertificateSupport(client, id);
      if (outcome === 'offline' || outcome === 'not_sent') {
        return reply.status(409).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
      }
      if (outcome === 'no_answer') {
        return reply
          .status(504)
          .send({ error: 'The station did not answer', code: 'COMMAND_TIMEOUT' });
      }
      return sendView(request, reply, id);
    },
  );

  app.post(
    '/stations/:id/certificate/allow-expired',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        tags: ['Certificates'],
        summary: 'Let a charger renew its expired certificate',
        description:
          'For 7 days the charger may connect with the certificate that has expired, only that one and only to get a new one: it cannot charge before. Its renewal starts when it connects. Ends by itself, or with Revoke.',
        operationId: 'allowExpiredStationCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(view),
          403: FORBIDDEN,
          404: STATION_404,
          409: errorWith(
            'No expired certificate of this CSMS, allowed already, or no renewal can start',
            [
              ERROR_CODES.CERTIFICATE_NOT_ENDED,
              ERROR_CODES.CERTIFICATE_ALREADY_ALLOWED,
              ERROR_CODES.CERTIFICATE_NOT_SUPPORTED,
              ERROR_CODES.CHARGER_CA_NOT_CONFIGURED,
              ERROR_CODES.OCPP_TLS_NOT_READY,
              ERROR_CODES.SECURITY_PROFILE_CHANGE_PENDING,
            ],
            { reason: z.string().optional().describe('The problem as the GET names it') },
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      if (!(await inScope(request, reply, id))) return;
      const now = await read(request, id);
      if (now == null) return reply.status(404).send(NOT_FOUND);
      // Without a renewal the charger would only be let in, and out again.
      if (now.problem != null) return cannotStart(reply, now.problem);
      if (now.expiredAllowedUntil != null) {
        return reply.status(409).send({
          error: 'The expired certificate of this station is already allowed',
          code: 'CERTIFICATE_ALREADY_ALLOWED',
        });
      }
      const { userId } = request.user as JwtPayload;
      const allowed = await allowExpiredCertificate(client, id, userId);
      if (allowed == null) {
        return reply.status(409).send({
          error: 'This station has no expired certificate that this CSMS signed and that it used',
          code: 'CERTIFICATE_NOT_ENDED',
        });
      }
      await writeAudit(
        { table: certificateAuditLog, idColumn: 'certificate_id' },
        {
          entityId: String(allowed.certificateId),
          entityIdSnapshot: String(allowed.certificateId),
          action: 'expired_certificate_allowed',
          ...getAuditActor(request),
          facts: { stationId: id, until: allowed.until.toISOString() },
        },
        db,
        request.log,
      );
      return sendView(request, reply, id);
    },
  );

  app.post(
    '/stations/:id/certificate/revoke',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        tags: ['Certificates'],
        summary: 'Revoke the certificates of a charger',
        description:
          'Refuses every certificate the charger could sign in with from now on, ends an open installation and closes a connection opened with one. A charger on security profile 3 stays out until somebody changes it on site. A charger that may still switch to its certificate by itself would be shut out then.',
        operationId: 'revokeStationClientCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: {
          200: itemResponse(view),
          403: FORBIDDEN,
          404: errorWith('Station or certificate not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.STATION_CERTIFICATE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      if (!(await inScope(request, reply, id))) return;
      const before = await read(request, id);
      if (before == null) return reply.status(404).send(NOT_FOUND);
      const revoked = await revokeStationCertificates(client, id, request.log);
      if (revoked.length === 0) {
        return reply.status(404).send({
          error: 'This station has no certificate to revoke',
          code: 'STATION_CERTIFICATE_NOT_FOUND',
        });
      }
      for (const { id: certificateId, serialNumber, status } of revoked) {
        await writeAudit(
          { table: certificateAuditLog, idColumn: 'certificate_id' },
          {
            entityId: String(certificateId),
            entityIdSnapshot: String(certificateId),
            action: 'certificate_revoked',
            ...getAuditActor(request),
            before: { status },
            after: { status: 'revoked' },
            facts: { reason: 'operator', stationId: id, serialNumber },
          },
          db,
          request.log,
        );
      }
      // Every OCPP process closes the connections of certificates it no longer accepts; one of
      // another company's authority is closed by its name.
      await publishChargerTrustChanged(getPubSub(), request.log);
      if (before.securityProfile === 3) {
        await publishStationDisconnect(getPubSub(), before.device.name, request.log);
      }
      return sendView(request, reply, id);
    },
  );
}

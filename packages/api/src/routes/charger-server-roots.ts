// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The root certificates the CSMS brings to chargers before the server certificate changes, or for a
// gateway. Whoever has the private key of one can pose as the CSMS toward the chargers, so adding
// one takes what the authority takes: all sites, a signed-in session and a fresh proof. The batch
// that installs it is an ordinary one.

import { X509Certificate } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { client, db, settingAuditLog, writeAudit } from '@evtivity/database';
import {
  SERVER_ROOT_PROBLEMS,
  addServerRoot,
  checkServerRoot,
  listRootChargers,
  listServerRoots,
  readServerRoot,
  removeServerRoot,
  setCheckedOnSite,
  setNextServerCertificate,
} from '@evtivity/services/charger-server-roots';
import type { ServerRoot } from '@evtivity/services/charger-server-roots';
import {
  SERVER_CERTIFICATE_PROBLEMS,
  certificatesIn,
  serverCertificateProblem,
} from '@evtivity/services/server-certificate';
import { serversNow } from '../services/charger-certificate-readiness.js';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { keepCertificatesOnly } from '../lib/certificate-only.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import { errorWith, itemResponse, paginatedResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { SESSION_PROOF_ERROR_CODES, sessionProofErrorFields } from '../lib/session-proof.js';
import {
  ALL_SITES_SETTING_NOT_FOUND,
  mayChangeTrust,
  proofField,
} from './charger-certificate-authority.js';

/** The settings history shows the changes under this name; there is no setting of it. */
const AUDIT_KEY = 'chargerCertificates.serverRoot';

const rootItem = z
  .object({
    id: z.string().describe('Root ID'),
    rootFor: z
      .enum(['server', 'gateway'])
      .describe(
        'server: signs the next server certificate. gateway: signs the certificate of a gateway that ends the encryption before the OCPP server',
      ),
    subject: z.string().describe('Subject distinguished name'),
    fingerprint: z.string().describe('SHA-256 fingerprint'),
    validTo: z.string().describe('Validity end (ISO 8601)'),
    certificate: z.string().describe('PEM (public)'),
    createdAt: z.string().describe('When it was added (ISO 8601)'),
    inUse: z.boolean().describe('The certificate of the OCPP servers is signed by it now'),
    chargers: z
      .object({
        proven: z
          .number()
          .int()
          .describe('They listed it after their last start and change, or came back by it alone'),
        gone: z.number().int().describe('They listed their roots without it'),
        notKnown: z.number().int().describe('Nobody can say, for example because they list none'),
        checked: z
          .number()
          .int()
          .describe('Not known either, but an operator saw the root on them (Checked on Site)'),
      })
      .describe(
        'Chargers that need it. server: they connect over TLS, or ever got a root from the CSMS, on every security profile. gateway: they connect through one',
      ),
    serverCertificate: z
      .object({
        subject: z.string().describe('Subject distinguished name'),
        validTo: z.string().describe('Validity end (ISO 8601)'),
        problem: z
          .enum(SERVER_CERTIFICATE_PROBLEMS)
          .nullable()
          .describe(
            'Why chargers with this root would refuse the server now; null when they accept',
          ),
      })
      .nullable()
      .describe('The certificate the OCPP servers get with this root; null until it is added'),
    ready: z
      .boolean()
      .describe(
        'The server certificate may change to it now: proven on every charger that needs it or checked there by an operator, and the next server certificate is there and right. Always false for a gateway',
      ),
  })
  .loose();
const rootList = z
  .object({
    data: z.array(rootItem),
  })
  .loose();
const serverCertificateField = z.string().min(1).max(65536);
const addBody = z.object({
  rootFor: z.enum(['server', 'gateway']).describe('What it is for'),
  certificate: z.string().min(1).max(16384).describe('PEM, exactly one root certificate'),
  serverCertificate: serverCertificateField
    .optional()
    .describe(
      'Only for server: the certificate the OCPP servers get with this root, then the ones above it (PEM, public). It can follow later',
    ),
  proof: proofField,
});
const serverCertificateBody = z.object({
  serverCertificate: serverCertificateField.describe(
    'The certificate the OCPP servers get with this root, then the ones above it (PEM, public)',
  ),
  proof: proofField,
});
const rootCharger = z
  .object({
    stationId: z.string().describe('Station ID'),
    name: z.string().describe('OCPP identity of the charger'),
    isOnline: z.boolean().describe('Whether the charger is connected'),
    type: z
      .enum(['charger', 'controller', 'behind_controller'])
      .describe(
        'behind_controller: it connects through a Local Controller in Universal mode, which needs the root on its own admin page',
      ),
    state: z.enum(['gone', 'not_known']).describe('What is known about the root on it'),
    checkable: z
      .boolean()
      .describe('It lists no roots, so only an operator can say that it holds this one'),
    checked: z
      .boolean()
      .describe('An operator saw the root on it, and its roots did not change since'),
  })
  .loose();
const checkBody = z.object({
  checked: z
    .boolean()
    .describe('true: the operator saw the root on the charger. false: takes the mark back'),
  proof: proofField,
});
const removeBody = z.object({ proof: proofField });
const idParams = z.object({ id: ID_PARAMS.chargerServerRootId.describe('Root ID') });
const checkParams = idParams.extend({
  stationId: ID_PARAMS.stationId.describe('Station ID'),
});

const SETTING_404 = errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]);
const ROOT_404 = errorWith('Root not found', [
  ERROR_CODES.CHARGER_SERVER_ROOT_NOT_FOUND,
  ERROR_CODES.SETTING_NOT_FOUND,
]);
const SESSION_ONLY = errorWith('API key changing what the chargers trust', [
  ERROR_CODES.INSUFFICIENT_PERMISSIONS,
  ERROR_CODES.SESSION_REQUIRED,
]);

/** What the servers show now, and the web address of the chargers. */
interface Servers {
  root: string | null;
  address: string | null;
}

function view(root: ServerRoot, servers: Servers): z.infer<typeof rootItem> {
  const { chargers } = root;
  const next = serverCertificateView(root, servers.address);
  return {
    ...root,
    validTo: root.validTo.toISOString(),
    createdAt: root.createdAt.toISOString(),
    inUse: root.rootFor === 'server' && root.fingerprint === servers.root,
    serverCertificate: next,
    ready:
      root.rootFor === 'server' &&
      chargers.gone + chargers.notKnown === 0 &&
      next != null &&
      next.problem == null,
  };
}

/** Judged at every look: it may have ended, or the web address changed. */
function serverCertificateView(
  { certificate, serverCertificate }: ServerRoot,
  address: string | null,
): z.infer<typeof rootItem>['serverCertificate'] {
  if (serverCertificate == null) return null;
  const { subject, validTo } = new X509Certificate(serverCertificate);
  return {
    subject: subject.replace(/\n/g, ', '),
    validTo: new Date(validTo).toISOString(),
    problem: serverCertificateProblem(serverCertificate, certificate, address, new Date()),
  };
}

async function readAll(): Promise<z.infer<typeof rootList>> {
  const [roots, servers] = await Promise.all([listServerRoots(client), serversNow()]);
  return { data: roots.map((root) => view(root, servers)) };
}

/**
 * The certificates of the PEM text when chargers with this root would accept the server by them;
 * otherwise it answers with the reason.
 */
async function acceptedServerCertificate(
  reply: FastifyReply,
  pem: string,
  root: string,
): Promise<string | null> {
  const { address } = await serversNow();
  const problem = serverCertificateProblem(pem, root, address, new Date());
  const certificates = certificatesIn(pem);
  if (problem == null && certificates != null) return certificates;
  await reply.status(400).send({
    error: 'Chargers with this root certificate would refuse this server certificate',
    code: 'CHARGER_SERVER_CERTIFICATE_INVALID',
    problem: problem ?? 'unreadable',
  });
  return null;
}

const certificateFields = (pem: string | null): Record<string, string> =>
  pem == null ? {} : { serverCertificate: new X509Certificate(pem).fingerprint256 };

const audit = (
  request: FastifyRequest,
  action: 'added' | 'removed' | 'server_certificate' | 'checked',
  fields: Record<string, unknown>,
): Promise<void> =>
  writeAudit<unknown, unknown>(
    { table: settingAuditLog, idColumn: 'setting_key' },
    {
      entityId: AUDIT_KEY,
      entityIdSnapshot: AUDIT_KEY,
      action: 'updated',
      ...getAuditActor(request),
      ...(action === 'removed' ? { before: fields, after: { removed: true } } : { after: fields }),
    },
    db,
    request.log,
  );

const notFound = (reply: FastifyReply): FastifyReply =>
  reply
    .status(404)
    .send({ error: 'Root certificate not found', code: 'CHARGER_SERVER_ROOT_NOT_FOUND' });

export function chargerServerRootRoutes(app: FastifyInstance): void {
  app.get(
    '/settings/charger-server-roots',
    {
      onRequest: [authorize('settings.system:read')],
      schema: {
        tags: ['Settings'],
        summary: 'List the root certificates to bring to the chargers',
        description:
          'The roots of the next server certificate and of gateways, newest first, each with the chargers that need it and what is known about it on them. The server certificate may change to a root only when it is `ready`: any other charger would be shut out.',
        operationId: 'listChargerServerRoots',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(rootList), 404: SETTING_404 },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      return readAll();
    },
  );

  app.post(
    '/settings/charger-server-roots',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Add a root certificate for the chargers',
        description:
          'Stores a root that a certificate batch (server_root) then installs. Nothing goes to a charger yet. Whoever has the private key of the root can pose as the CSMS toward the chargers that trust it. Takes a fresh proof from a signed-in session; an API key is refused.',
        operationId: 'addChargerServerRoot',
        security: [{ bearerAuth: [] }],
        body: zodSchema(addBody),
        response: {
          200: itemResponse(rootList),
          400: errorWith(
            'No root certificate chargers can trust, or a missing or wrong proof',
            [
              ...SESSION_PROOF_ERROR_CODES,
              ERROR_CODES.CHARGER_SERVER_ROOT_INVALID,
              ERROR_CODES.CHARGER_SERVER_CERTIFICATE_INVALID,
              ERROR_CODES.CERTIFICATE_ONLY,
            ],
            {
              ...sessionProofErrorFields,
              problem: z
                .enum([...new Set([...SERVER_ROOT_PROBLEMS, ...SERVER_CERTIFICATE_PROBLEMS])])
                .optional()
                .describe('Why it cannot be added'),
            },
          ),
          403: SESSION_ONLY,
          404: SETTING_404,
          409: errorWith('The root is there already', [ERROR_CODES.CHARGER_SERVER_ROOT_EXISTS]),
        },
      },
    },
    async (request, reply): Promise<FastifyReply | z.infer<typeof rootList> | undefined> => {
      const body = request.body as z.infer<typeof addBody>;
      keepCertificatesOnly(body, 'certificate', 'serverCertificate');
      if (!(await mayChangeTrust(request, reply, body.proof))) return;
      const checked = checkServerRoot(body.certificate);
      if ('problem' in checked) {
        return reply.status(400).send({
          error: 'This is no root certificate chargers can trust',
          code: 'CHARGER_SERVER_ROOT_INVALID',
          problem: checked.problem,
        });
      }
      const given = body.rootFor === 'server' ? body.serverCertificate : undefined;
      const serverCertificate =
        given == null ? null : await acceptedServerCertificate(reply, given, checked.certificate);
      if (given != null && serverCertificate == null) return;
      const { userId } = request.user as JwtPayload;
      const { rootFor } = body;
      const added = await addServerRoot(client, { ...checked, rootFor, serverCertificate }, userId);
      if (added == null) {
        return reply.status(409).send({
          error: 'This root certificate is on the list already',
          code: 'CHARGER_SERVER_ROOT_EXISTS',
        });
      }
      const { subject, fingerprint, validTo } = checked;
      await audit(request, 'added', {
        rootFor,
        subject,
        fingerprint,
        validTo: validTo.toISOString(),
        ...certificateFields(serverCertificate),
      });
      return readAll();
    },
  );

  app.get(
    '/settings/charger-server-roots/:id/chargers',
    {
      onRequest: [authorize('settings.system:read')],
      schema: {
        tags: ['Settings'],
        summary: 'List the chargers a root certificate is not proven on',
        description:
          'The chargers that need the root and lost it, then the ones nobody can say it of. While there is one, the server certificate must not change to this root.',
        operationId: 'listChargerServerRootChargers',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        querystring: zodSchema(paginationQuery),
        response: { 200: paginatedResponse(rootCharger), 404: ROOT_404 },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const { page, limit } = request.query as z.infer<typeof paginationQuery>;
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      if ((await readServerRoot(client, id)) == null) return notFound(reply);
      return listRootChargers(client, id, { limit, offset: (page - 1) * limit });
    },
  );

  app.post(
    '/settings/charger-server-roots/:id/chargers/:stationId/check',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Mark a charger as checked on site for a root certificate',
        description:
          'For a charger that lists no root certificates: an operator saw on site that it holds this one. It counts for `ready` until the CSMS changes the root certificates of the charger again. Takes a fresh proof from a signed-in session; an API key is refused.',
        operationId: 'checkChargerServerRootOnSite',
        security: [{ bearerAuth: [] }],
        params: zodSchema(checkParams),
        body: zodSchema(checkBody),
        response: {
          200: itemResponse(rootList),
          400: errorWith(
            'Missing or wrong proof',
            [...SESSION_PROOF_ERROR_CODES],
            sessionProofErrorFields,
          ),
          403: SESSION_ONLY,
          404: ROOT_404,
          409: errorWith('Nobody can say it by hand for this charger', [
            ERROR_CODES.CHARGER_ROOT_NOT_CHECKABLE,
          ]),
        },
      },
    },
    async (request, reply): Promise<FastifyReply | z.infer<typeof rootList> | undefined> => {
      const { id, stationId } = request.params as z.infer<typeof checkParams>;
      const body = request.body as z.infer<typeof checkBody>;
      if (!(await mayChangeTrust(request, reply, body.proof))) return;
      const root = await readServerRoot(client, id);
      if (root == null) return notFound(reply);
      const { userId } = request.user as JwtPayload;
      const charger = await setCheckedOnSite(client, id, stationId, body.checked, userId);
      if (charger == null) {
        return reply.status(409).send({
          error: 'The charger lists its root certificates, lost this one, or does not need it',
          code: 'CHARGER_ROOT_NOT_CHECKABLE',
        });
      }
      const { fingerprint } = root;
      await audit(request, 'checked', {
        fingerprint,
        station: charger.name,
        stationId,
        checkedOnSite: body.checked,
      });
      return readAll();
    },
  );

  app.post(
    '/settings/charger-server-roots/:id/server-certificate',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Add the next server certificate to its root certificate',
        description:
          'Checks that chargers with this root would accept the server: the certificate leads to the root and names the host of OCPP_STATION_TLS_URL. It is not installed anywhere. Without it the root never becomes `ready`. Takes a fresh proof from a signed-in session; an API key is refused.',
        operationId: 'setChargerServerRootServerCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(serverCertificateBody),
        response: {
          200: itemResponse(rootList),
          400: errorWith(
            'Chargers with this root would refuse it, or a missing or wrong proof',
            [
              ...SESSION_PROOF_ERROR_CODES,
              ERROR_CODES.CHARGER_SERVER_CERTIFICATE_INVALID,
              ERROR_CODES.CERTIFICATE_ONLY,
            ],
            {
              ...sessionProofErrorFields,
              problem: z.enum(SERVER_CERTIFICATE_PROBLEMS).optional().describe('Why not'),
            },
          ),
          403: SESSION_ONLY,
          404: ROOT_404,
        },
      },
    },
    async (request, reply): Promise<FastifyReply | z.infer<typeof rootList> | undefined> => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof serverCertificateBody>;
      keepCertificatesOnly(body, 'serverCertificate');
      if (!(await mayChangeTrust(request, reply, body.proof))) return;
      const root = await readServerRoot(client, id);
      if (root?.rootFor !== 'server') return notFound(reply);
      const pem = await acceptedServerCertificate(reply, body.serverCertificate, root.certificate);
      if (pem == null) return;
      if (!(await setNextServerCertificate(client, id, pem))) return notFound(reply);
      const { fingerprint } = root;
      await audit(request, 'server_certificate', { fingerprint, ...certificateFields(pem) });
      return readAll();
    },
  );

  app.post(
    '/settings/charger-server-roots/:id/remove',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Take a root certificate off the list',
        description:
          'No further batch installs it. The chargers that have it keep it. Not while an open batch installs it. Takes a fresh proof from a signed-in session; an API key is refused.',
        operationId: 'removeChargerServerRoot',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(removeBody),
        response: {
          200: itemResponse(rootList),
          400: errorWith(
            'Missing or wrong proof',
            [...SESSION_PROOF_ERROR_CODES],
            sessionProofErrorFields,
          ),
          403: SESSION_ONLY,
          404: ROOT_404,
          409: errorWith('An open batch installs it', [ERROR_CODES.CHARGER_SERVER_ROOT_IN_USE]),
        },
      },
    },
    async (request, reply): Promise<FastifyReply | z.infer<typeof rootList> | undefined> => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof removeBody>;
      if (!(await mayChangeTrust(request, reply, body.proof))) return;
      const { userId } = request.user as JwtPayload;
      const removed = await removeServerRoot(client, id, userId);
      if (removed === 'not_found') {
        return notFound(reply);
      }
      if (removed === 'in_use') {
        return reply.status(409).send({
          error: 'A batch that is not finished installs this root certificate',
          code: 'CHARGER_SERVER_ROOT_IN_USE',
        });
      }
      await audit(request, 'removed', { ...removed });
      return readAll();
    },
  );
}

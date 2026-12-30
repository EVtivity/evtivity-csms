// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { STATION_IDENTITY } from '@evtivity/lib/station-identity';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, count, desc, eq, ilike, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import {
  client,
  db,
  chargingStations,
  isLocalControllerEnabled,
  isOperatorStation,
  localControllers,
  panels,
  pkiCsrRequests,
  settings,
  sites,
  stationCertificates,
} from '@evtivity/database';
import { controllerTrustProblem } from '@evtivity/services/controller-trust';
import { AppError, OCPP201_NETWORK_INTERFACES } from '@evtivity/lib';
import {
  LC_CERTIFICATE_TYPE,
  LC_OPERATOR_CA_SETTING_KEY,
  LOCAL_CONTROLLER_COMPATIBLE_RANGE,
  memberListHash,
  parseHeldMessages,
  stationsWithoutStackLevel,
} from '@evtivity/lib/local-controller';
import { LOCAL_CONTROLLER_FUNCTIONS } from '@evtivity/lib/local-controller-functions';
import {
  STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH,
  STATION_CERTIFICATE_ORGANIZATION_PATTERN,
} from '@evtivity/lib/local-controller-cso-name';
import { withVersionCompatible } from '@evtivity/services/local-controller-sync';
import { watchedLcCertificateExpiry } from '@evtivity/services/local-controller-certificate-expiry';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { isStoredSecret } from '../lib/settings-crypto.js';
import { routePath } from '../plugins/encoded-path-guard.js';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import {
  arrayResponse,
  errorWith,
  itemResponse,
  paginatedResponse,
  successResponse,
} from '../lib/response-schemas.js';
import { stationChangeTimeoutResponse } from '../lib/command-failure.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { paginationQuery, type PaginatedResponse } from '../lib/pagination.js';
import { APP_VERSION } from '../lib/app-version.js';
import { isApiKeyRequest } from '../lib/session-proof.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import { mayChangeSims, refuseConfirmedSimChange } from '../lib/sim-change-permission.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { certificatesOnly } from '../lib/certificate-only.js';
import { containsPattern } from '../lib/like-pattern.js';
import { stationIdMatches } from '../lib/station-id-search.js';
import { localControllerListSort } from '../lib/sorts/local-controller-list-sort.js';
import {
  addMember,
  createSetupCode,
  clearUnregisteredControllerFlag,
  deleteLocalController,
  registerLocalController,
  removeMember,
  installOperatorCaOnMembers,
  openSetupCodeExpiry,
  operatorCaConfigured,
  replaceLcCertificate,
  requestLocalControllerUpdate,
  resendMemberList,
  retryHeldMessages,
  revokeSetupCode,
  setDelegatedPanel,
  setupCodeProblem,
  setLocalControllerFunctions,
  setStationCertificateOrganization,
  signLcCertificate,
  updateLocalController,
  type LocalControllerContext,
} from '../services/local-controller.service.js';

// OCPP Local Controllers (plan 2026-12-12-evtivity-local-controller, 8.1 to
// 8.3). A controller is a charging_stations row of kind 'local_controller', so
// its routes take the station permissions; delegating a panel also takes
// loadManagement:write. Every write goes through local-controller.service.ts.

const idParams = z.object({ id: z.string().describe('Local controller ID (charging station ID)') });
const memberParams = z.object({
  id: z.string().describe('Local controller ID'),
  stationId: z.string().describe('Member station ID (charging station ID, not the OCPP identity)'),
});
const flaggedStationParams = z.object({
  stationId: z.string().describe('Charging station ID (not the OCPP identity)'),
});
const flagCleared = z
  .object({ cleared: z.boolean().describe('False when the station was not flagged') })
  .loose();
const csrParams = z.object({
  id: z.string().describe('Local controller ID'),
  csrId: z.coerce.number().int().min(1).describe('Certificate signing request ID'),
});

const listQuery = paginationQuery
  .extend({
    siteId: z.string().optional().describe('Only controllers of this site'),
  })
  .extend(localControllerListSort.query);

const registerBody = z.object({
  stationId: z
    .string()
    .regex(STATION_IDENTITY)
    .describe(
      'OCPP identity of the controller own connection (1 to 128 identifierString characters)',
    ),
  siteId: z.string().describe('Site the controller serves'),
  dnsName: z
    .string()
    .min(1)
    .max(253)
    .describe('Unique DNS name of the controller station-side server certificate'),
  securityProfile: z
    .union([z.literal(2), z.literal(3)])
    .describe(
      'Security profile of the controller own connection: 2 (password) or 3 (client certificate)',
    ),
  password: z
    .string()
    .min(16)
    .max(40)
    .optional()
    .describe('Profile 2 only: the commissioning password of the controller'),
});

const updateBody = z.object({
  dnsName: z.string().min(1).max(253).optional().describe('New unique DNS name'),
});

const memberBody = z.object({
  stationId: z.string().describe('Station to join (charging station ID)'),
  ocppInterface: z
    .enum(OCPP201_NETWORK_INTERFACES)
    .optional()
    .describe(
      'Network interface of the new network profile; required for a connected OCPP 2.0.1 station',
    ),
});

const leaveBody = z.object({
  ocppInterface: z
    .enum(OCPP201_NETWORK_INTERFACES)
    .optional()
    .describe(
      'Network interface of the new network profile; required for a connected OCPP 2.0.1 station',
    ),
});

const delegationBody = z.object({
  panelId: z
    .string()
    .nullable()
    .describe('Panel whose subtree the controller manages; null ends the delegation'),
});

const signBody = z.object({
  certificateChain: z
    .string()
    .min(1)
    .max(65536)
    .optional()
    .describe(
      'PEM chain signed by the CA the stations trust, leaf first; omit it to sign with the Local Controller CA',
    ),
});

const controllerItem = z
  .object({
    id: z.string().describe('Charging station ID of the controller'),
    stationId: z.string().describe('OCPP identity'),
    siteId: z.string().describe('Site ID'),
    siteName: z.string().nullable().describe('Site name'),
    dnsName: z.string().describe('Registered DNS name'),
    securityProfile: z.number().describe('Security profile of its own connection'),
    isOnline: z.boolean().describe('Its own connection is up'),
    lastHeartbeat: z.string().nullable().describe('Last message on its own connection'),
    firmwareVersion: z.string().nullable().describe('Controller version from its BootNotification'),
    versionCompatible: z
      .boolean()
      .describe(
        'The version is in the range this CSMS supports; true without the EVtivity extension',
      ),
    minimumVersion: z.string().describe('Oldest controller version that shares power'),
    memberCount: z.number().describe('Member stations'),
    createdAt: z.string().describe('Registered at'),
  })
  .loose();

const memberItem = z
  .object({
    id: z.string().describe('Charging station ID'),
    stationId: z.string().describe('OCPP identity'),
    isOnline: z.boolean().describe('Connected (through the controller)'),
    ocppProtocol: z.string().nullable().describe('OCPP version'),
    securityProfile: z.number().describe('Security profile'),
    circuitId: z.string().nullable().describe('Circuit of the station'),
    stackLevelUnknown: z
      .boolean()
      .optional()
      .describe(
        'Members only: the station does not report its highest charging profile stack level, so the online controller counts it at its full power and gives the other stations less',
      ),
  })
  .loose();

const csrItem = z
  .object({
    id: z.number().describe('CSR ID'),
    status: z.string().describe('pending, signed, rejected'),
    createdAt: z.string().describe('Requested at'),
  })
  .loose();

const detailItem = controllerItem
  .extend({
    siteTimezone: z.string().nullable().describe('Time zone of its site'),
    lcUrl: z.string().nullable().describe('Reported station URL (OcppLcUrl)'),
    lcTlsPort: z.number().nullable().describe('Reported TLS port (OcppLcTlsPort)'),
    functions: z
      .string()
      .nullable()
      .describe(
        'Reported LocalController.Functions; Proxy when the controller reports none (OCA LC.014), null before its first report',
      ),
    configuredFunctions: z
      .string()
      .describe('LocalController.Functions the CSMS sets (comma separated)'),
    configuredCsoName: z
      .string()
      .nullable()
      .describe(
        'EVtivityLocalController.StationCertificateOrganization the CSMS sets; null for no check',
      ),
    csoName: z
      .string()
      .nullable()
      .describe(
        'Reported EVtivityLocalController.StationCertificateOrganization, empty for no check; null before a report or for a controller without the variable',
      ),
    heldMessages: z
      .array(
        z
          .object({
            stationId: z.string().describe('Member station OCPP identity'),
            count: z.number().describe('TransactionEvents held after repeated CSMS refusals'),
            oldestAt: z.string().describe('When the oldest held message was queued'),
          })
          .loose(),
      )
      .describe('TransactionEvents the controller holds, per member; empty when none'),
    heldMessagesAt: z.string().nullable().describe('When the controller last reported them'),
    otherCertificateEnabled: z
      .boolean()
      .describe('Reports the LCCertificate customization enabled'),
    extension: z
      .enum(['evtivity', 'standard'])
      .nullable()
      .describe(
        'evtivity: runs the EVtivity extension (member list, power sharing, held messages); standard: an OCA controller without it; null: not known yet',
      ),
    installKind: z
      .enum(['image', 'native'])
      .nullable()
      .describe(
        'image: runs in a container; native: installed from a package on the host; null: not reported, counts as image',
      ),
    platform: z.string().nullable().describe('Reported platform, such as linux-x64'),
    packageVersion: z
      .string()
      .nullable()
      .describe(
        'Version of the installed package (native), which holds the updater and the release keys; it changes only with a package',
      ),
    stationTrustProblem: z
      .object({
        reason: z
          .enum(['refused', 'missing', 'too_many'])
          .describe(
            'refused: it does not take the list; missing: it did not get it yet; too_many: the CSMS trusts more authorities than a controller takes, so it sends none',
          ),
        chargers: z.number().describe('Chargers with a certificate that are not connected'),
      })
      .nullable()
      .describe(
        'Why the controller may refuse the certificates of its chargers: it has no list of the authorities of this CSMS. Null when it has one, or when every one of these chargers is connected',
      ),
    setupCodeExpiresAt: z
      .string()
      .nullable()
      .describe('When the open setup code expires; null without one'),
    setupProblem: z
      .enum(['securityProfile', 'stationUrl', 'rootCa'])
      .nullable()
      .describe(
        'Why no setup code can be made: securityProfile (needs profile 2), stationUrl (OCPP_STATION_TLS_URL not set), rootCa (localController.csmsRootCa not set); null when it can',
      ),
    releaseVersion: z.string().describe('The controller release that goes with this CSMS'),
    reportedAt: z.string().nullable().describe('When the values above were read'),
    memberListCurrent: z.boolean().describe('The controller accepted the current member list'),
    memberListAcceptedAt: z.string().nullable().describe('When it last accepted a member list'),
    delegatedPanelId: z.string().nullable().describe('Delegated panel'),
    delegatedPanelName: z.string().nullable().describe('Delegated panel name'),
    certificateExpiresAt: z
      .string()
      .nullable()
      .describe(
        'Expiry to watch: the earliest among the newest active LCCertificate of each key type (EC, RSA)',
      ),
    autoSignHeld: z
      .boolean()
      .describe('The DNS name changed: the next certificate waits for one manual signature'),
    operatorCaConfigured: z
      .boolean()
      .describe('A Local Controller CA is stored, so requests are signed automatically'),
    members: z.array(memberItem).describe('Member stations'),
    certificateRequests: z
      .array(csrItem)
      .describe('Its LCCertificate signing requests, newest first'),
  })
  .loose();

const joinResult = z
  .object({
    endpoint: z
      .enum(['sent', 'manual'])
      .describe('sent: the station got the controller URL; manual: enter it on the station'),
    lcUrl: z.string().nullable().describe('Controller station URL'),
    memberList: z
      .enum(['accepted', 'rejected', 'unreachable', 'not_applicable'])
      .describe(
        'Member list delivery; not_applicable: the controller does not run the EVtivity extension',
      ),
  })
  .loose();

const leaveResult = z
  .object({
    endpoint: z
      .enum(['sent', 'manual'])
      .describe('sent: the station got the CSMS URL; manual: enter it on the station'),
    csmsUrl: z.string().nullable().describe('CSMS station URL'),
    memberList: z
      .enum(['accepted', 'rejected', 'unreachable', 'not_applicable'])
      .describe(
        'Member list delivery; not_applicable: the controller does not run the EVtivity extension',
      ),
    password: z
      .enum(['rotated', 'restart_required', 'change_required', 'not_applicable'])
      .describe(
        'rotated: a profile 1 or 2 station got a new password; restart_required: it stored a new password and uses it after its next restart, until then the old one is accepted too; change_required: it could not (offline or refused), change it on the station; not_applicable: profile 3',
      ),
  })
  .loose();

const memberListResult = z
  .object({ memberList: z.enum(['accepted', 'rejected', 'unreachable']).describe('Delivery') })
  .loose();

const deliveryResult = z
  .object({
    delivery: z
      .enum(['accepted', 'rejected', 'unreachable'])
      .describe('The controller answer to TriggerMessage'),
  })
  .loose();

/** The input a taken value belongs to: the form shows the refusal there. */
const TAKEN_FIELD: Partial<Record<string, string>> = {
  [ERROR_CODES.STATION_ID_EXISTS]: 'stationId',
  [ERROR_CODES.LOCAL_CONTROLLER_DNS_NAME_TAKEN]: 'dnsName',
};

const functionsBody = z
  .object({
    functions: z
      .array(z.enum(LOCAL_CONTROLLER_FUNCTIONS))
      .min(1)
      .max(LOCAL_CONTROLLER_FUNCTIONS.length)
      .describe('Functions to set; Proxy cannot be combined with another function'),
    base: z
      .object({ functions: z.array(z.string()).describe('The functions the caller loaded') })
      .strict()
      .optional()
      .describe(
        'What the caller loaded. With it only the functions added to it or removed from it change, so a function a delegation or another person set meanwhile stays. Left out, `functions` replaces the list',
      ),
  })
  .strict();

const functionsResult = z
  .object({
    functions: z.string().describe('The stored LocalController.Functions value'),
    delivery: z
      .enum(['accepted', 'rejected', 'unreachable'])
      .nullable()
      .describe('The controller answer to SetVariables; null while offline (set at its next boot)'),
  })
  .loose();

const csoNameBody = z
  .object({
    csoName: z
      .string()
      .max(STATION_CERTIFICATE_ORGANIZATION_MAX_LENGTH)
      .regex(STATION_CERTIFICATE_ORGANIZATION_PATTERN)
      .describe(
        'The subject organization (O) a security profile 3 member certificate must name: printable ASCII, at most 64 characters, trimmed; empty for no check',
      ),
    base: z
      .object({
        csoName: z.string().describe('The organization the caller loaded; empty for no check'),
      })
      .strict()
      .optional()
      .describe(
        'What the caller loaded. With it a value another person stored meanwhile is refused with 409 instead of overwritten. Left out, `csoName` replaces the stored value',
      ),
  })
  .strict();

const csoNameResult = z
  .object({
    csoName: z.string().nullable().describe('The stored value; null for no check'),
    delivery: z
      .enum(['accepted', 'rejected', 'unreachable'])
      .nullable()
      .describe('The controller answer to SetVariables; null while offline (set at its next boot)'),
  })
  .loose();

const heldRetryResult = z
  .object({
    delivery: z
      .enum(['accepted', 'rejected', 'unreachable'])
      .describe('The controller answer to the RetryHeldMessages DataTransfer'),
    released: z.number().nullable().describe('Held messages the controller sends again'),
  })
  .loose();

const firmwareUpdateBody = z.object({
  imageReference: z
    .string()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      'For a controller that runs in a container (installKind image or null): its image named by digest, such as ghcr.io/evtivity/evtivity-local-controller@sha256:<64 hex>',
    ),
  releaseVersion: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'For a controller installed from a package (installKind native): the release version',
    ),
  installWhileCharging: z
    .boolean()
    .default(false)
    .describe(
      'Install even while members charge. Off: the controller waits until no member charges',
    ),
});

const firmwareUpdateResult = z
  .object({
    delivery: z
      .enum(['accepted', 'rejected', 'unreachable'])
      .describe('The controller answer to UpdateFirmware'),
    requestId: z.number().int().describe('UpdateFirmware requestId; its status reports carry it'),
  })
  .loose();

const caInstallResult = z
  .object({
    accepted: z.number().describe('Members that installed the CA certificate'),
    rejected: z.number().describe('Members that refused it'),
    unreachable: z.number().describe('Members offline or not answering'),
  })
  .loose();

const notFoundError = errorWith('Local controller not found', [
  ERROR_CODES.LOCAL_CONTROLLER_NOT_FOUND,
]);

const setupCodeResult = z
  .object({
    code: z.string().describe('The setup code; shown once'),
    expiresAt: z.string().describe('When it stops working'),
  })
  .loose();

/** A setup code changes the controller's password: a person does it, signed in. */
async function refuseApiKey(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (!isApiKeyRequest(request)) return false;
  await reply.status(403).send({
    error: 'This action needs a signed-in session. API keys cannot use it.',
    code: 'SESSION_REQUIRED',
  });
  return true;
}

function ctxOf(request: FastifyRequest): LocalControllerContext {
  return { actor: getAuditActor(request), log: request.log };
}

function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** The controller's site when the caller may see it, else null (404). */
async function controllerSite(request: FastifyRequest, id: string): Promise<string | null> {
  const [row] = await db
    .select({ siteId: chargingStations.siteId })
    .from(chargingStations)
    .innerJoin(localControllers, eq(localControllers.stationId, chargingStations.id))
    .where(and(eq(chargingStations.id, id), eq(chargingStations.kind, 'local_controller')));
  if (row?.siteId == null) return null;
  const { userId } = request.user as { userId: string };
  return siteInScope(await getUserSiteIds(userId), row.siteId) ? row.siteId : null;
}

async function sendNotFound(reply: FastifyReply): Promise<void> {
  await reply
    .status(404)
    .send({ error: 'Local controller not found', code: 'LOCAL_CONTROLLER_NOT_FOUND' });
}

/**
 * While a Local Controller CA is stored it signs certificates for the DNS
 * name a controller carries, so setting one also takes certificates:write.
 * True when the request may go on; otherwise the 403 is sent.
 */
async function mayNameController(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (!(await operatorCaConfigured())) return true;
  if (await requestHasPermission(request, 'certificates:write')) return true;
  await reply.status(403).send({
    error:
      'Setting a controller DNS name needs certificates:write while a Local Controller CA is set up',
    code: 'INSUFFICIENT_PERMISSIONS',
  });
  return false;
}

const memberCountSql = sql<number>`(
  SELECT count(*)::int FROM charging_stations m WHERE m.local_controller_id = ${chargingStations.id}
)`;

/** Route prefixes the Local Controllers switch turns off. */
const SWITCHED_PREFIXES = [
  '/v1/local-controllers',
  '/v1/local-controller-setup',
  '/v1/settings/local-controller-ca',
];
/** The root of the CSMS server certificate, which chargers with a certificate of their own need too. */
const NOT_SWITCHED = '/v1/settings/local-controller-ca/csms-root';

/**
 * Every controller route is off while the Local Controllers switch is off: the
 * controller routes, their neighbors and the Local Controller CA routes. Added
 * on the whole /v1 scope (app.ts), since those routes sit in three plugins.
 */
export async function localControllerSwitchHook(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const path = routePath(request);
  if (path === NOT_SWITCHED) return;
  const switched = SWITCHED_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
  const stationRowId = switched ? undefined : stationRouteId(request, path);
  if (!switched && stationRowId === undefined) return;
  if (await isLocalControllerEnabled()) return;
  // A station route on a controller row is off too.
  if (stationRowId !== undefined && !(await isLocalControllerRow(stationRowId))) return;
  await reply.status(400).send({
    error: 'Local controllers are turned off in Settings',
    code: 'LOCAL_CONTROLLER_DISABLED',
  });
}

/** The station row id of a `/v1/stations/:id...` or `/v1/stations/:stationId...` route. */
function stationRouteId(request: FastifyRequest, path: string): string | undefined {
  if (!path.startsWith('/v1/stations/:')) return undefined;
  const params = request.params as { id?: unknown; stationId?: unknown } | undefined;
  const id = path.startsWith('/v1/stations/:id') ? params?.id : params?.stationId;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

async function isLocalControllerRow(id: string): Promise<boolean> {
  const [row] = await db
    .select({ kind: chargingStations.kind })
    .from(chargingStations)
    .where(eq(chargingStations.id, id));
  return row?.kind === 'local_controller';
}

export function localControllerRoutes(app: FastifyInstance): void {
  app.get(
    '/local-controllers',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'List local controllers',
        operationId: 'listLocalControllers',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(listQuery),
        response: { 200: paginatedResponse(controllerItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof listQuery>;
      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      const conditions: SQL[] = [eq(chargingStations.kind, 'local_controller')];
      if (siteIds != null) {
        if (siteIds.length === 0) return { data: [], total: 0 };
        conditions.push(inArray(chargingStations.siteId, siteIds));
      }
      if (query.siteId != null) conditions.push(eq(chargingStations.siteId, query.siteId));
      if (query.search != null && query.search !== '') {
        const pattern = containsPattern(query.search);
        const match = or(
          stationIdMatches(chargingStations.stationId, query.search),
          ilike(localControllers.dnsName, pattern),
          ilike(sites.name, pattern),
        );
        if (match != null) conditions.push(match);
      }
      const where = and(...conditions);
      const offset = (query.page - 1) * query.limit;
      const [rows, [total]] = await Promise.all([
        db
          .select({
            id: chargingStations.id,
            stationId: chargingStations.stationId,
            siteId: chargingStations.siteId,
            siteName: sites.name,
            dnsName: localControllers.dnsName,
            securityProfile: chargingStations.securityProfile,
            isOnline: chargingStations.isOnline,
            lastHeartbeat: chargingStations.lastHeartbeat,
            firmwareVersion: chargingStations.firmwareVersion,
            extension: localControllers.extension,
            memberCount: memberCountSql,
            createdAt: chargingStations.createdAt,
          })
          .from(chargingStations)
          .innerJoin(localControllers, eq(localControllers.stationId, chargingStations.id))
          .leftJoin(sites, eq(sites.id, chargingStations.siteId))
          .where(where)
          .orderBy(...localControllerListSort.orderBy(query))
          .limit(query.limit)
          .offset(offset),
        db
          .select({ count: count() })
          .from(chargingStations)
          .innerJoin(localControllers, eq(localControllers.stationId, chargingStations.id))
          .leftJoin(sites, eq(sites.id, chargingStations.siteId))
          .where(where),
      ]);
      const data = rows.map((row) => ({
        ...withVersionCompatible(row),
        lastHeartbeat: iso(row.lastHeartbeat),
        createdAt: iso(row.createdAt) ?? '',
        minimumVersion: LOCAL_CONTROLLER_COMPATIBLE_RANGE.min,
      }));
      return { data, total: total?.count ?? 0 } satisfies PaginatedResponse<(typeof data)[number]>;
    },
  );

  app.get(
    '/local-controllers/:id',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Get a local controller with its members, delegated panel and certificate',
        operationId: 'getLocalController',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: { 200: itemResponse(detailItem), 404: notFoundError },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      const [row] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          siteId: chargingStations.siteId,
          siteName: sites.name,
          dnsName: localControllers.dnsName,
          securityProfile: chargingStations.securityProfile,
          isOnline: chargingStations.isOnline,
          lastHeartbeat: chargingStations.lastHeartbeat,
          firmwareVersion: chargingStations.firmwareVersion,
          createdAt: chargingStations.createdAt,
          siteTimezone: sites.timezone,
          lcUrl: localControllers.lcUrl,
          lcTlsPort: localControllers.lcTlsPort,
          functions: localControllers.functions,
          configuredFunctions: localControllers.configuredFunctions,
          configuredCsoName: localControllers.configuredCsoName,
          csoName: localControllers.csoName,
          heldMessages: localControllers.heldMessages,
          heldMessagesAt: localControllers.heldMessagesAt,
          otherCertificateEnabled: localControllers.otherCertificateEnabled,
          extension: localControllers.extension,
          autoSignHeld: localControllers.autoSignHeld,
          installKind: localControllers.installKind,
          platform: localControllers.platform,
          packageVersion: localControllers.packageVersion,
          reportedAt: localControllers.reportedAt,
          memberListHash: localControllers.memberListHash,
          zoneStatus: localControllers.zoneStatus,
          memberListAcceptedAt: localControllers.memberListAcceptedAt,
        })
        .from(chargingStations)
        .innerJoin(localControllers, eq(localControllers.stationId, chargingStations.id))
        .leftJoin(sites, eq(sites.id, chargingStations.siteId))
        .where(eq(chargingStations.id, id));
      if (row == null) {
        await sendNotFound(reply);
        return;
      }
      const [members, panelRows, certRows, csrRows, caRows] = await Promise.all([
        db
          .select({
            id: chargingStations.id,
            stationId: chargingStations.stationId,
            isOnline: chargingStations.isOnline,
            ocppProtocol: chargingStations.ocppProtocol,
            securityProfile: chargingStations.securityProfile,
            circuitId: chargingStations.circuitId,
            createdAt: chargingStations.createdAt,
          })
          .from(chargingStations)
          .where(eq(chargingStations.localControllerId, id))
          .orderBy(desc(chargingStations.createdAt), desc(chargingStations.id)),
        db
          .select({ id: panels.id, name: panels.name })
          .from(panels)
          .where(eq(panels.localControllerId, id)),
        // Every active one: the page shows the watched expiry (one per key type, A00.FR.421).
        db
          .select({
            certificate: stationCertificates.certificate,
            validTo: stationCertificates.validTo,
          })
          .from(stationCertificates)
          .where(
            and(
              eq(stationCertificates.stationId, id),
              eq(stationCertificates.certificateType, LC_CERTIFICATE_TYPE),
              eq(stationCertificates.status, 'active'),
              isNotNull(stationCertificates.validTo),
            ),
          ),
        db
          .select({
            id: pkiCsrRequests.id,
            status: pkiCsrRequests.status,
            createdAt: pkiCsrRequests.createdAt,
          })
          .from(pkiCsrRequests)
          .where(
            and(
              eq(pkiCsrRequests.stationId, id),
              eq(pkiCsrRequests.certificateType, LC_CERTIFICATE_TYPE),
            ),
          )
          .orderBy(desc(pkiCsrRequests.createdAt), desc(pkiCsrRequests.id))
          .limit(10),
        db
          .select({ value: settings.value })
          .from(settings)
          .where(eq(settings.key, LC_OPERATOR_CA_SETTING_KEY)),
      ]);
      const { memberListHash: acceptedHash, zoneStatus, ...rest } = row;
      const withoutStackLevel = new Set(row.isOnline ? stationsWithoutStackLevel(zoneStatus) : []);
      return {
        ...rest,
        lastHeartbeat: iso(row.lastHeartbeat),
        createdAt: iso(row.createdAt) ?? '',
        reportedAt: iso(row.reportedAt),
        stationTrustProblem: await controllerTrustProblem(client, id),
        setupCodeExpiresAt: await openSetupCodeExpiry(id),
        setupProblem: await setupCodeProblem(row.securityProfile),
        releaseVersion: APP_VERSION,
        memberListAcceptedAt: iso(row.memberListAcceptedAt),
        heldMessages: parseHeldMessages(row.heldMessages) ?? [],
        heldMessagesAt: iso(row.heldMessagesAt),
        memberListCurrent: acceptedHash === memberListHash(members.map((m) => m.stationId)),
        versionCompatible: withVersionCompatible(row).versionCompatible,
        minimumVersion: LOCAL_CONTROLLER_COMPATIBLE_RANGE.min,
        memberCount: members.length,
        members: members.map((m) => ({
          id: m.id,
          stationId: m.stationId,
          isOnline: m.isOnline,
          ocppProtocol: m.ocppProtocol,
          securityProfile: m.securityProfile,
          circuitId: m.circuitId,
          stackLevelUnknown: withoutStackLevel.has(m.stationId),
        })),
        delegatedPanelId: panelRows[0]?.id ?? null,
        delegatedPanelName: panelRows[0]?.name ?? null,
        certificateExpiresAt: iso(
          watchedLcCertificateExpiry(
            certRows.flatMap((c) =>
              c.validTo == null ? [] : [{ certificate: c.certificate, validTo: c.validTo }],
            ),
          ),
        ),
        operatorCaConfigured: isStoredSecret(caRows[0]?.value),
        certificateRequests: csrRows.map((c) => ({ ...c, createdAt: iso(c.createdAt) ?? '' })),
      };
    },
  );

  app.post(
    '/local-controllers',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Register a local controller before its first connection',
        operationId: 'createLocalController',
        security: [{ bearerAuth: [] }],
        body: zodSchema(registerBody),
        response: {
          201: itemResponse(z.object({ id: z.string().describe('Controller ID') }).loose()),
          400: errorWith('Invalid request', [
            ERROR_CODES.LOCAL_CONTROLLER_DNS_NAME_INVALID,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          403: errorWith('DNS name needs certificates:write while a CA is set up', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: errorWith(
            'Identity or DNS name taken',
            [ERROR_CODES.STATION_ID_EXISTS, ERROR_CODES.LOCAL_CONTROLLER_DNS_NAME_TAKEN],
            { field: z.string().optional().describe('The input to fix') },
          ),
        },
      },
    },
    async (request, reply) => {
      const body = parseZodRequest(registerBody, request.body);
      const { userId } = request.user as { userId: string };
      const [site] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, body.siteId));
      if (site == null || !siteInScope(await getUserSiteIds(userId), body.siteId)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (!(await mayNameController(request, reply))) return;
      try {
        const id = await registerLocalController(body, ctxOf(request));
        await reply.status(201).send({ id });
      } catch (err) {
        const field = err instanceof AppError ? TAKEN_FIELD[err.code] : undefined;
        if (!(err instanceof AppError) || field == null) throw err;
        await reply.status(409).send({ error: err.message, code: err.code, field });
      }
    },
  );

  app.patch(
    '/local-controllers/:id',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Update a local controller',
        operationId: 'updateLocalController',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(updateBody),
        response: {
          200: successResponse,
          400: errorWith('Invalid request', [
            ERROR_CODES.LOCAL_CONTROLLER_DNS_NAME_INVALID,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          403: errorWith('DNS name needs certificates:write while a CA is set up', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: notFoundError,
          409: errorWith('DNS name taken', [ERROR_CODES.LOCAL_CONTROLLER_DNS_NAME_TAKEN]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof updateBody>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      if (body.dnsName != null && !(await mayNameController(request, reply))) return;
      await updateLocalController(id, body, ctxOf(request));
      return { success: true };
    },
  );

  app.delete(
    '/local-controllers/:id',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Delete a local controller without members or a delegated panel',
        operationId: 'deleteLocalController',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: successResponse,
          403: errorWith('Deleting a controller with a confirmed SIM needs sims:write', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: notFoundError,
          409: errorWith('Controller in use', [ERROR_CODES.LOCAL_CONTROLLER_IN_USE]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      // The delete takes the SIM out of the controller.
      if (await refuseConfirmedSimChange(request, reply, { stationId: id }, null)) return;
      await deleteLocalController(id, {
        ...ctxOf(request),
        canChangeSims: await mayChangeSims(request),
      });
      return { success: true };
    },
  );

  app.post(
    '/local-controllers/:id/members',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Connect a station through the local controller',
        description:
          'Stores the membership, sends the controller its member list, then sends an online OCPP 2.x station a network profile with the controller URL. OCPP 1.6 and offline stations: enter the returned URL on the station.',
        operationId: 'addLocalControllerMember',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(memberBody),
        response: {
          200: itemResponse(joinResult),
          400: errorWith('Invalid request', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Not found', [
            ERROR_CODES.LOCAL_CONTROLLER_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('Station cannot join', [
            ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
            ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
            ERROR_CODES.LOCAL_CONTROLLER_ADDRESS_INVALID,
            ERROR_CODES.LOCAL_CONTROLLER_FULL,
            ERROR_CODES.LOCAL_CONTROLLER_LIST_REFUSED,
            ERROR_CODES.LOCAL_CONTROLLER_MEMBER_INVALID,
            ERROR_CODES.LOCAL_CONTROLLER_MEMBER_TAKEN,
            ERROR_CODES.LOCAL_CONTROLLER_MEMBER_OUTSIDE_PANEL,
            ERROR_CODES.LOCAL_CONTROLLER_OFFLINE,
          ]),
          502: errorWith('Station refused', [
            ERROR_CODES.OCPP_COMMAND_FAILED,
            ERROR_CODES.STATION_SECURITY_CHANGE_REJECTED,
          ]),
          504: stationChangeTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof memberBody>;
      const siteId = await controllerSite(request, id);
      if (siteId == null) {
        await sendNotFound(reply);
        return;
      }
      return addMember(id, body.stationId, ctxOf(request), {
        ocppInterface: body.ocppInterface,
      });
    },
  );

  app.post(
    '/local-controllers/:id/members/:stationId/remove',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Connect a member station directly to the CSMS again',
        operationId: 'removeLocalControllerMember',
        security: [{ bearerAuth: [] }],
        params: zodSchema(memberParams),
        body: zodSchema(leaveBody),
        response: {
          200: itemResponse(leaveResult),
          400: errorWith('Invalid request', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Not found', [
            ERROR_CODES.LOCAL_CONTROLLER_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('Station under the delegated panel, or events still queued', [
            ERROR_CODES.CERTIFICATE_INSTALL_RUNNING,
            ERROR_CODES.STATION_CHANGE_IN_PROGRESS,
            ERROR_CODES.LOCAL_CONTROLLER_MEMBER_DELEGATED,
            ERROR_CODES.LOCAL_CONTROLLER_MEMBER_EVENTS,
          ]),
          502: errorWith('Station refused', [
            ERROR_CODES.OCPP_COMMAND_FAILED,
            ERROR_CODES.STATION_SECURITY_CHANGE_REJECTED,
          ]),
          504: stationChangeTimeoutResponse,
        },
      },
    },
    async (request, reply) => {
      const { id, stationId } = request.params as z.infer<typeof memberParams>;
      const body = (request.body ?? {}) as z.infer<typeof leaveBody>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return removeMember(id, stationId, ctxOf(request), { ocppInterface: body.ocppInterface });
    },
  );

  app.post(
    '/local-controllers/flagged-stations/:stationId/clear',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Clear the Local Controller flag of a station',
        description:
          'A station that reported a LocalController component without being registered as a local controller has its boots rejected. Clearing the flag makes it an ordinary station again; its later reports never flag it again. Audited.',
        operationId: 'clearLocalControllerFlag',
        security: [{ bearerAuth: [] }],
        params: zodSchema(flaggedStationParams),
        response: {
          200: itemResponse(flagCleared),
          404: errorWith('Not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof flaggedStationParams>;
      const [station] = await db
        .select({ siteId: chargingStations.siteId })
        .from(chargingStations)
        .where(and(eq(chargingStations.id, stationId), eq(chargingStations.kind, 'station')));
      const { userId } = request.user as { userId: string };
      if (station == null || !siteInScope(await getUserSiteIds(userId), station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      return { cleared: await clearUnregisteredControllerFlag(stationId, ctxOf(request)) };
    },
  );

  app.post(
    '/local-controllers/:id/member-list/send',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Send the local controller its member list again',
        operationId: 'sendLocalControllerMemberList',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: { 200: itemResponse(memberListResult), 404: notFoundError },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return { memberList: await resendMemberList(id, ctxOf(request)) };
    },
  );

  app.put(
    '/local-controllers/:id/delegation',
    {
      onRequest: [authorize('stations:write', 'loadManagement:write')],
      schema: {
        tags: ['Load Management'],
        summary: 'Delegate a panel subtree to the local controller, or end the delegation',
        operationId: 'setLocalControllerDelegation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(delegationBody),
        response: {
          200: successResponse,
          404: errorWith('Not found', [
            ERROR_CODES.LOCAL_CONTROLLER_NOT_FOUND,
            ERROR_CODES.PANEL_NOT_FOUND,
          ]),
          409: errorWith('Delegation refused', [
            ERROR_CODES.LOCAL_CONTROLLER_DELEGATION_INVALID,
            ERROR_CODES.LOCAL_CONTROLLER_STRATEGY_UNSUPPORTED,
            ERROR_CODES.LOCAL_CONTROLLER_VERSION_UNSUPPORTED,
            ERROR_CODES.LOCAL_CONTROLLER_EXTENSION_UNSUPPORTED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof delegationBody>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      await setDelegatedPanel(id, body.panelId, ctxOf(request));
      return { success: true };
    },
  );

  app.post(
    '/local-controllers/:id/certificate-requests/:csrId/sign',
    {
      onRequest: [authorize('stations:write', 'certificates:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Sign the local controller server certificate request',
        description:
          'Checks the operator-signed chain (the CSR key, exactly the registered DNS name, no CA, at most 90 days), or without a chain signs the CSR with the Local Controller CA, and sends CertificateSigned with the LCCertificate customData.',
        operationId: 'signLocalControllerCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(csrParams),
        body: zodSchema(signBody),
        response: {
          200: successResponse,
          400: errorWith('Invalid certificate', [
            ERROR_CODES.CERTIFICATE_ONLY,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Not found', [
            ERROR_CODES.LOCAL_CONTROLLER_NOT_FOUND,
            ERROR_CODES.CSR_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, csrId } = parseZodRequest(csrParams, request.params);
      const body = request.body as z.infer<typeof signBody>;
      const certificateChain =
        body.certificateChain != null ? certificatesOnly(body.certificateChain) : undefined;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      await signLcCertificate(id, csrId, certificateChain, ctxOf(request));
      return { success: true };
    },
  );

  app.post(
    '/local-controllers/:id/certificate/replace',
    {
      onRequest: [authorize('stations:write', 'certificates:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Ask the local controller for a new server certificate',
        description:
          'Sends TriggerMessage SignChargingStationCertificate with the LCCertificate customData. The new CSR is checked and signed like any LCCertificate request. Not queued.',
        operationId: 'replaceLocalControllerCertificate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: { 200: itemResponse(deliveryResult), 404: notFoundError },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return { delivery: await replaceLcCertificate(id, ctxOf(request)) };
    },
  );

  app.put(
    '/local-controllers/:id/functions',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Set the local controller functions',
        description:
          'Stores the LocalController.Functions value and sends it with SetVariables while the controller is online; an offline controller gets it at its next boot. Not queued.',
        operationId: 'setLocalControllerFunctions',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(functionsBody),
        response: {
          200: itemResponse(functionsResult),
          400: errorWith('Invalid functions', [ERROR_CODES.VALIDATION_ERROR]),
          404: notFoundError,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const { functions, base } = request.body as z.infer<typeof functionsBody>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return setLocalControllerFunctions(id, functions, ctxOf(request), base?.functions);
    },
  );

  app.put(
    '/local-controllers/:id/station-certificate-organization',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Set the local controller station certificate organization',
        description:
          'Stores the organization (O) a security profile 3 member certificate must name (OCPP A00.FR.404; empty for no check) and sends EVtivityLocalController.StationCertificateOrganization with SetVariables while the controller is online; an offline controller gets it at its next boot. Not queued.',
        operationId: 'setLocalControllerStationCertificateOrganization',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(csoNameBody),
        response: {
          200: itemResponse(csoNameResult),
          400: errorWith('Invalid organization', [ERROR_CODES.VALIDATION_ERROR]),
          404: notFoundError,
          409: errorWith(
            'Another person changed the organization after the caller loaded it',
            [ERROR_CODES.LOCAL_CONTROLLER_ORGANIZATION_CHANGED],
            {
              details: z
                .object({
                  csoName: z.string().describe('The stored organization now; empty for no check'),
                })
                .optional(),
            },
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const { csoName, base } = request.body as z.infer<typeof csoNameBody>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return setStationCertificateOrganization(id, csoName, ctxOf(request), base?.csoName);
    },
  );

  app.post(
    '/local-controllers/:id/held-messages/retry',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Ask the local controller to send its held messages again',
        description:
          'Sends DataTransfer com.evtivity.lc RetryHeldMessages: the controller sends the TransactionEvents it holds after repeated CSMS refusals again and reports its new held list. Not queued.',
        operationId: 'retryLocalControllerHeldMessages',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: { 200: itemResponse(heldRetryResult), 404: notFoundError },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return retryHeldMessages(id, ctxOf(request));
    },
  );

  app.post(
    '/local-controllers/:id/firmware-update',
    {
      onRequest: [authorize('stations:write', 'settings.firmware:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Update the local controller software',
        description:
          'Sends a controller software update (UpdateFirmware on the controller own connection): imageReference, the controller image named by digest, for a controller that runs in a container, or releaseVersion for one installed from a package (installKind native), which installs only a release signed by EVtivity. The controller and its updater install only an image of their configured repository named by digest, and install once no member charges, or at once with installWhileCharging (customData com.evtivity.lc). A new image that does not pass its health check within 10 minutes is rolled back. Status reports arrive as FirmwareStatusNotification with the requestId. Not queued: an offline controller answers delivery unreachable. 400 VALIDATION_ERROR for an image not named by digest, for the field that does not fit how the controller is installed, or for a release without packages; 409 LOCAL_CONTROLLER_PACKAGE_MISSING when the CSMS cannot update a controller on its platform (details.platform), such as Windows and macOS: install the newer package on that computer.',
        operationId: 'updateLocalControllerFirmware',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(firmwareUpdateBody),
        response: {
          200: itemResponse(firmwareUpdateResult),
          400: errorWith('Validation error or Local Controllers turned off', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.LOCAL_CONTROLLER_DISABLED,
          ]),
          404: notFoundError,
          409: errorWith('The CSMS cannot update a controller on its platform', [
            ERROR_CODES.LOCAL_CONTROLLER_PACKAGE_MISSING,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof firmwareUpdateBody>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return requestLocalControllerUpdate(id, body, ctxOf(request));
    },
  );

  app.post(
    '/local-controllers/:id/setup-code',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Create the setup code of a local controller',
        description:
          'Makes a one-time code, valid for 24 hours, that the Local Controller installer exchanges for the settings of this controller and a new password. An earlier code stops working. The code is returned once. Needs a signed-in session: an API key answers 403 SESSION_REQUIRED.',
        operationId: 'createLocalControllerSetupCode',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          201: itemResponse(setupCodeResult),
          403: errorWith('API key', [ERROR_CODES.SESSION_REQUIRED]),
          404: notFoundError,
          409: errorWith('Setup codes are not available for this controller', [
            ERROR_CODES.LOCAL_CONTROLLER_SETUP_UNAVAILABLE,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      if (await refuseApiKey(request, reply)) return;
      await reply.status(201).send(await createSetupCode(id, ctxOf(request)));
    },
  );

  app.delete(
    '/local-controllers/:id/setup-code',
    {
      onRequest: [authorize('stations:write', 'settings.stationConfig:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Revoke the open setup code of a local controller',
        operationId: 'revokeLocalControllerSetupCode',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: successResponse,
          403: errorWith('API key', [ERROR_CODES.SESSION_REQUIRED]),
          404: notFoundError,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      if (await refuseApiKey(request, reply)) return;
      await revokeSetupCode(id, ctxOf(request));
      return { success: true };
    },
  );

  app.post(
    '/local-controllers/:id/members/install-ca',
    {
      onRequest: [authorize('stations:write', 'certificates:write')],
      schema: {
        tags: ['Stations'],
        summary: 'Install the Local Controller CA certificate on every member',
        description:
          'Sends InstallCertificate CSMSRootCertificate (CentralSystemRootCertificate on OCPP 1.6) with the Local Controller CA certificate to each online member, so it trusts the controller server certificate. Not queued.',
        operationId: 'installLocalControllerCaOnMembers',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: itemResponse(caInstallResult),
          404: notFoundError,
          409: errorWith('No Local Controller CA', [
            ERROR_CODES.LOCAL_CONTROLLER_CA_NOT_CONFIGURED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      if ((await controllerSite(request, id)) == null) {
        await sendNotFound(reply);
        return;
      }
      return installOperatorCaOnMembers(id, ctxOf(request));
    },
  );

  app.get(
    '/local-controllers/:id/eligible-stations',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Stations of the controller site that can join it',
        operationId: 'listLocalControllerEligibleStations',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: { 200: arrayResponse(memberItem), 404: notFoundError },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof idParams>;
      const siteId = await controllerSite(request, id);
      if (siteId == null) {
        await sendNotFound(reply);
        return;
      }
      return db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
          securityProfile: chargingStations.securityProfile,
          circuitId: chargingStations.circuitId,
        })
        .from(chargingStations)
        .where(
          and(
            eq(chargingStations.siteId, siteId),
            isOperatorStation(),
            sql`${chargingStations.localControllerId} IS NULL`,
            inArray(chargingStations.securityProfile, [2, 3]),
          ),
        )
        .orderBy(desc(chargingStations.createdAt), desc(chargingStations.id))
        .limit(500);
    },
  );
}

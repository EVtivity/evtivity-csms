// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  publishOcppCommand,
  buildCampaignUpdateFirmware,
  FIRMWARE_RETRIES_MAX,
  FIRMWARE_RETRY_INTERVAL_MAX_SECONDS,
  FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH,
  FIRMWARE_VERSION_MAX_LENGTH,
  FIRMWARE_URL_MAX_LENGTH,
  FIRMWARE_URL_PATTERN,
} from '@evtivity/lib';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  eq,
  and,
  count,
  isNotNull,
  isNull,
  asc,
  inArray,
  ne,
  sql as sqlText,
  type SQL,
} from 'drizzle-orm';
import { ID_PARAMS } from '../lib/id-validation.js';
import {
  db,
  client,
  applyFirmwareCampaignStationStatus,
  rejectFirmwareUpdate,
  dropQueuedCampaignFirmwareUpdates,
  endUnsentCampaignUpdate,
  isFirmwareCampaignActive,
  publishFirmwareCampaignChanges,
  newFirmwareRequestId,
  firmwareCampaigns,
  firmwareCampaignStations,
  firmwareCampaignPublications,
  firmwareCampaignStatusEnum,
  createFirmwareCampaignPublications,
  recordFirmwarePublicationStatus,
  failFirmwarePublicationMembers,
  isLocalControllerEnabled,
  type FirmwarePublication,
  firmwareUpdates,
  chargingStations,
  sites,
  vendors,
  writeAudit,
  firmwareCampaignAuditLog,
  isOperatorStation,
} from '@evtivity/database';
import { getAuditActor } from '../lib/audit-actor.js';
import { zodSchema } from '../lib/zod-schema.js';
import { paginationQuery } from '../lib/pagination.js';
import {
  firmwareCampaignListSort,
  firmwareCampaignStationListSort,
} from '../lib/sorts/firmware-campaign-list-sort.js';
import { matchingStationListSort } from '../lib/sorts/matching-station-list-sort.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  paginatedResponse,
  itemResponse,
  successResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { FIRMWARE_CHECKSUM_PATTERN } from '@evtivity/lib/local-controller-update';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import { getUserSiteIds } from '../lib/site-access.js';
import {
  findScopedFirmwareCampaign,
  firmwareCampaignInScopeSql,
  targetFilterNotFound,
  targetFilterOutOfScope,
  isRestrictedCompanyWideWrite,
} from '../lib/fleet-operation-scope.js';

const CAMPAIGN_NOT_FOUND = { error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' };
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { REDACTED, maskUrlPassword } from '@evtivity/ocpp-protocol/secret-config';
import { assertMaskableUrlPasswords } from '../lib/station-credential-guard.js';
import {
  assertFirmwareSignature,
  firmwareSignatureField,
  firmwareSigningCertificateField,
} from '../lib/firmware-signature.js';

const campaignItem = z
  .object({
    id: z.string().describe('Campaign ID'),
    name: z.string().describe('Campaign name'),
    firmwareUrl: z.string().describe('Firmware download URL'),
    version: z.string().nullable().describe('Firmware version'),
    signingCertificate: z
      .string()
      .nullable()
      .describe('PEM Firmware Signing certificate sent with UpdateFirmware, null when unsigned'),
    signature: z
      .string()
      .nullable()
      .describe('Base64 firmware signature sent with UpdateFirmware, null when unsigned'),
    retries: z
      .number()
      .int()
      .nullable()
      .describe('Download retries sent with UpdateFirmware, null leaves it to the station'),
    retryInterval: z
      .number()
      .int()
      .nullable()
      .describe('Seconds between download retries, null leaves it to the station'),
    installDateTime: z
      .string()
      .nullable()
      .describe(
        'Install time sent as firmware.installDateTime, null installs when the station can',
      ),
    serveFromLocalController: z
      .boolean()
      .describe('Members of a Local Controller download the firmware from their controller'),
    firmwareChecksum: z
      .string()
      .nullable()
      .describe('MD5 of the firmware file the controllers check, null when not served by them'),
    status: z.enum(firmwareCampaignStatusEnum.enumValues).describe('Campaign status'),
    targetFilter: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Filter selecting target stations'),
    createdById: z.string().nullable().describe('User ID that created the campaign'),
    createdAt: z.string().describe('Row creation timestamp'),
    updatedAt: z.string().describe('Row last update timestamp'),
  })
  .loose();

const campaignDetailItem = campaignItem
  .extend({
    publications: z
      .array(
        z
          .object({
            id: z.number().int().describe('Publication ID'),
            controllerId: z.string().describe('Local controller ID (charging station ID)'),
            controllerIdentity: z.string().describe('Local controller OCPP identity'),
            status: z
              .string()
              .describe(
                'Last PublishFirmwareStatus of the controller, Pending before any report. Set by the CSMS: CommandFailed (the command was not sent), ControllerOffline (it expired in the queue), ControllerTimeout (no answer and no report), CampaignCanceled (the campaign was cancelled before it was sent)',
              ),
            location: z
              .string()
              .nullable()
              .describe('HTTPS location the members download from, set once Published'),
            updatedAt: z.string().describe('Last change'),
          })
          .loose(),
      )
      .describe('One per Local Controller serving its members, empty otherwise'),
  })
  .loose();

const fwMatchingStationItem = z
  .object({
    id: z.string().describe('Station UUID'),
    stationId: z.string().describe('Human-readable station identifier'),
    model: z.string().nullable().describe('Station model'),
    firmwareVersion: z.string().nullable().describe('Currently installed firmware version'),
    isOnline: z.boolean().describe('Whether the station is currently connected'),
    siteName: z.string().nullable().describe('Site name'),
    vendorName: z.string().nullable().describe('Vendor name'),
  })
  .loose();

const filterOptionsResponse = z
  .object({
    sites: z
      .array(
        z
          .object({
            id: z.string().describe('Site identifier'),
            name: z.string().describe('Site display name'),
          })
          .loose(),
      )
      .describe('Sites available for targeting'),
    vendors: z
      .array(
        z
          .object({
            id: z.string().describe('Vendor identifier'),
            name: z.string().describe('Vendor display name'),
          })
          .loose(),
      )
      .describe('Vendors available for targeting'),
    models: z.array(z.string()).describe('Distinct station models available for targeting'),
    stations: z
      .array(
        z
          .object({
            id: z.string().describe('Station UUID'),
            stationId: z.string().describe('Human-readable station identifier'),
          })
          .loose(),
      )
      .describe('Stations matching the current filter'),
  })
  .loose();

const campaignParams = z.object({ id: z.string().describe('Campaign ID') });

const retriesField = z
  .number()
  .int()
  .min(0)
  .max(FIRMWARE_RETRIES_MAX)
  .describe(`Download retries (0 to ${String(FIRMWARE_RETRIES_MAX)}, 0 means none)`);
const retryIntervalField = z
  .number()
  .int()
  .min(1)
  .max(FIRMWARE_RETRY_INTERVAL_MAX_SECONDS)
  .describe(
    `Seconds between download retries (1 to ${String(FIRMWARE_RETRY_INTERVAL_MAX_SECONDS)})`,
  );
const installDateTimeField = z.iso
  .datetime({ offset: true })
  .describe('Install time (ISO 8601); the station downloads first and installs at this time');

const serveFromLocalControllerField = z
  .boolean()
  .describe(
    'Members of a Local Controller download the firmware from their controller, which downloads it once (PublishFirmware); needs firmwareChecksum and the Local Controllers switch',
  );
const firmwareChecksumField = z
  .string()
  .regex(FIRMWARE_CHECKSUM_PATTERN)
  .describe('MD5 of the whole firmware file, 32 hexadecimal characters (PublishFirmware checksum)');

const campaignNameField = z
  .string()
  .min(1)
  .max(FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH)
  .describe(`Campaign name, at most ${String(FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH)} characters`);
const firmwareUrlField = z
  .url()
  .max(FIRMWARE_URL_MAX_LENGTH)
  .regex(FIRMWARE_URL_PATTERN)
  .describe(
    `Firmware download URL (http, https, ftp, ftps or sftp), at most ${String(FIRMWARE_URL_MAX_LENGTH)} characters`,
  );
const versionField = z
  .string()
  .max(FIRMWARE_VERSION_MAX_LENGTH)
  .describe(`Firmware version, at most ${String(FIRMWARE_VERSION_MAX_LENGTH)} characters`);

const createCampaignBody = z.object({
  serveFromLocalController: serveFromLocalControllerField.optional(),
  firmwareChecksum: firmwareChecksumField.optional(),
  name: campaignNameField,
  firmwareUrl: firmwareUrlField,
  version: versionField.optional(),
  retries: retriesField.optional(),
  retryInterval: retryIntervalField.optional(),
  installDateTime: installDateTimeField.optional(),
  signingCertificate: firmwareSigningCertificateField.optional(),
  signature: firmwareSignatureField.optional(),
  targetFilter: z
    .object({
      siteId: z.string().optional(),
      vendorId: z.string().optional(),
      model: z.string().optional(),
      stationId: z.string().optional(),
      firmwareVersion: z.string().optional(),
    })
    .optional()
    .describe('Filter to select target stations'),
});

const updateCampaignBody = z.object({
  serveFromLocalController: serveFromLocalControllerField.optional(),
  firmwareChecksum: firmwareChecksumField.nullable().optional(),
  name: campaignNameField.optional(),
  firmwareUrl: firmwareUrlField.optional(),
  version: versionField
    .nullable()
    .optional()
    .describe(
      `Firmware version, at most ${String(FIRMWARE_VERSION_MAX_LENGTH)} characters; null clears it`,
    ),
  retries: retriesField.nullable().optional(),
  retryInterval: retryIntervalField.nullable().optional(),
  installDateTime: installDateTimeField.nullable().optional(),
  signingCertificate: firmwareSigningCertificateField
    .nullable()
    .optional()
    .describe('PEM Firmware Signing certificate; null clears it (with signature)'),
  signature: firmwareSignatureField
    .nullable()
    .optional()
    .describe('Base64 firmware signature; null clears it (with signingCertificate)'),
  targetFilter: z
    .object({
      siteId: z.string().optional(),
      vendorId: z.string().optional(),
      model: z.string().optional(),
      stationId: z.string().optional(),
      firmwareVersion: z.string().optional(),
    })
    .nullable()
    .optional(),
});

const fwFilterOptionsQuery = z.object({
  siteId: z.string().optional().describe('Filter stations by site'),
  vendorId: z.string().optional().describe('Filter stations by vendor'),
  model: z.string().optional().describe('Filter stations by model'),
  stationId: ID_PARAMS.stationId
    .optional()
    .describe('A chosen station, which the list then holds however many there are'),
});

type CampaignTargetFilter = z.infer<typeof createCampaignBody>['targetFilter'];

/**
 * The station conditions of a campaign target filter. The matching stations
 * preview and the start use the same conditions, so the preview shows what a
 * start targets (the start adds the online check).
 */
function targetFilterConditions(filter: CampaignTargetFilter | null): SQL[] {
  // Conformance test stations are never a campaign target, nor is a blocked station: the
  // CSMS refuses its connections, so the campaign would wait for it forever.
  const conditions: SQL[] = [isOperatorStation(), ne(chargingStations.onboardingStatus, 'blocked')];
  if (filter?.siteId) conditions.push(eq(chargingStations.siteId, filter.siteId));
  if (filter?.vendorId) conditions.push(eq(chargingStations.vendorId, filter.vendorId));
  if (filter?.model) conditions.push(eq(chargingStations.model, filter.model));
  if (filter?.stationId) conditions.push(eq(chargingStations.id, filter.stationId));
  if (filter?.firmwareVersion) {
    conditions.push(eq(chargingStations.firmwareVersion, filter.firmwareVersion));
  }
  return conditions;
}

/**
 * A campaign as a reply shows it. The stored firmware URL keeps the password
 * of its userinfo (`ftp://user:password@host/fw.bin`): stations still to be
 * sent the campaign need it. A reply shows it only to a caller with
 * `settings.system:read`, the permission that reads stored secrets (P12);
 * everyone else gets the password as `[redacted]`.
 */
function campaignView<T extends { firmwareUrl: string }>(campaign: T, showSecrets: boolean): T {
  return showSecrets
    ? campaign
    : { ...campaign, firmwareUrl: maskUrlPassword(campaign.firmwareUrl) };
}

async function showsCampaignSecrets(request: FastifyRequest): Promise<boolean> {
  return requestHasPermission(request, 'settings.system:read');
}

/**
 * Whether a sent firmware URL still holds the masked password a reply showed
 * (`[redacted]`, or `%5Bredacted%5D` after a URL parser encoded it): stored,
 * the placeholder would become the password. The raw form fails the `uri`
 * schema already; the CSMS sends the URL only when the operator changed it.
 */
function holdsMaskedPassword(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes(`:${REDACTED}@`) ||
    lower.includes(`:${encodeURIComponent(REDACTED).toLowerCase()}@`)
  );
}

const LOCAL_CONTROLLER_DISABLED = {
  error: 'Local controllers are turned off in Settings',
  code: 'LOCAL_CONTROLLER_DISABLED',
};

/**
 * Serving from Local Controllers needs the MD5 the controllers check and the
 * Local Controllers switch. Returns the 400 to send, or null.
 */
async function localControllerDeliveryProblem(
  serve: boolean,
  checksum: string | null,
): Promise<{ error: string; code: string } | null> {
  if (!serve) return null;
  if (checksum == null) {
    return {
      error: 'firmwareChecksum is required to serve the firmware from local controllers',
      code: 'VALIDATION_ERROR',
    };
  }
  if (!(await isLocalControllerEnabled())) return LOCAL_CONTROLLER_DISABLED;
  return null;
}

function emptyToNull(value: string | null | undefined): string | null {
  return value == null || value.trim() === '' ? null : value.trim();
}

/**
 * Sends PublishFirmware to each controller of the campaign: the controller
 * downloads the firmware once, checks the MD5 and serves it to its members.
 * A controller offline at the start gets it from the offline queue. A publish
 * that fails ends the publication (CommandFailed), which fails its members.
 */
async function publishCampaignFirmware(
  request: FastifyRequest,
  campaign: typeof firmwareCampaigns.$inferSelect,
  publications: readonly FirmwarePublication[],
): Promise<void> {
  if (publications.length === 0 || campaign.firmwareChecksum == null) return;
  const controllers = await db
    .select({ id: chargingStations.id, stationId: chargingStations.stationId })
    .from(chargingStations)
    .where(
      inArray(
        chargingStations.id,
        publications.map((p) => p.controllerStationId),
      ),
    );
  const ocppIdOf = new Map(controllers.map((c) => [c.id, c.stationId]));
  const pubsub = getPubSub();
  for (const publication of publications) {
    const stationOcppId = ocppIdOf.get(publication.controllerStationId);
    try {
      if (stationOcppId == null) throw new Error('controller station not found');
      // Cancelled since the start: the controller need not download the file any more.
      if (!(await isFirmwareCampaignActive(client, campaign.id))) {
        await failFirmwarePublication(client, publication, 'CampaignCanceled');
        continue;
      }
      await publishOcppCommand(pubsub, {
        stationId: stationOcppId,
        action: 'PublishFirmware',
        payload: {
          location: campaign.firmwareUrl,
          checksum: campaign.firmwareChecksum,
          requestId: publication.requestId,
          ...(campaign.retries != null ? { retries: campaign.retries } : {}),
          ...(campaign.retryInterval != null ? { retryInterval: campaign.retryInterval } : {}),
        },
      });
    } catch (err) {
      request.log.warn(
        { err, campaignId: campaign.id, controller: publication.controllerStationId },
        'firmware-campaign: PublishFirmware not published; its members fail',
      );
      try {
        await failFirmwarePublication(client, publication, 'CommandFailed');
      } catch (recordErr) {
        request.log.warn(
          { err: recordErr, campaignId: campaign.id },
          'firmware-campaign: failed publication could not be recorded',
        );
      }
    }
  }
}

async function failFirmwarePublication(
  sql: typeof client,
  publication: FirmwarePublication,
  status: 'CommandFailed' | 'CampaignCanceled',
): Promise<void> {
  const change = await recordFirmwarePublicationStatus(sql, {
    controllerStationId: publication.controllerStationId,
    requestId: publication.requestId,
    status,
    location: null,
  });
  if (change == null) return;
  await failFirmwarePublicationMembers(sql, {
    publicationId: change.id,
    campaignId: change.campaignId,
    errorInfo: status,
  });
}

const campaignListQuery = paginationQuery.extend(firmwareCampaignListSort.query);

/** The campaign detail query: the page of station progress and its sort. */
const campaignDetailQuery = paginationQuery.extend(firmwareCampaignStationListSort.query);

export function firmwareCampaignRoutes(app: FastifyInstance): void {
  // Filter options for target filter dropdowns
  app.get(
    '/firmware-campaigns/filter-options',
    {
      onRequest: [authorize('settings.firmware:read')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Get filter options for firmware campaign targeting',
        operationId: 'getFirmwareCampaignFilterOptions',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(fwFilterOptionsQuery),
        response: { 200: itemResponse(filterOptionsResponse) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof fwFilterOptionsQuery>;
      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);

      const siteQuery = db.select({ id: sites.id, name: sites.name }).from(sites);
      const [siteRows, vendorRows, modelRows] = await Promise.all([
        accessibleSiteIds != null
          ? siteQuery.where(inArray(sites.id, accessibleSiteIds)).orderBy(asc(sites.name))
          : siteQuery.orderBy(asc(sites.name)),
        db.select({ id: vendors.id, name: vendors.name }).from(vendors).orderBy(asc(vendors.name)),
        db
          .selectDistinct({ model: chargingStations.model })
          .from(chargingStations)
          .where(
            accessibleSiteIds != null
              ? and(
                  isNotNull(chargingStations.model),
                  isOperatorStation(),
                  inArray(chargingStations.siteId, accessibleSiteIds),
                )
              : and(isNotNull(chargingStations.model), isOperatorStation()),
          )
          .orderBy(asc(chargingStations.model)),
      ]);

      const stationConds = [isOperatorStation()];
      if (query.siteId) stationConds.push(eq(chargingStations.siteId, query.siteId));
      if (query.vendorId) stationConds.push(eq(chargingStations.vendorId, query.vendorId));
      if (query.model) stationConds.push(eq(chargingStations.model, query.model));
      if (accessibleSiteIds != null && accessibleSiteIds.length > 0) {
        stationConds.push(inArray(chargingStations.siteId, accessibleSiteIds));
      }

      const stationRows =
        accessibleSiteIds != null && accessibleSiteIds.length === 0
          ? []
          : await db
              .select({ id: chargingStations.id, stationId: chargingStations.stationId })
              .from(chargingStations)
              .where(and(...stationConds))
              .orderBy(
                // The chosen station first, so the limit never leaves it out.
                ...(query.stationId != null
                  ? [sqlText`${chargingStations.id} <> ${query.stationId}`]
                  : []),
                asc(chargingStations.stationId),
              )
              .limit(500);

      return {
        sites: siteRows,
        vendors: vendorRows,
        models: modelRows.map((r) => r.model as string),
        stations: stationRows,
      };
    },
  );

  // List campaigns
  app.get(
    '/firmware-campaigns',
    {
      onRequest: [authorize('settings.firmware:read')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'List firmware campaigns',
        operationId: 'listFirmwareCampaigns',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(campaignListQuery),
        response: { 200: paginatedResponse(campaignItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof campaignListQuery>;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      // A restricted user sees only the campaigns that cover its sites alone.
      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const scope =
        accessibleSiteIds != null
          ? firmwareCampaignInScopeSql(accessibleSiteIds, userId)
          : undefined;

      const [data, countResult] = await Promise.all([
        db
          .select()
          .from(firmwareCampaigns)
          .where(scope)
          .orderBy(...firmwareCampaignListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(firmwareCampaigns).where(scope),
      ]);

      const showSecrets = await showsCampaignSecrets(request);
      return {
        data: await hideInvisibleUsers(
          request,
          data.map((c) => campaignView(c, showSecrets)),
          ['createdById'],
        ),
        total: countResult[0]?.total ?? 0,
      } satisfies PaginatedResponse<(typeof data)[number]>;
    },
  );

  // Get campaign detail
  app.get(
    '/firmware-campaigns/:id',
    {
      onRequest: [authorize('settings.firmware:read')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Get firmware campaign with station progress',
        operationId: 'getFirmwareCampaign',
        security: [{ bearerAuth: [] }],
        params: zodSchema(campaignParams),
        querystring: zodSchema(campaignDetailQuery),
        response: {
          200: itemResponse(campaignDetailItem),
          404: errorWith('Campaign not found', [ERROR_CODES.CAMPAIGN_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof campaignParams>;
      const detailQuery = request.query as z.infer<typeof campaignDetailQuery>;
      const { page, limit } = detailQuery;
      const offset = (page - 1) * limit;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const campaign = await findScopedFirmwareCampaign(id, accessibleSiteIds, userId);
      if (campaign == null) {
        await reply.status(404).send({ error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' });
        return;
      }

      const [stations, [countResult], statusCounts, publications] = await Promise.all([
        db
          .select({
            id: firmwareCampaignStations.id,
            stationId: firmwareCampaignStations.stationId,
            stationName: chargingStations.stationId,
            status: firmwareCampaignStations.status,
            errorInfo: firmwareCampaignStations.errorInfo,
            updatedAt: firmwareCampaignStations.updatedAt,
            acceptedAt: firmwareUpdates.acceptedAt,
          })
          .from(firmwareCampaignStations)
          .innerJoin(chargingStations, eq(firmwareCampaignStations.stationId, chargingStations.id))
          // One update for each station of a campaign: it is recorded with the only dispatch.
          .leftJoin(
            firmwareUpdates,
            and(
              eq(firmwareUpdates.campaignId, firmwareCampaignStations.campaignId),
              eq(firmwareUpdates.stationId, firmwareCampaignStations.stationId),
              isNull(firmwareUpdates.status),
            ),
          )
          .where(eq(firmwareCampaignStations.campaignId, id))
          .orderBy(...firmwareCampaignStationListSort.orderBy(detailQuery))
          .limit(limit)
          .offset(offset),
        db
          .select({ total: count() })
          .from(firmwareCampaignStations)
          .where(eq(firmwareCampaignStations.campaignId, id)),
        db
          .select({
            status: firmwareCampaignStations.status,
            count: count(),
          })
          .from(firmwareCampaignStations)
          .where(eq(firmwareCampaignStations.campaignId, id))
          .groupBy(firmwareCampaignStations.status),
        db
          .select({
            id: firmwareCampaignPublications.id,
            controllerId: firmwareCampaignPublications.controllerStationId,
            controllerIdentity: chargingStations.stationId,
            status: firmwareCampaignPublications.status,
            location: firmwareCampaignPublications.location,
            updatedAt: firmwareCampaignPublications.updatedAt,
          })
          .from(firmwareCampaignPublications)
          .innerJoin(
            chargingStations,
            eq(firmwareCampaignPublications.controllerStationId, chargingStations.id),
          )
          .where(eq(firmwareCampaignPublications.campaignId, id))
          .orderBy(asc(chargingStations.stationId)),
      ]);

      const counts: Record<string, number> = {};
      for (const row of statusCounts) {
        counts[row.status] = row.count;
      }

      const [shown = campaign] = await hideInvisibleUsers(request, [campaign], ['createdById']);
      return {
        ...campaignView(shown, await showsCampaignSecrets(request)),
        stations,
        publications,
        stationsTotal: countResult?.total ?? 0,
        installedCount: counts['installed'] ?? 0,
        failedCount: counts['failed'] ?? 0,
        pendingCount: counts['pending'] ?? 0,
        downloadingCount: counts['downloading'] ?? 0,
        downloadedCount: counts['downloaded'] ?? 0,
        installingCount: counts['installing'] ?? 0,
      };
    },
  );

  // Create campaign
  app.post(
    '/firmware-campaigns',
    {
      onRequest: [authorize('settings.firmware:write')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Create a firmware campaign',
        operationId: 'createFirmwareCampaign',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createCampaignBody),
        response: {
          201: itemResponse(campaignItem),
          400: errorWith('Validation error or Local Controllers turned off', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.LOCAL_CONTROLLER_DISABLED,
          ]),
          404: errorWith('Target not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.CAMPAIGN_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createCampaignBody>;
      const userId = (request.user as { userId: string }).userId;
      assertMaskableUrlPasswords(body.firmwareUrl, 'firmwareUrl');
      assertFirmwareSignature(body.signingCertificate, body.signature);
      const createSiteIds = await getUserSiteIds(userId);
      // A campaign without a site or station targets every site: creating
      // one needs access to every site.
      if (isRestrictedCompanyWideWrite(createSiteIds, body.targetFilter)) {
        await reply.status(404).send(CAMPAIGN_NOT_FOUND);
        return;
      }
      const outOfScope = await targetFilterOutOfScope(body.targetFilter, createSiteIds);
      if (outOfScope != null) {
        await reply.status(404).send(targetFilterNotFound(outOfScope));
        return;
      }
      const serveFromLocalController = body.serveFromLocalController ?? false;
      const firmwareChecksum = body.firmwareChecksum?.toLowerCase() ?? null;
      const deliveryProblem = await localControllerDeliveryProblem(
        serveFromLocalController,
        firmwareChecksum,
      );
      if (deliveryProblem != null) {
        await reply.status(400).send(deliveryProblem);
        return;
      }

      const [campaign] = await db
        .insert(firmwareCampaigns)
        .values({
          name: body.name,
          firmwareUrl: body.firmwareUrl,
          version: body.version ?? null,
          retries: body.retries ?? null,
          retryInterval: body.retryInterval ?? null,
          installDateTime: body.installDateTime != null ? new Date(body.installDateTime) : null,
          signingCertificate: emptyToNull(body.signingCertificate),
          signature: emptyToNull(body.signature),
          serveFromLocalController,
          firmwareChecksum,
          targetFilter: body.targetFilter ?? null,
          createdById: userId,
        })
        .returning();

      if (campaign != null) {
        const actor = getAuditActor(request);
        await writeAudit(
          { table: firmwareCampaignAuditLog, idColumn: 'campaign_id' },
          {
            entityId: campaign.id,
            entityIdSnapshot: campaign.id,
            action: 'created',
            ...actor,
            after: campaign,
          },
          db,
          request.log,
        );
      }

      return reply
        .status(201)
        .send(
          campaign != null ? campaignView(campaign, await showsCampaignSecrets(request)) : campaign,
        );
    },
  );

  // Update campaign (draft only)
  app.patch(
    '/firmware-campaigns/:id',
    {
      onRequest: [authorize('settings.firmware:write')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Update a draft firmware campaign',
        operationId: 'updateFirmwareCampaign',
        security: [{ bearerAuth: [] }],
        params: zodSchema(campaignParams),
        body: zodSchema(updateCampaignBody),
        response: {
          200: itemResponse(campaignItem),
          400: errorWith('Validation error or Local Controllers turned off', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.LOCAL_CONTROLLER_DISABLED,
          ]),
          404: errorWith('Campaign, site or station not found', [
            ERROR_CODES.CAMPAIGN_NOT_FOUND,
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('The campaign was started already', [ERROR_CODES.NOT_DRAFT]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof campaignParams>;
      const {
        signingCertificate,
        signature,
        installDateTime,
        serveFromLocalController,
        firmwareChecksum,
        ...fields
      } = request.body as z.infer<typeof updateCampaignBody>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const campaign = await findScopedFirmwareCampaign(id, accessibleSiteIds, userId);
      // Editing a campaign that targets every site, or widening one to every
      // site, needs access to every site: otherwise a restricted user could
      // turn another operator's draft into an all-site rollout.
      if (
        campaign == null ||
        isRestrictedCompanyWideWrite(accessibleSiteIds, campaign.targetFilter) ||
        (fields.targetFilter !== undefined &&
          isRestrictedCompanyWideWrite(accessibleSiteIds, fields.targetFilter))
      ) {
        await reply.status(404).send({ error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' });
        return;
      }
      if (campaign.status !== 'draft') {
        await reply
          .status(409)
          .send({ error: 'Only draft campaigns can be updated', code: 'NOT_DRAFT' });
        return;
      }
      const outOfScope = await targetFilterOutOfScope(fields.targetFilter, accessibleSiteIds);
      if (outOfScope != null) {
        await reply.status(404).send(targetFilterNotFound(outOfScope));
        return;
      }

      if (fields.firmwareUrl !== undefined && holdsMaskedPassword(fields.firmwareUrl)) {
        await reply.status(400).send({
          error: 'Enter the firmware URL password again: the sent URL holds the masked password',
          code: 'VALIDATION_ERROR',
          field: 'firmwareUrl',
        });
        return;
      }
      if (fields.firmwareUrl !== undefined) {
        assertMaskableUrlPasswords(fields.firmwareUrl, 'firmwareUrl');
      }

      // The signing fields are checked as the campaign will hold them.
      const nextSigningCertificate =
        signingCertificate !== undefined
          ? emptyToNull(signingCertificate)
          : campaign.signingCertificate;
      const nextSignature = signature !== undefined ? emptyToNull(signature) : campaign.signature;
      assertFirmwareSignature(nextSigningCertificate, nextSignature);
      const nextServe = serveFromLocalController ?? campaign.serveFromLocalController;
      const nextChecksum =
        firmwareChecksum !== undefined
          ? (firmwareChecksum?.toLowerCase() ?? null)
          : campaign.firmwareChecksum;
      const deliveryProblem = await localControllerDeliveryProblem(nextServe, nextChecksum);
      if (deliveryProblem != null) {
        await reply.status(400).send(deliveryProblem);
        return;
      }

      const [updated] = await db
        .update(firmwareCampaigns)
        .set({
          ...fields,
          ...(installDateTime !== undefined
            ? { installDateTime: installDateTime != null ? new Date(installDateTime) : null }
            : {}),
          signingCertificate: nextSigningCertificate,
          signature: nextSignature,
          serveFromLocalController: nextServe,
          firmwareChecksum: nextChecksum,
          updatedAt: new Date(),
        })
        // Draft re-checked in the write: a Start that committed after the read
        // above must not get its URL, filter or schedule rewritten while its
        // updates are out (offline stations would get a different firmware).
        .where(and(eq(firmwareCampaigns.id, id), eq(firmwareCampaigns.status, 'draft')))
        .returning();
      if (updated == null) {
        await reply
          .status(409)
          .send({ error: 'Only draft campaigns can be updated', code: 'NOT_DRAFT' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: firmwareCampaignAuditLog, idColumn: 'campaign_id' },
        {
          entityId: updated.id,
          entityIdSnapshot: updated.id,
          action: 'updated',
          ...actor,
          before: campaign,
          after: updated,
        },
        db,
        request.log,
      );

      const [shown = updated] = await hideInvisibleUsers(request, [updated], ['createdById']);
      return campaignView(shown, await showsCampaignSecrets(request));
    },
  );

  // Delete campaign (draft only)
  app.delete(
    '/firmware-campaigns/:id',
    {
      onRequest: [authorize('settings.firmware:write')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Delete a draft firmware campaign',
        operationId: 'deleteFirmwareCampaign',
        security: [{ bearerAuth: [] }],
        params: zodSchema(campaignParams),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Campaign not found', [ERROR_CODES.CAMPAIGN_NOT_FOUND]),
          409: errorWith('The campaign was started already', [ERROR_CODES.NOT_DRAFT]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof campaignParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const campaign = await findScopedFirmwareCampaign(id, accessibleSiteIds, userId);
      if (campaign == null) {
        await reply.status(404).send({ error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' });
        return;
      }
      if (campaign.status !== 'draft') {
        await reply
          .status(409)
          .send({ error: 'Only draft campaigns can be deleted', code: 'NOT_DRAFT' });
        return;
      }

      const deleted = await db
        .delete(firmwareCampaigns)
        .where(and(eq(firmwareCampaigns.id, id), eq(firmwareCampaigns.status, 'draft')))
        .returning({ id: firmwareCampaigns.id });
      if (deleted.length === 0) {
        await reply
          .status(409)
          .send({ error: 'Only draft campaigns can be deleted', code: 'NOT_DRAFT' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: firmwareCampaignAuditLog, idColumn: 'campaign_id' },
        {
          entityId: null,
          entityIdSnapshot: id,
          action: 'deleted',
          ...actor,
          before: campaign,
        },
        db,
        request.log,
      );

      return reply.status(204).send();
    },
  );

  const fwMatchingStationsQuery = paginationQuery.extend({
    status: z.enum(['online', 'offline']).optional().describe('Filter by online status'),
    ...matchingStationListSort.query,
  });

  // Preview matching stations for a campaign's target filter
  app.get(
    '/firmware-campaigns/:id/matching-stations',
    {
      onRequest: [authorize('settings.firmware:read')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Preview stations matching the campaign target filter',
        operationId: 'listFirmwareCampaignMatchingStations',
        security: [{ bearerAuth: [] }],
        params: zodSchema(campaignParams),
        querystring: zodSchema(fwMatchingStationsQuery),
        response: {
          200: paginatedResponse(fwMatchingStationItem),
          404: errorWith('Campaign not found', [ERROR_CODES.CAMPAIGN_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof campaignParams>;
      const query = request.query as z.infer<typeof fwMatchingStationsQuery>;
      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const campaign = await findScopedFirmwareCampaign(id, accessibleSiteIds, userId);
      if (campaign == null) {
        await reply.status(404).send({ error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' });
        return;
      }

      // Show all stations matching the filter (online + offline), as the start
      // targets them: online ones get the update at once, offline ones when
      // they connect.
      const conditions = targetFilterConditions(campaign.targetFilter as CampaignTargetFilter);
      if (query.status === 'online') conditions.push(eq(chargingStations.isOnline, true));
      if (query.status === 'offline') conditions.push(eq(chargingStations.isOnline, false));

      if (accessibleSiteIds != null && accessibleSiteIds.length === 0)
        return { data: [], total: 0 };
      if (accessibleSiteIds != null)
        conditions.push(inArray(chargingStations.siteId, accessibleSiteIds));

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, countResult] = await Promise.all([
        db
          .select({
            id: chargingStations.id,
            stationId: chargingStations.stationId,
            model: chargingStations.model,
            firmwareVersion: chargingStations.firmwareVersion,
            isOnline: chargingStations.isOnline,
            siteName: sites.name,
            vendorName: vendors.name,
          })
          .from(chargingStations)
          .leftJoin(sites, eq(chargingStations.siteId, sites.id))
          .leftJoin(vendors, eq(chargingStations.vendorId, vendors.id))
          .where(whereClause)
          .orderBy(...matchingStationListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ total: count() }).from(chargingStations).where(whereClause),
      ]);

      return { data, total: countResult[0]?.total ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // Start campaign
  app.post(
    '/firmware-campaigns/:id/start',
    {
      onRequest: [authorize('settings.firmware:write')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Start a firmware campaign - dispatch UpdateFirmware to targets',
        description:
          'Resolves the stations matching the campaign target filter, transitions the campaign to active, and dispatches UpdateFirmware (with the campaign retries, retry interval and install time) to each online station. An offline station gets the update when it next connects. With serveFromLocalController, each controller of a member target gets PublishFirmware first, and its members get UpdateFirmware with the controller location once it reports Published (they fail with the controller status when it cannot publish); 400 LOCAL_CONTROLLER_DISABLED while the Local Controllers switch is off. Per-station progress is tracked in firmware_campaign_stations and firmware_updates and updated by the FirmwareStatusNotification projection. Returns 409 if the campaign is not in draft state or no stations match.',
        operationId: 'startFirmwareCampaign',
        security: [{ bearerAuth: [] }],
        params: zodSchema(campaignParams),
        response: {
          200: successResponse,
          400: errorWith('Local Controllers turned off', [ERROR_CODES.LOCAL_CONTROLLER_DISABLED]),
          404: errorWith('Campaign not found', [ERROR_CODES.CAMPAIGN_NOT_FOUND]),
          409: errorWith('No targets, or the campaign was started already', [
            ERROR_CODES.NO_TARGETS,
            ERROR_CODES.NOT_DRAFT,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof campaignParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const campaign = await findScopedFirmwareCampaign(id, accessibleSiteIds, userId);
      if (campaign == null) {
        await reply.status(404).send({ error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' });
        return;
      }
      if (campaign.status !== 'draft') {
        await reply
          .status(409)
          .send({ error: 'Only draft campaigns can be started', code: 'NOT_DRAFT' });
        return;
      }

      if (campaign.serveFromLocalController && !(await isLocalControllerEnabled())) {
        await reply.status(400).send(LOCAL_CONTROLLER_DISABLED);
        return;
      }

      // Resolve target stations from filter. Online stations get the update
      // now, offline ones when they connect (station.Ready projection).
      const conditions = targetFilterConditions(campaign.targetFilter as CampaignTargetFilter);

      if (accessibleSiteIds != null && accessibleSiteIds.length === 0) {
        await reply.status(409).send({ error: 'No matching stations found', code: 'NO_TARGETS' });
        return;
      }
      if (accessibleSiteIds != null)
        conditions.push(inArray(chargingStations.siteId, accessibleSiteIds));

      const targets = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          localControllerId: chargingStations.localControllerId,
        })
        .from(chargingStations)
        .where(conditions.length > 0 ? and(...conditions) : undefined);

      if (targets.length === 0) {
        await reply.status(409).send({ error: 'No matching stations found', code: 'NO_TARGETS' });
        return;
      }

      // Atomic transition draft -> active. Two operators clicking Start at
      // the same moment both pass the SELECT-then-check pre-guard; without
      // this CAS both would dispatch UpdateFirmware twice. CAS makes the
      // second caller's UPDATE return zero rows; we surface that as the same
      // 409 NOT_DRAFT the pre-check would have raised.
      //
      // The campaign station rows are inserted in the same transaction, after
      // the CAS, so only the winning operator's targets are recorded and a
      // failed insert leaves the campaign a draft instead of an active
      // campaign without stations, which would never complete.
      // dispatchedAt marks the stations sent now; an offline station's row
      // waits for its connect-time dispatch, which claims it once.
      //
      // A member of a Local Controller (when the campaign serves from
      // controllers) waits for its controller's publication: its row stays
      // undispatched with the publication id, and the publication rows are
      // stored before any PublishFirmware goes out (P4).
      const controllerOf = (t: (typeof targets)[number]): string | null =>
        campaign.serveFromLocalController ? t.localControllerId : null;
      const controllerIds = [
        ...new Set(targets.map(controllerOf).filter((c): c is string => c != null)),
      ];
      const now = new Date();
      // The updates sent now, recorded with their campaign before anything goes out (P4): the
      // station's firmware history, the completion check and a later cancel find them by it. The
      // command.UpdateFirmware projection writes the same row (unique on station_id and
      // request_id) and never overwrites campaign_id. Every station gets the same download time.
      const retrieveDateTime = now;
      const dispatches = targets
        .filter((t) => t.isOnline && controllerOf(t) == null)
        .map((target) => ({ target, requestId: newFirmwareRequestId() }));
      const claimed = await db.transaction(async (tx) => {
        const won = await tx
          .update(firmwareCampaigns)
          .set({ status: 'active', updatedAt: now })
          .where(and(eq(firmwareCampaigns.id, id), eq(firmwareCampaigns.status, 'draft')))
          .returning({ id: firmwareCampaigns.id });
        if (won.length === 0) return null;
        const publications = await createFirmwareCampaignPublications(tx, id, controllerIds);
        const publicationOf = new Map(publications.map((p) => [p.controllerStationId, p]));
        await tx.insert(firmwareCampaignStations).values(
          targets.map((t) => {
            const controller = controllerOf(t);
            const publication = controller == null ? undefined : publicationOf.get(controller);
            return {
              campaignId: id,
              stationId: t.id,
              publicationId: publication?.id ?? null,
              dispatchedAt: publication == null && t.isOnline ? now : null,
            };
          }),
        );
        if (dispatches.length > 0) {
          await tx.insert(firmwareUpdates).values(
            dispatches.map(({ target, requestId }) => ({
              stationId: target.id,
              requestId,
              // The update history shows the URL; the campaign row keeps the
              // real one for the stations still to be sent it.
              firmwareUrl: maskUrlPassword(campaign.firmwareUrl),
              retrieveDateTime,
              campaignId: id,
              initiatedAt: now,
            })),
          );
        }
        return publications;
      });
      if (claimed == null) {
        await reply
          .status(409)
          .send({ error: 'Only draft campaigns can be started', code: 'NOT_DRAFT' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: firmwareCampaignAuditLog, idColumn: 'campaign_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'started',
          ...actor,
          notes: `Started against ${String(targets.length)} station(s), ${String(dispatches.length)} online${claimed.length > 0 ? `, ${String(claimed.length)} local controller publication(s)` : ''}`,
        },
        db,
        request.log,
      );

      // A cancel since the commit above: nothing goes out, and the updates recorded there end.
      if (!(await isFirmwareCampaignActive(client, id))) {
        for (const { target, requestId } of dispatches) {
          await endUnsentCampaignUpdate(client, { stationUuid: target.id, requestId });
        }
        for (const publication of claimed)
          await failFirmwarePublication(client, publication, 'CampaignCanceled');
        return { success: true };
      }

      // The publishes run with Promise.allSettled so a 100-station campaign does not pay 100
      // sequential awaits in the request path.
      const pubsub = getPubSub();
      const publishResults = await Promise.allSettled(
        dispatches.map(({ target, requestId }) =>
          publishOcppCommand(pubsub, {
            stationId: target.stationId,
            action: 'UpdateFirmware',
            // The OCPP server sends a signed update to a 1.6 station as
            // SignedUpdateFirmware.
            payload: buildCampaignUpdateFirmware(campaign, requestId, retrieveDateTime),
          }),
        ),
      );
      // A command that was never published never reaches the station, so no
      // status report follows: fail its station now (P4), so the campaign still
      // completes when every other station finishes.
      for (const [idx, result] of publishResults.entries()) {
        if (result.status !== 'rejected') continue;
        const dispatch = dispatches[idx];
        if (dispatch == null) continue;
        request.log.warn(
          { err: result.reason, stationId: dispatch.target.id, campaignId: id },
          'firmware-campaign: failed to publish ocpp_commands',
        );
        try {
          const audit = { actor: 'system' as const, actorLabel: 'Firmware campaign dispatch' };
          const rejected = await rejectFirmwareUpdate(client, {
            stationUuid: dispatch.target.id,
            requestId: dispatch.requestId,
            reasonCode: 'CommandFailed',
            additionalInfo: 'The command could not be published',
            ...audit,
          });
          if (rejected == null) {
            await applyFirmwareCampaignStationStatus(client, {
              campaignId: id,
              stationUuid: dispatch.target.id,
              status: 'failed',
              errorInfo: 'CommandFailed',
              ...audit,
            });
          }
        } catch (err) {
          request.log.warn(
            { err, stationId: dispatch.target.id, campaignId: id },
            'firmware-campaign: failed to record the undelivered command',
          );
        }
      }

      await publishCampaignFirmware(request, campaign, claimed);

      return { success: true };
    },
  );

  // Cancel campaign
  app.post(
    '/firmware-campaigns/:id/cancel',
    {
      onRequest: [authorize('settings.firmware:write')],
      schema: {
        tags: ['Fleet Operations'],
        summary: 'Cancel an active firmware campaign',
        description:
          'Marks the campaign as cancelled. Stations with in-flight UpdateFirmware operations continue to completion; the cancellation prevents further dispatches. A station the update never reached (offline since the start, or the update still queued for it) becomes failed with errorInfo CampaignCanceled. Already-completed per-station rows remain unchanged.',
        operationId: 'cancelFirmwareCampaign',
        security: [{ bearerAuth: [] }],
        params: zodSchema(campaignParams),
        response: {
          200: successResponse,
          404: errorWith('Campaign not found', [ERROR_CODES.CAMPAIGN_NOT_FOUND]),
          409: errorWith('Campaign is not active', [ERROR_CODES.CAMPAIGN_NOT_ACTIVE]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof campaignParams>;

      const { userId } = request.user as { userId: string };
      const accessibleSiteIds = await getUserSiteIds(userId);
      const campaign = await findScopedFirmwareCampaign(id, accessibleSiteIds, userId);
      if (campaign == null) {
        await reply.status(404).send(CAMPAIGN_NOT_FOUND);
        return;
      }

      // Only an active campaign is cancelled: a completed or cancelled one is
      // terminal, and a draft is deleted instead. The status guard in the
      // UPDATE also loses cleanly to a concurrent completion.
      const cancelled = await db
        .update(firmwareCampaigns)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(firmwareCampaigns.id, id), eq(firmwareCampaigns.status, 'active')))
        .returning({ id: firmwareCampaigns.id });
      if (cancelled.length === 0) {
        await reply
          .status(409)
          .send({ error: 'Only active campaigns can be cancelled', code: 'CAMPAIGN_NOT_ACTIVE' });
        return;
      }

      const actor = getAuditActor(request);
      await writeAudit(
        { table: firmwareCampaignAuditLog, idColumn: 'campaign_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'cancelled',
          ...actor,
        },
        db,
        request.log,
      );

      // Updates still queued for offline stations never reached them: drop them
      // so a station does not install the firmware after the cancel. The
      // stations no update was sent to end too, so none stays pending.
      try {
        const ended = await dropQueuedCampaignFirmwareUpdates(client, id, request.log);
        if (ended.length > 0) {
          request.log.info({ campaignId: id, ended: ended.length }, 'Unsent updates dropped');
        }
        await publishFirmwareCampaignChanges(getPubSub(), ended, request.log);
      } catch (err) {
        // fail-open: the campaign is cancelled; the offline queue cleanup of
        // the worker ends its stations (endCancelledFirmwareCampaignStations).
        request.log.warn({ err, campaignId: id }, 'Dropping queued campaign updates failed');
      }

      return { success: true };
    },
  );
}

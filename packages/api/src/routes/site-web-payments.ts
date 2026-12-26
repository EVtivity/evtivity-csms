// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { QR_CODE_QUALITIES, SITE_WEB_PAYMENT_BATCH_MAX } from '@evtivity/lib/web-payment-settings';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import { siteWebPaymentListSort } from '../lib/sorts/site-web-payment-list-sort.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import {
  SITE_WEB_PAYMENT_STATUSES,
  getSiteWebPayments,
  startSiteBatch,
} from '../services/site-web-payment.service.js';
import { WEB_PAYMENT_CHANGE_REASONS } from '../services/web-payment-change.service.js';

const siteParams = z.object({ id: ID_PARAMS.siteId.describe('Site ID') });

const listQuery = paginationQuery.extend({
  search: z.string().optional().describe('Part of the station identity or ID'),
  status: z
    .enum(SITE_WEB_PAYMENT_STATUSES)
    .optional()
    .describe('Only stations with this dynamic QR code status'),
  isOnline: z.enum(['true', 'false']).optional().describe('Filter by online/offline state'),
  ...siteWebPaymentListSort.query,
});

const batchBody = z.object({
  action: z.enum(['enable', 'disable']).describe('What to do on every station'),
  stationIds: z
    .array(ID_PARAMS.stationId)
    .min(1)
    .max(SITE_WEB_PAYMENT_BATCH_MAX)
    .describe('Stations of this site. One id of another site refuses the whole request'),
});

const action = z.enum(['enable', 'disable']);
const reason = z.enum(WEB_PAYMENT_CHANGE_REASONS);

const stationItem = z
  .object({
    id: z.string().describe('Station ID'),
    stationId: z.string().describe('OCPP identity of the station'),
    isOnline: z.boolean(),
    status: z
      .enum(SITE_WEB_PAYMENT_STATUSES)
      .describe('unknown: the station has not reported whether it supports dynamic QR codes'),
    statusReason: z
      .enum(['ocpp_version', 'not_available', 'not_supported', 'not_checked'])
      .nullable()
      .describe(
        'Why the status is not_supported or unknown: ocpp_version (not OCPP 2.1), not_available (the station reports WebPaymentsCtrlr as not available), not_supported (the station answered that it has no WebPaymentsCtrlr), not_checked',
      ),
    enabledAt: z
      .string()
      .nullable()
      .describe('When dynamic QR codes were turned on, null when off'),
    warning: z
      .enum(['unconfirmed', 'reported_off'])
      .nullable()
      .describe(
        'Only while on. unconfirmed: the last Enable or Rotate ended without a clear answer, the station may show codes that are refused. reported_off: the station reported after it was enabled that dynamic QR codes are off',
      ),
    enableBlocker: z
      .enum(['already_on', 'busy', 'ocpp_version', 'not_supported', 'offline'])
      .nullable()
      .describe('Why the station cannot be enabled now, null when it can'),
    canDisable: z.boolean(),
    lastChange: z
      .object({
        action,
        status: z.enum(['queued', 'running', 'done', 'failed', 'skipped']),
        reason: reason.nullable().describe('Why the change failed or was skipped'),
        at: z.string().describe('When the change ended, else when it was requested'),
      })
      .nullable()
      .describe('The newest change of the station, from the station page or a batch'),
  })
  .loose();

const siteWebPayments = z
  .object({
    data: z.array(stationItem),
    total: z.number().describe('Stations that match the search and the filters'),
    enableStationIds: z
      .array(z.string())
      .describe('Every station of the site that can be enabled now, whatever the filters'),
    disableStationIds: z
      .array(z.string())
      .describe('Every station of the site that can be disabled now, whatever the filters'),
    latestBatch: z
      .object({
        id: z.string(),
        action,
        running: z.boolean(),
        total: z.number().int(),
        done: z.number().int(),
        failed: z.number().int(),
        skipped: z.number().int(),
        retryStationIds: z.array(z.string()).describe('Failed stations that can be tried again'),
      })
      .nullable()
      .describe('The newest batch, counted over the stations it changed last'),
    defaults: z
      .object({
        validitySeconds: z.number().int(),
        totpLength: z.number().int(),
        qrCodeQuality: z.enum(QR_CODE_QUALITIES).nullable(),
      })
      .describe('The company defaults a batch enable uses (Settings > Payment)'),
    portalUrlLoopback: z
      .boolean()
      .describe('Whether the portal URL is a local address phones cannot open'),
  })
  .loose();

const batchReply = z
  .object({
    batchId: z.string(),
    queued: z.number().int().describe('Stations the batch changes'),
    skipped: z
      .array(
        z.object({
          stationId: z.string(),
          reason: z.enum([...WEB_PAYMENT_CHANGE_REASONS, 'busy']),
        }),
      )
      .describe('Stations the batch leaves as they are. busy: another change of the station runs'),
  })
  .loose();

const SITE_NOT_FOUND = { error: 'Site not found', code: 'SITE_NOT_FOUND' } as const;

export function siteWebPaymentRoutes(app: FastifyInstance): void {
  app.get(
    '/sites/:id/web-payments',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Sites'],
        summary: 'List the dynamic QR code status of the stations of a site',
        description:
          'Answers from the database only and never contacts a station. lastChange carries the progress and the result of a running or finished change of each station.',
        operationId: 'listSiteWebPayments',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(listQuery),
        response: {
          200: itemResponse(siteWebPayments),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      if (!siteInScope(await getUserSiteIds(userId), id)) {
        await reply.status(404).send(SITE_NOT_FOUND);
        return;
      }
      return getSiteWebPayments(id, request.query as z.infer<typeof listQuery>);
    },
  );

  app.post(
    '/sites/:id/web-payments/batch',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Enable or disable dynamic QR codes on stations of a site',
        description:
          'Starts the change and answers at once. The stations are changed in the background, at most 10 at a time, each like PUT or DELETE /v1/stations/{id}/web-payments with the company defaults. Read the progress and the results with GET /v1/sites/{id}/web-payments. A station that is already on keeps its secret and is skipped. Offline stations and stations without OCPP 2.1 or dynamic QR code support are skipped by an enable. A change that a server restart stops shows as failed with the reason interrupted, at most 90 seconds later.',
        operationId: 'changeSiteWebPayments',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(batchBody),
        response: {
          202: itemResponse(batchReply),
          404: errorWith('Site not found, or a station is not of this site', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) => {
            const user = request.user as { userId?: string } | undefined;
            return user?.userId ?? request.ip;
          },
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as JwtPayload;
      if (!siteInScope(await getUserSiteIds(userId), id)) {
        await reply.status(404).send(SITE_NOT_FOUND);
        return;
      }
      const body = request.body as z.infer<typeof batchBody>;
      const started = await startSiteBatch(
        id,
        body.action,
        body.stationIds,
        getAuditActor(request),
      );
      return reply.status(202).send(started);
    },
  );
}

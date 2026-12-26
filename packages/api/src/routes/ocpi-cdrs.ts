// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, sql, and, isNotNull, isNull } from 'drizzle-orm';
import {
  db,
  chargingSessions,
  createCreditCdr,
  inOperatorStation,
  loadCdrChains,
  nextCdrStep,
  ocpiCdrs,
  ocpiPartners,
  ocpiRoamingSessions,
  sessionAuditLog,
  supersedeCreditedSessionCdrs,
  writeAudit,
  type ChainCdr,
} from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  arrayResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize } from '../middleware/rbac.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { readDriverCharges } from '../lib/ocpi-driver-charges.js';
import { sessionInSites } from '../lib/ocpi-site-scope.js';
import { ocpiCdrListSort } from '../lib/sorts/ocpi-cdr-list-sort.js';
import type { JwtPayload } from '../plugins/auth.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { publishOcpiCdrRequest } from '../lib/ocpi-cdr-request.js';
import { pushCdrAgain, settleCdrOutside } from '../services/ocpi-cdr-actions.service.js';

const CDR_PUSH_STATUSES = [
  'pending',
  'sent',
  'confirmed',
  'failed',
  'not_needed',
  'settled_outside',
] as const;

const cdrListItem = z
  .object({
    id: z.string().describe('Identifier'),
    partnerId: z.string().nullable().describe('OCPI partner ID, when known'),
    ocpiCdrId: z.string().max(36).describe('OCPI CDR identifier (UUID) used by partners'),
    chargingSessionId: z
      .string()
      .nullable()
      .describe('Linked CSMS charging session ID, when this CDR maps to a local session'),
    totalEnergy: z
      .string()
      .nullable()
      .describe('Total energy delivered in kWh, as a decimal string'),
    totalCost: z
      .string()
      .nullable()
      .describe(
        'Total cost excluding tax as a decimal string (OCPI excl_vat in 2.2.1, before_taxes in 2.3.0). Negative on a credit CDR',
      ),
    currency: z.string().length(3).nullable().describe('ISO 4217 currency code'),
    isCredit: z.boolean().describe('True when this CDR is a credit (refund) for an earlier CDR'),
    hasCredit: z
      .boolean()
      .describe('True when a credit CDR credits this CDR (always false on a credit CDR)'),
    supersededAt: z.coerce
      .date()
      .nullable()
      .describe(
        'When an operator reissued the session after crediting this CDR; null for the live CDR',
      ),
    pushStatus: z
      .enum(CDR_PUSH_STATUSES)
      .describe(
        'Outbound delivery status to the partner. not_needed: a charge the partner never got, and its credit; settled_outside: a credit settled with the partner outside OCPI',
      ),
    waitReason: z
      .enum(['waiting_for_credit', 'waiting_for_original', 'held'])
      .nullable()
      .describe(
        'Why a pending or failed CDR of ours is not sent now. waiting_for_credit: the credit of an earlier charge of the session is still open; waiting_for_original: the credited charge may or may not be at the partner; held: a credit from before v0.1.57 that needs a decision',
      ),
    pushError: z
      .string()
      .nullable()
      .describe(
        'Why the last push failed; CDR_DIFFERS_AT_PARTNER when the partner has other content',
      ),
    createdAt: z.coerce.date().describe('Timestamp when the CDR was created'),
    partnerName: z.string().max(255).nullable().describe('Display name of the OCPI partner'),
  })
  .loose();

const creditCdrResponse = z
  .object({
    cdrId: z
      .string()
      .describe(
        'OCPI id of the credit CDR. Crediting a CDR that already has a credit CDR returns that one',
      ),
  })
  .loose();

const cdrIdParams = z.object({
  id: z.string().min(1).max(36).describe('OCPI CDR identifier (ocpiCdrId)'),
});

const reissueCdrBody = z.object({
  reason: z.string().min(1).max(500).describe('Why the session is billed again'),
});

const reissueCdrResponse = z
  .object({
    chargingSessionId: z.string().describe('The charging session whose CDR is issued again'),
    status: z
      .enum(['reissued', 'pending'])
      .describe(
        'reissued: the credited CDRs were superseded and a new CDR is being issued; pending: a reissue was already asked for and its CDR is not issued yet',
      ),
  })
  .loose();

const retryCdrPushResponse = z
  .object({
    cdrId: z.string().describe('OCPI CDR identifier pushed again'),
    pushStatus: z.literal('pending').describe('The CDR waits for the OCPI server to push it'),
  })
  .loose();

const cdrQuery = paginationQuery.extend({
  partnerId: ID_PARAMS.ocpiPartnerId.optional().describe('Filter by OCPI partner ID'),
  pushStatus: z.enum(CDR_PUSH_STATUSES).optional().describe('Filter by CDR push status'),
  ...ocpiCdrListSort.query,
});

const creditCdrBody = z.object({
  originalCdrId: z.string().min(1).describe('OCPI CDR ID to credit'),
  reason: z.string().min(1).max(500).describe('Reason for the credit CDR'),
});

/** The step of a CDR that waits, null for one that is final or can go now. */
function waitReason(chain: readonly ChainCdr[], ocpiCdrId: string) {
  const step = nextCdrStep(chain, ocpiCdrId);
  return step === 'waiting_for_credit' || step === 'waiting_for_original' || step === 'held'
    ? step
    : null;
}

/** Something to read, not only spaces. */
const settleReason = z.string().max(500).regex(/\S/);

const settleCreditBody = z.object({
  reason: settleReason.describe('How the credit was settled'),
});

const settleCreditResponse = z
  .object({
    cdrId: z.string().describe('OCPI id of the credit CDR'),
    pushStatus: z.literal('settled_outside').describe('The credit is not sent any more'),
  })
  .loose();

const heldCreditsItem = z
  .object({
    partnerId: z.string().describe('OCPI partner ID'),
    partnerName: z.string().describe('Display name of the OCPI partner'),
    count: z.number().int().min(1).describe('Credits held for this partner'),
  })
  .loose();

const missingCostsResponse = z
  .object({
    sessions: z
      .array(
        z
          .object({
            chargingSessionId: z.string().describe('Charging session ID'),
            partnerName: z.string().describe('Display name of the OCPI partner'),
            endedAt: z.coerce.date().describe('When the session ended'),
          })
          .loose(),
      )
      .describe('The oldest of them, at most 20'),
    total: z.number().int().min(0).describe('How many sessions there are'),
  })
  .loose();

const driverChargesResponse = z
  .object({
    cardsPublished: z
      .boolean()
      .describe('A connected partner accepts RFID cards of our drivers at its stations'),
    chargesReceived: z.boolean().describe('A partner sent a charge (CDR) for a driver of ours'),
  })
  .loose();

const heldCreditsBody = z.object({
  partnerId: ID_PARAMS.ocpiPartnerId.describe('OCPI partner ID'),
  action: z
    .enum(['send', 'settled_outside'])
    .describe('Send every held credit to the partner, or end them without sending'),
  reason: settleReason.optional().describe('How the credits were settled; required to settle'),
});

const heldCreditsResponse = z
  .object({ count: z.number().int().min(0).describe('Credits the action changed') })
  .loose();

export function ocpiCdrRoutes(app: FastifyInstance): void {
  // GET /ocpi/cdrs - paginated CDRs
  app.get(
    '/ocpi/cdrs',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'List OCPI charge detail records',
        operationId: 'listOcpiCdrs',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(cdrQuery),
        response: { 200: paginatedResponse(cdrListItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof cdrQuery>;
      const { page, limit, partnerId, pushStatus } = query;
      const offset = (page - 1) * limit;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return { data: [], total: 0 };

      const conditions = [];
      if (siteIds != null) {
        conditions.push(sessionInSites(ocpiCdrs.chargingSessionId, siteIds));
      }
      if (partnerId != null) {
        conditions.push(eq(ocpiCdrs.partnerId, partnerId));
      }
      if (pushStatus != null) {
        conditions.push(eq(ocpiCdrs.pushStatus, pushStatus));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [rows, countRows] = await Promise.all([
        db
          .select({
            id: ocpiCdrs.id,
            partnerId: ocpiCdrs.partnerId,
            ocpiCdrId: ocpiCdrs.ocpiCdrId,
            chargingSessionId: ocpiCdrs.chargingSessionId,
            totalEnergy: ocpiCdrs.totalEnergy,
            totalCost: ocpiCdrs.totalCost,
            currency: ocpiCdrs.currency,
            isCredit: ocpiCdrs.isCredit,
            supersededAt: ocpiCdrs.supersededAt,
            hasCredit: sql<boolean>`(${ocpiCdrs.isCredit} = false AND EXISTS (
              SELECT 1 FROM ocpi_cdrs credit
              WHERE credit.partner_id = ${ocpiCdrs.partnerId}
                AND credit.is_credit = true
                AND credit.cdr_data->>'credit_reference_id' = ${ocpiCdrs.ocpiCdrId}
            ))`,
            pushStatus: ocpiCdrs.pushStatus,
            pushError: ocpiCdrs.pushError,
            createdAt: ocpiCdrs.createdAt,
            partnerName: ocpiPartners.name,
          })
          .from(ocpiCdrs)
          .leftJoin(ocpiPartners, eq(ocpiCdrs.partnerId, ocpiPartners.id))
          .where(where)
          .orderBy(...ocpiCdrListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(ocpiCdrs)
          .where(where),
      ]);

      const open = rows.filter((r) => r.pushStatus === 'pending' || r.pushStatus === 'failed');
      const chains = await loadCdrChains(open.flatMap((r) => r.chargingSessionId ?? []));
      const data = rows.map((row) => ({
        ...row,
        waitReason: waitReason(chains.get(row.chargingSessionId ?? '') ?? [], row.ocpiCdrId),
      }));
      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // POST /ocpi/cdrs/credit - create a credit CDR
  app.post(
    '/ocpi/cdrs/credit',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Create a credit CDR',
        operationId: 'createOcpiCreditCdr',
        security: [{ bearerAuth: [] }],
        body: zodSchema(creditCdrBody),
        response: {
          201: itemResponse(creditCdrResponse),
          400: errorWith('Credit CDR not possible', [
            ERROR_CODES.INVALID_OPERATION,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Cdr not found', [ERROR_CODES.CDR_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof creditCdrBody>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null) {
        // A site-restricted user credits only CDRs of sessions at its own
        // sites. Any other CDR answers like an unknown one.
        const [inScope] =
          siteIds.length === 0
            ? []
            : await db
                .select({ id: ocpiCdrs.id })
                .from(ocpiCdrs)
                .where(
                  and(
                    eq(ocpiCdrs.ocpiCdrId, body.originalCdrId),
                    sessionInSites(ocpiCdrs.chargingSessionId, siteIds),
                  ),
                )
                .limit(1);
        if (inScope == null) {
          await reply.status(404).send({ error: 'CDR not found', code: 'CDR_NOT_FOUND' });
          return;
        }
      }

      // One credit CDR builder for the API and the OCPI server (OCPI 10.1.1:
      // only total_cost is negated, in the Price shape of the CDR's version).
      const result = await createCreditCdr(body.originalCdrId, body.reason);
      switch (result.status) {
        case 'not_found':
          await reply.status(404).send({ error: 'CDR not found', code: 'CDR_NOT_FOUND' });
          return;
        case 'is_credit':
          await reply
            .status(400)
            .send({ error: 'Cannot credit a credit CDR', code: 'INVALID_OPERATION' });
          return;
        case 'invalid_cdr':
          await reply
            .status(400)
            .send({ error: 'The CDR has no total cost to credit', code: 'VALIDATION_ERROR' });
          return;
        case 'created':
          // Only a new credit CDR is audited: 'existing' is a retry of a
          // credit already recorded.
          await writeAudit(
            { table: sessionAuditLog, idColumn: 'session_id' },
            {
              entityId: result.chargingSessionId,
              entityIdSnapshot: result.chargingSessionId,
              action: 'cdr_credited',
              ...getAuditActor(request),
              before: null,
              after: {
                originalCdrId: body.originalCdrId,
                creditCdrId: result.cdrId,
                partnerId: result.partnerId,
                totalCost: result.cdrData['total_cost'] ?? null,
              },
              notes: body.reason,
            },
            db,
            request.log,
          );
          // Send it now: the CDR that replaces this one waits for it.
          await publishOcpiCdrRequest({ cdrId: result.cdrId });
          await reply.status(201).send({ cdrId: result.cdrId });
          return;
        case 'existing':
          await reply.status(201).send({ cdrId: result.cdrId });
          return;
      }
    },
  );

  /**
   * Whether a site-restricted user may act on the CDR: only CDRs of sessions
   * at its own sites. Any other CDR answers like an unknown one.
   */
  async function cdrInUserScope(userId: string, cdrId: string): Promise<boolean> {
    const siteIds = await getUserSiteIds(userId);
    if (siteIds == null) return true;
    if (siteIds.length === 0) return false;
    const [inScope] = await db
      .select({ id: ocpiCdrs.id })
      .from(ocpiCdrs)
      .where(
        and(eq(ocpiCdrs.ocpiCdrId, cdrId), sessionInSites(ocpiCdrs.chargingSessionId, siteIds)),
      )
      .limit(1);
    return inScope != null;
  }

  // POST /ocpi/cdrs/:id/reissue - bill a credited session again with a new CDR
  app.post(
    '/ocpi/cdrs/:id/reissue',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Reissue the CDR of a credited roaming session',
        description:
          'OCPI 10.1: a sent CDR is never changed. After every CDR of the session was credited, a new CDR with a new id is issued from the session and sent to the partner once it accepted the credit. Use it after correcting a session that was billed wrong.',
        operationId: 'reissueOcpiCdr',
        security: [{ bearerAuth: [] }],
        params: zodSchema(cdrIdParams),
        body: zodSchema(reissueCdrBody),
        response: {
          202: itemResponse(reissueCdrResponse),
          404: errorWith('Cdr not found', [ERROR_CODES.CDR_NOT_FOUND]),
          409: errorWith('A CDR of the session is not credited', [ERROR_CODES.CDR_NOT_CREDITED]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof cdrIdParams>;
      const body = request.body as z.infer<typeof reissueCdrBody>;
      const { userId } = request.user as JwtPayload;
      if (!(await cdrInUserScope(userId, id))) {
        await reply.status(404).send({ error: 'CDR not found', code: 'CDR_NOT_FOUND' });
        return;
      }

      const result = await supersedeCreditedSessionCdrs(id);
      switch (result.status) {
        case 'not_found':
          await reply.status(404).send({ error: 'CDR not found', code: 'CDR_NOT_FOUND' });
          return;
        case 'not_credited':
          await reply.status(409).send({
            error: 'Credit every CDR of the session before reissuing it',
            code: 'CDR_NOT_CREDITED',
            details: { cdrId: result.cdrId },
          });
          return;
        case 'pending':
          // A repeat before the new CDR exists: the job is asked for again
          // (deduplicated by its generation), nothing else changes.
          await publishOcpiCdrRequest({
            sessionId: result.chargingSessionId,
            generation: result.generation,
          });
          await reply
            .status(202)
            .send({ chargingSessionId: result.chargingSessionId, status: 'pending' });
          return;
        case 'reissued':
          await writeAudit(
            { table: sessionAuditLog, idColumn: 'session_id' },
            {
              entityId: result.chargingSessionId,
              entityIdSnapshot: result.chargingSessionId,
              action: 'cdr_reissued',
              ...getAuditActor(request),
              before: { liveCdrIds: result.supersededCdrIds },
              after: { liveCdrIds: [] },
              facts: { supersededCdrIds: result.supersededCdrIds, partnerId: result.partnerId },
              notes: body.reason,
            },
            db,
            request.log,
          );
          await publishOcpiCdrRequest({
            sessionId: result.chargingSessionId,
            generation: result.generation,
          });
          await reply
            .status(202)
            .send({ chargingSessionId: result.chargingSessionId, status: 'reissued' });
          return;
      }
    },
  );

  // POST /ocpi/cdrs/:id/push - push a CDR whose push failed again, or send a held credit
  app.post(
    '/ocpi/cdrs/:id/push',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Push a failed CDR to its partner again, or send a held credit',
        operationId: 'retryOcpiCdrPush',
        security: [{ bearerAuth: [] }],
        params: zodSchema(cdrIdParams),
        response: {
          202: itemResponse(retryCdrPushResponse),
          404: errorWith('Cdr not found', [ERROR_CODES.CDR_NOT_FOUND]),
          409: errorWith('The CDR push did not fail', [ERROR_CODES.CDR_PUSH_NOT_FAILED]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof cdrIdParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await cdrInUserScope(userId, id))) {
        await reply.status(404).send({ error: 'CDR not found', code: 'CDR_NOT_FOUND' });
        return;
      }

      const result = await pushCdrAgain(id, { actor: getAuditActor(request), log: request.log });
      switch (result.status) {
        case 'not_found':
          await reply.status(404).send({ error: 'CDR not found', code: 'CDR_NOT_FOUND' });
          return;
        case 'not_failed':
          await reply.status(409).send({
            error: 'Only a CDR whose push failed can be pushed again',
            code: 'CDR_PUSH_NOT_FAILED',
            details: { pushStatus: result.pushStatus },
          });
          return;
        case 'claimed':
          await reply.status(202).send({ cdrId: id, pushStatus: 'pending' });
          return;
      }
    },
  );

  // POST /ocpi/cdrs/:id/settle - a credit was settled with the partner outside OCPI
  app.post(
    '/ocpi/cdrs/:id/settle',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Mark a credit CDR as settled outside',
        description:
          'For a pending or failed credit the partner cannot take, or that was settled by hand: it is not sent any more, and the next CDR of the session goes out.',
        operationId: 'settleOcpiCreditCdr',
        security: [{ bearerAuth: [] }],
        params: zodSchema(cdrIdParams),
        body: zodSchema(settleCreditBody),
        response: {
          200: itemResponse(settleCreditResponse),
          404: errorWith('Cdr not found', [ERROR_CODES.CDR_NOT_FOUND]),
          409: errorWith('Not an open credit', [ERROR_CODES.CDR_CREDIT_NOT_OPEN]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof cdrIdParams>;
      const { reason } = request.body as z.infer<typeof settleCreditBody>;
      const { userId } = request.user as JwtPayload;
      const result = (await cdrInUserScope(userId, id))
        ? await settleCdrOutside(id, reason, { actor: getAuditActor(request), log: request.log })
        : ({ status: 'not_found' } as const);
      switch (result.status) {
        case 'not_found':
          await reply.status(404).send({ error: 'CDR not found', code: 'CDR_NOT_FOUND' });
          return;
        case 'not_open':
          await reply.status(409).send({
            error: 'Only a credit that was not sent yet can be settled outside',
            code: 'CDR_CREDIT_NOT_OPEN',
            details: { pushStatus: result.pushStatus },
          });
          return;
        case 'settled':
          return { cdrId: id, pushStatus: 'settled_outside' };
      }
    },
  );

  /** Held credits the user may see, optionally of one partner. */
  async function heldCredits(userId: string, partnerId?: string) {
    const siteIds = await getUserSiteIds(userId);
    if (siteIds != null && siteIds.length === 0) return [];
    return db
      .select({
        cdrId: ocpiCdrs.ocpiCdrId,
        partnerId: ocpiPartners.id,
        partnerName: ocpiPartners.name,
      })
      .from(ocpiCdrs)
      .innerJoin(ocpiPartners, eq(ocpiCdrs.partnerId, ocpiPartners.id))
      .where(
        and(
          isNotNull(ocpiCdrs.heldAt),
          partnerId != null ? eq(ocpiCdrs.partnerId, partnerId) : undefined,
          siteIds != null ? sessionInSites(ocpiCdrs.chargingSessionId, siteIds) : undefined,
        ),
      )
      .orderBy(ocpiPartners.name, ocpiCdrs.id);
  }

  // GET /ocpi/driver-charges - whether partners can send charges for our own drivers
  app.get(
    '/ocpi/driver-charges',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'Tell whether partners can send charges for own drivers',
        description:
          'A charge a partner sends for a driver of ours is stored and not billed to the driver. Both values are false for a user limited to some sites, who sees no such charge.',
        operationId: 'getOcpiDriverCharges',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(driverChargesResponse) },
      },
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;
      if ((await getUserSiteIds(userId)) != null) {
        return { cardsPublished: false, chargesReceived: false };
      }
      return readDriverCharges();
    },
  );

  // GET /ocpi/cdrs/missing-costs - ended sessions that get no CDR for want of a cost
  app.get(
    '/ocpi/cdrs/missing-costs',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'List roaming sessions without a final cost',
        description:
          'Roaming sessions that ended more than a day ago and still have no final cost. No CDR is issued for them, so the partner is not charged until an operator sets the cost.',
        operationId: 'listOcpiSessionsWithoutCost',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(missingCostsResponse) },
      },
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return { sessions: [], total: 0 };
      const rows = await db
        .select({
          chargingSessionId: chargingSessions.id,
          partnerName: ocpiPartners.name,
          endedAt: chargingSessions.endedAt,
          total: sql<number>`count(*) OVER ()::int`,
        })
        .from(ocpiRoamingSessions)
        .innerJoin(chargingSessions, eq(chargingSessions.id, ocpiRoamingSessions.chargingSessionId))
        .innerJoin(ocpiPartners, eq(ocpiPartners.id, ocpiRoamingSessions.partnerId))
        .where(
          and(
            eq(chargingSessions.status, 'completed'),
            isNull(chargingSessions.finalCostCents),
            // Without a tariff the session is free and gets its CDR.
            isNotNull(chargingSessions.tariffId),
            sql`${chargingSessions.endedAt} < now() - interval '1 day'`,
            inOperatorStation(chargingSessions.stationId),
            siteIds != null ? sessionInSites(chargingSessions.id, siteIds) : undefined,
          ),
        )
        .orderBy(chargingSessions.endedAt, chargingSessions.id)
        .limit(20);
      return { sessions: rows, total: rows[0]?.total ?? 0 };
    },
  );

  // GET /ocpi/cdrs/held-credits - credits from before v0.1.57 that were never sent
  app.get(
    '/ocpi/cdrs/held-credits',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'Count held credit CDRs per partner',
        description:
          'Credits from before v0.1.57 that were never sent. An operator decides about them: send, or settled outside.',
        operationId: 'listHeldOcpiCredits',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(heldCreditsItem) },
      },
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;
      const partners = new Map<string, { partnerId: string; partnerName: string; count: number }>();
      for (const { partnerId, partnerName } of await heldCredits(userId)) {
        const entry = partners.get(partnerId) ?? { partnerId, partnerName, count: 0 };
        entry.count += 1;
        partners.set(partnerId, entry);
      }
      return [...partners.values()];
    },
  );

  // POST /ocpi/cdrs/held-credits - decide about every held credit of a partner
  app.post(
    '/ocpi/cdrs/held-credits',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Send or settle every held credit CDR of a partner',
        operationId: 'resolveHeldOcpiCredits',
        security: [{ bearerAuth: [] }],
        body: zodSchema(heldCreditsBody),
        response: {
          200: itemResponse(heldCreditsResponse),
          400: errorWith('No reason given', [ERROR_CODES.VALIDATION_ERROR]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof heldCreditsBody>;
      const { userId } = request.user as JwtPayload;
      const { reason } = body;
      if (body.action === 'settled_outside' && reason == null) {
        await reply.status(400).send({
          error: 'Say how the credits were settled',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      const auditor = { actor: getAuditActor(request), log: request.log };
      let count = 0;
      for (const { cdrId } of await heldCredits(userId, body.partnerId)) {
        const result =
          reason == null || body.action === 'send'
            ? await pushCdrAgain(cdrId, auditor)
            : await settleCdrOutside(cdrId, reason, auditor);
        if (result.status === 'claimed' || result.status === 'settled') count += 1;
      }
      return { count };
    },
  );
}

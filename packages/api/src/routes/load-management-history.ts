// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, and, desc, inArray, count } from 'drizzle-orm';
import { db, loadAllocationLog, loadAllocationEntries } from '@evtivity/database';
import { LOAD_ALLOCATION_STRATEGIES } from '@evtivity/lib';
import {
  LOAD_ALLOCATION_NOT_SENT_CAUSES,
  notSentCauseOf,
  type LoadAllocationNotSentCause,
} from '@evtivity/load-rules/load-allocation-reasons';
import { zodSchema } from '../lib/zod-schema.js';
import { paginationQuery } from '../lib/pagination.js';
import { paginatedResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { authorize } from '../middleware/rbac.js';
import { siteInScope } from '../lib/site-scope.js';

const historyItem = z
  .object({
    id: z.string().describe('Allocation log entry identifier'),
    siteLimitKw: z.number().describe('Site power limit at the time of allocation, in kW'),
    totalDrawKw: z.number().describe('Total measured power draw in kW'),
    availableKw: z.number().describe('Power capacity available for distribution in kW'),
    strategy: z
      .enum(LOAD_ALLOCATION_STRATEGIES)
      .describe('Strategy used for this allocation cycle'),
    allocations: z
      .array(
        z
          .object({
            stationId: z.string().describe('OCPP station identifier'),
            stationDbId: z.string().nullable().describe('Station database ID'),
            allocatedKw: z.number().describe('Station limit sent, in kW'),
          })
          .loose(),
      )
      .describe('The station limits of this allocation, from the allocation log entries'),
    rows: z
      .array(
        z
          .object({
            stationId: z.string().describe('OCPP station identifier'),
            stationDbId: z.string().nullable().describe('Station database ID'),
            unitName: z
              .string()
              .nullable()
              .describe('The unit box the EVSE belongs to at send time; null for a station row'),
            evseNumber: z
              .number()
              .int()
              .nullable()
              .describe('OCPP EVSE number; null for a station row'),
            scope: z
              .enum(['station', 'evse'])
              .describe('Whether the row is a station or an EVSE limit'),
            allocatedKw: z.number().describe('Limit sent, in kW'),
            limitA: z
              .number()
              .nullable()
              .describe('Limit sent in A for an AC limit; null otherwise'),
            rateUnit: z
              .enum(['A', 'W'])
              .nullable()
              .describe('Rate unit the limit went out in; null when unknown'),
            profileId: z.number().int().nullable().describe('Charging profile id of the limit'),
            stackLevel: z.number().int().nullable().describe('Charging profile stack level'),
            purpose: z.string().nullable().describe('Charging profile purpose'),
            reason: z.string().nullable().describe('What set the limit'),
            reply: z
              .enum(['accepted', 'rejected', 'not_sent'])
              .nullable()
              .describe('The station reply, or not_sent; null while none is stored'),
            notSentCause: z
              .enum(LOAD_ALLOCATION_NOT_SENT_CAUSES)
              .nullable()
              .describe(
                'Why the limit was not sent: awaiting_reading, a raise held until a meter reading shows the car of another station follows its lowered limit; null otherwise',
              ),
            awaitingReadingFrom: z
              .array(z.string())
              .nullable()
              .describe(
                'With awaiting_reading: the OCPP ids of the stations whose reading it waits for',
              ),
          })
          .loose(),
      )
      .describe(
        'One row per station limit and per EVSE limit of this allocation, stations first, then their units and EVSEs',
      ),
    createdAt: z.string().describe('Timestamp of the allocation cycle'),
  })
  .loose();

/** The load management history route of a site. */
export function loadManagementHistoryRoutes(app: FastifyInstance): void {
  // GET /sites/:id/load-management/history
  app.get(
    '/sites/:id/load-management/history',
    {
      onRequest: [authorize('loadManagement:read')],
      schema: {
        tags: ['Load Management'],
        summary: 'Get load allocation history for a site',
        description:
          'The allocation changes of the site, newest first (the periodic resends and credit profile resends are left out), each with its station limits read from the allocation log entries.',
        operationId: 'getSiteLoadManagementHistory',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paginationQuery),
        response: {
          200: paginatedResponse(historyItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { page, limit } = request.query as z.infer<typeof paginationQuery>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const conditions = and(
        eq(loadAllocationLog.siteId, id),
        eq(loadAllocationLog.kind, 'change'),
      );
      const [rows, totalRows] = await Promise.all([
        db
          .select()
          .from(loadAllocationLog)
          .where(conditions)
          .orderBy(desc(loadAllocationLog.createdAt), desc(loadAllocationLog.id))
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ count: count() }).from(loadAllocationLog).where(conditions),
      ]);
      // A header without entries (written by an earlier release's worker) has no per-station detail.
      const entryRows =
        rows.length === 0
          ? []
          : await db
              .select({
                logId: loadAllocationEntries.logId,
                stationOcppId: loadAllocationEntries.stationOcppId,
                stationDbId: loadAllocationEntries.stationId,
                unitName: loadAllocationEntries.unitName,
                evseNumber: loadAllocationEntries.evseNumber,
                scope: loadAllocationEntries.scope,
                limitKw: loadAllocationEntries.limitKw,
                limitA: loadAllocationEntries.limitA,
                rateUnit: loadAllocationEntries.rateUnit,
                profileId: loadAllocationEntries.profileId,
                stackLevel: loadAllocationEntries.stackLevel,
                purpose: loadAllocationEntries.purpose,
                reason: loadAllocationEntries.reason,
                reply: loadAllocationEntries.reply,
                notSentCause: loadAllocationEntries.notSentCause,
                awaitingReadingFrom: loadAllocationEntries.awaitingReadingFrom,
              })
              .from(loadAllocationEntries)
              .where(
                inArray(
                  loadAllocationEntries.logId,
                  rows.map((row) => row.id),
                ),
              )
              .orderBy(loadAllocationEntries.id);
      const byLog = new Map<
        number,
        Array<{
          stationId: string;
          stationDbId: string | null;
          unitName: string | null;
          evseNumber: number | null;
          scope: 'station' | 'evse';
          allocatedKw: number;
          limitA: number | null;
          rateUnit: 'A' | 'W' | null;
          profileId: number | null;
          stackLevel: number | null;
          purpose: string | null;
          reason: string | null;
          reply: 'accepted' | 'rejected' | 'not_sent' | null;
          notSentCause: LoadAllocationNotSentCause | null;
          awaitingReadingFrom: string[] | null;
        }>
      >();
      for (const entry of entryRows) {
        const raw = entry as unknown as Record<string, unknown>;
        byLog.set(entry.logId, [
          ...(byLog.get(entry.logId) ?? []),
          {
            stationId: entry.stationOcppId,
            stationDbId: entry.stationDbId,
            unitName: entry.unitName ?? null,
            evseNumber: entry.evseNumber ?? null,
            scope: entry.scope === 'evse' ? 'evse' : 'station',
            allocatedKw: Number(entry.limitKw),
            limitA: entry.limitA == null ? null : Number(entry.limitA),
            rateUnit: entry.rateUnit === 'A' || entry.rateUnit === 'W' ? entry.rateUnit : null,
            profileId: typeof raw['profileId'] === 'number' ? raw['profileId'] : null,
            stackLevel: typeof raw['stackLevel'] === 'number' ? raw['stackLevel'] : null,
            purpose: typeof raw['purpose'] === 'string' ? raw['purpose'] : null,
            reason: typeof raw['reason'] === 'string' ? raw['reason'] : null,
            reply:
              entry.reply === 'accepted' || entry.reply === 'rejected' || entry.reply === 'not_sent'
                ? entry.reply
                : null,
            notSentCause: notSentCauseOf(entry.notSentCause),
            awaitingReadingFrom:
              entry.notSentCause == null ? null : (entry.awaitingReadingFrom ?? []),
          },
        ]);
      }
      for (const list of byLog.values()) {
        list.sort(
          (a, b) =>
            a.stationId.localeCompare(b.stationId) ||
            Number(b.scope === 'station') - Number(a.scope === 'station') ||
            (a.unitName ?? '').localeCompare(b.unitName ?? '') ||
            (a.evseNumber ?? 0) - (b.evseNumber ?? 0),
        );
      }

      return {
        data: rows.map((row) => {
          const list = byLog.get(row.id) ?? [];
          return {
            id: row.id,
            siteLimitKw: Number(row.siteLimitKw),
            totalDrawKw: Number(row.totalDrawKw),
            availableKw: Number(row.availableKw),
            strategy: row.strategy,
            allocations: list
              .filter((r) => r.scope === 'station')
              .map((r) => ({
                stationId: r.stationId,
                stationDbId: r.stationDbId,
                allocatedKw: r.allocatedKw,
              })),
            rows: list.map((r) => ({
              stationId: r.stationId,
              stationDbId: r.stationDbId,
              unitName: r.unitName,
              evseNumber: r.evseNumber,
              scope: r.scope,
              allocatedKw: r.allocatedKw,
              limitA: r.limitA,
              rateUnit: r.rateUnit,
              profileId: r.profileId,
              stackLevel: r.stackLevel,
              purpose: r.purpose,
              reason: r.reason,
              reply: r.reply,
              notSentCause: r.notSentCause,
              awaitingReadingFrom: r.awaitingReadingFrom,
            })),
            createdAt: row.createdAt.toISOString(),
          };
        }),
        total: totalRows[0]?.count ?? 0,
      };
    },
  );
}

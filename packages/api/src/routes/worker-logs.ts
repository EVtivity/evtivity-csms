// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, and, ilike, sql, gte, lte } from 'drizzle-orm';
import { db } from '@evtivity/database';
import { workerJobLogs, workerJobStatusEnum } from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import { paginatedResponse } from '../lib/response-schemas.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { authorize } from '../middleware/rbac.js';
import { isAllSiteUser } from '../lib/site-access.js';
import { logTimeRangeQuery, parseLogTimeRange } from '../lib/date-range.js';
import { workerLogListSort } from '../lib/sorts/worker-log-list-sort.js';
import { containsPattern } from '../lib/like-pattern.js';

// The route stays hidden from site-restricted users: operator-wide logs need
// access to every site, so they get the same 404 as a route that does not
// exist. Returns false after the reply was sent.
async function allowAllSiteUsersOnly(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  const { userId } = request.user as { userId: string };
  if (await isAllSiteUser(userId)) return true;
  reply.callNotFound();
  return false;
}

const workerJobLogItem = z
  .object({
    id: z.number().describe('Identifier'),
    jobName: z.string().describe('Worker job name'),
    queue: z.string().describe('BullMQ queue the job ran in'),
    status: z.enum(workerJobStatusEnum.enumValues).describe('Final job status'),
    durationMs: z.number().nullable().describe('Job duration in milliseconds'),
    error: z.string().nullable().describe('Error message when the job failed'),
    startedAt: z.coerce.date().describe('Timestamp when the job started'),
    completedAt: z.coerce
      .date()
      .nullable()
      .describe('Timestamp when the job finished, or null if still running'),
  })
  .loose();

const listWorkerLogsQuery = paginationQuery.extend({
  status: z.enum(workerJobStatusEnum.enumValues).optional().describe('Filter by job status'),
  queue: z.string().optional().describe('Filter by queue name'),
  ...logTimeRangeQuery,
  ...workerLogListSort.query,
});

export function workerLogRoutes(app: FastifyInstance): void {
  app.get(
    '/worker-logs',
    {
      onRequest: [authorize('logs:read')],
      schema: {
        tags: ['Access Logs'],
        summary: 'List worker job logs',
        operationId: 'listWorkerLogs',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(listWorkerLogsQuery),
        response: { 200: paginatedResponse(workerJobLogItem) },
      },
    },
    async (request, reply) => {
      const query = request.query as z.infer<typeof listWorkerLogsQuery>;
      const { page, limit, search, status, queue, from, to } = query;
      const offset = (page - 1) * limit;
      if (!(await allowAllSiteUsersOnly(request, reply))) return;
      const range = parseLogTimeRange({ from, to });

      const conditions = [];

      if (range.from != null) conditions.push(gte(workerJobLogs.startedAt, range.from));
      if (range.to != null) conditions.push(lte(workerJobLogs.startedAt, range.to));

      if (status) {
        conditions.push(eq(workerJobLogs.status, status));
      }

      if (queue) {
        conditions.push(eq(workerJobLogs.queue, queue));
      }

      if (search) {
        const pattern = containsPattern(search);
        conditions.push(ilike(workerJobLogs.jobName, pattern));
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, countRows] = await Promise.all([
        db
          .select({
            id: workerJobLogs.id,
            jobName: workerJobLogs.jobName,
            queue: workerJobLogs.queue,
            status: workerJobLogs.status,
            durationMs: workerJobLogs.durationMs,
            error: workerJobLogs.error,
            startedAt: workerJobLogs.startedAt,
            completedAt: workerJobLogs.completedAt,
          })
          .from(workerJobLogs)
          .where(where)
          .orderBy(...workerLogListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(workerJobLogs)
          .where(where),
      ]);

      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );
}

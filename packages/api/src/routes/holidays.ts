// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { asc, count, eq } from 'drizzle-orm';
import {
  db,
  clearTariffResolutionCache,
  pgErrorCode,
  PG_UNIQUE_VIOLATION,
} from '@evtivity/database';
import { pricingHolidays, holidayAuditLog, writeAudit } from '@evtivity/database';
import { isIsoDay } from '@evtivity/lib/calendar-date';
import { zodSchema } from '../lib/zod-schema.js';
import { itemResponse, errorWith, paginatedResponse } from '../lib/response-schemas.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { authorize } from '../middleware/rbac.js';
import { publishPricingChanged } from '../lib/pricing-events.js';
import { getAuditActor } from '../lib/audit-actor.js';

// Company-wide configuration: a site-restricted user gets this 404 before any
// read or write (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_HOLIDAY_NOT_FOUND = {
  error: 'Holiday not found',
  code: 'HOLIDAY_NOT_FOUND',
} as const;

async function publishHolidayChanged(): Promise<void> {
  // Clear the in-process holiday cache so the next tariff resolution on this
  // pod reads fresh holiday data. Without this the 60s TTL would defer every
  // operator-added or operator-deleted holiday for up to a minute before it
  // takes effect. Other processes pick it up within the TTL.
  clearTariffResolutionCache();
  await publishPricingChanged({ pricingGroupId: null, action: 'holiday.changed' });
}

const holidayItem = z
  .object({
    id: z.number().describe('Identifier'),
    name: z.string().describe('Holiday name'),
    date: z.string().describe('Holiday date in YYYY-MM-DD format'),
    createdAt: z.coerce.date().describe('Timestamp when created'),
  })
  .loose();

const createHolidayBody = z.object({
  name: z.string().max(255).describe('Holiday name'),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD format')
    .describe('Holiday date, a day of the calendar'),
});

// Checked in the handler: a refine is lost in the JSON Schema of the route.
function wrongDateReply(date: string): { error: string; code: 'VALIDATION_ERROR' } {
  return { error: `${date} is not a day of the calendar`, code: 'VALIDATION_ERROR' };
}

const bulkCreateBody = z.object({
  holidays: z
    .array(
      z.object({
        name: z.string().max(255),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD format'),
      }),
    )
    .min(1)
    .max(100),
});

const bulkCreateResponse = z
  .object({
    created: z
      .array(holidayItem)
      .describe('Holidays inserted in this request, with their assigned IDs'),
    skipped: z
      .array(
        z
          .object({
            date: z.string().describe('Holiday date that was not inserted'),
            reason: z
              .enum(['duplicate'])
              .describe('Why the row was skipped (currently always duplicate)'),
          })
          .loose(),
      )
      .describe(
        'Holidays that collided with an existing date. Operators can use this to verify import coverage instead of refetching the full list.',
      ),
  })
  .loose();

const holidayListQuery = paginationQuery.pick({ page: true, limit: true });

const idParams = z.object({
  id: z.coerce.number().int().min(1).describe('Holiday ID'),
});

export function holidayRoutes(app: FastifyInstance): void {
  app.get(
    '/pricing-holidays',
    {
      onRequest: [authorize('pricing:read')],
      schema: {
        tags: ['Pricing'],
        summary: 'List pricing holidays',
        description: 'Holidays by date, earliest first, a page at a time.',
        operationId: 'listPricingHolidays',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(holidayListQuery),
        response: { 200: paginatedResponse(holidayItem) },
      },
    },
    async (request) => {
      const { page, limit } = request.query as z.infer<typeof holidayListQuery>;
      // A date-driven list: by date, then id for a stable order between pages.
      const [data, totalRows] = await Promise.all([
        db
          .select()
          .from(pricingHolidays)
          .orderBy(asc(pricingHolidays.date), asc(pricingHolidays.id))
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ count: count() }).from(pricingHolidays),
      ]);
      return { data, total: totalRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  app.post(
    '/pricing-holidays',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Create a pricing holiday',
        operationId: 'createPricingHoliday',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createHolidayBody),
        response: {
          201: itemResponse(holidayItem),
          400: errorWith('Not a day of the calendar', [ERROR_CODES.VALIDATION_ERROR]),
          409: errorWith('Duplicate holiday', [ERROR_CODES.DUPLICATE_HOLIDAY]),
          404: errorWith('Holiday not found, or the user is restricted to some sites', [
            ERROR_CODES.HOLIDAY_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_HOLIDAY_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof createHolidayBody>;
      if (!isIsoDay(body.date)) {
        await reply.status(400).send(wrongDateReply(body.date));
        return;
      }
      try {
        const [holiday] = await db.insert(pricingHolidays).values(body).returning();
        if (holiday != null) {
          await writeAudit(
            { table: holidayAuditLog, idColumn: 'holiday_id' },
            {
              entityId: String(holiday.id),
              entityIdSnapshot: String(holiday.id),
              action: 'created',
              ...getAuditActor(request),
              after: holiday,
            },
            db,
            request.log,
          );
        }
        await publishHolidayChanged();
        await reply.status(201).send(holiday);
      } catch (err: unknown) {
        if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) {
          await reply.status(409).send({
            error: 'A holiday already exists for this date',
            code: 'DUPLICATE_HOLIDAY',
          });
          return;
        }
        throw err;
      }
    },
  );

  app.delete(
    '/pricing-holidays/:id',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Delete a pricing holiday',
        operationId: 'deletePricingHoliday',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          204: { type: 'null' as const },
          404: errorWith('Holiday not found', [ERROR_CODES.HOLIDAY_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_HOLIDAY_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof idParams>;
      const [existing] = await db.select().from(pricingHolidays).where(eq(pricingHolidays.id, id));
      if (existing == null) {
        await reply.status(404).send({ error: 'Holiday not found', code: 'HOLIDAY_NOT_FOUND' });
        return;
      }
      await db.delete(pricingHolidays).where(eq(pricingHolidays.id, id));
      await writeAudit(
        { table: holidayAuditLog, idColumn: 'holiday_id' },
        {
          entityId: String(id),
          entityIdSnapshot: String(id),
          action: 'deleted',
          ...getAuditActor(request),
          before: existing,
        },
        db,
        request.log,
      );
      await publishHolidayChanged();
      await reply.status(204).send();
    },
  );

  app.post(
    '/pricing-holidays/bulk',
    {
      onRequest: [authorize('pricing:write')],
      schema: {
        tags: ['Pricing'],
        summary: 'Bulk create pricing holidays',
        operationId: 'bulkCreatePricingHolidays',
        security: [{ bearerAuth: [] }],
        body: zodSchema(bulkCreateBody),
        response: {
          201: itemResponse(bulkCreateResponse),
          400: errorWith('A date is not a day of the calendar', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Holiday not found, or the user is restricted to some sites', [
            ERROR_CODES.HOLIDAY_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_HOLIDAY_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof bulkCreateBody>;
      const wrongDate = body.holidays.find((h) => !isIsoDay(h.date));
      if (wrongDate != null) {
        await reply.status(400).send(wrongDateReply(wrongDate.date));
        return;
      }
      const result = await db
        .insert(pricingHolidays)
        .values(body.holidays)
        .onConflictDoNothing()
        .returning();
      // Diff the request against the returned rows so the response surfaces
      // which dates were skipped due to existing duplicates. Without this an
      // operator who re-runs an import has no way to tell whether the missing
      // rows are intentional gaps or unnoticed collisions.
      // Each inserted row answers for one line: a date named twice is skipped once.
      const inserted = new Set(result.map((r) => r.date));
      const skipped = body.holidays
        .filter((h) => !inserted.delete(h.date))
        .map((h) => ({ date: h.date, reason: 'duplicate' as const }));

      if (result.length > 0) {
        // Fire the per-row audit writes in parallel. writeAudit is fail-open
        // (catches and warn-logs internally, never throws), so a slower row
        // can't block the rest, and the bulk endpoint's worst-case latency
        // drops from N x audit_write_ms to roughly one audit_write_ms.
        await Promise.all(
          result.map((h) =>
            writeAudit(
              { table: holidayAuditLog, idColumn: 'holiday_id' },
              {
                entityId: String(h.id),
                entityIdSnapshot: String(h.id),
                action: 'created',
                ...getAuditActor(request),
                after: h,
                notes: 'bulk import',
              },
              db,
              request.log,
            ),
          ),
        );
        await publishHolidayChanged();
      }
      await reply.status(201).send({ created: result, skipped });
    },
  );
}

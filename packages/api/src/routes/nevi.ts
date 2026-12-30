// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { eq, and, gte, lte, count, sql, inArray } from 'drizzle-orm';
import {
  db,
  neviStationData,
  neviExcludedDowntime,
  chargingStations,
  evses,
  isOperatorStation,
} from '@evtivity/database';
import { outagesRecordedFrom } from '@evtivity/services/port-outages';
import { ValidationError } from '@evtivity/lib';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import { refuseUnmeantFields, zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import { neviDowntimeListSort } from '../lib/sorts/nevi-downtime-list-sort.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorizeStationData, authorizeStationWrite } from '../middleware/rbac.js';
import { auditStationChange } from '../lib/station-audit.js';
import { getUserSiteIds, userCanAccessSite } from '../lib/site-access.js';

const neviStationDataItem = z
  .object({
    id: z.number().describe('NEVI station data row ID'),
    stationId: z.string().describe('Charging station ID'),
    stationName: z.string().optional().describe('Human-readable station ID (joined from station)'),
    operatorName: z.string().nullable().describe('Operator name'),
    operatorAddress: z.string().nullable().describe('Operator address'),
    operatorPhone: z.string().nullable().describe('Operator phone number'),
    operatorEmail: z.string().nullable().describe('Operator email address'),
    installationCost: z.string().nullable().describe('Installation cost as a decimal string'),
    gridConnectionCost: z.string().nullable().describe('Grid connection cost as a decimal string'),
    maintenanceCostAnnual: z
      .string()
      .nullable()
      .describe('Annual maintenance cost as a decimal string'),
    maintenanceCostYear: z.number().nullable().describe('Year the maintenance cost applies to'),
    derCapacityKw: z
      .string()
      .nullable()
      .describe('Distributed energy resource capacity in kW (decimal string)'),
    derCapacityKwh: z
      .string()
      .nullable()
      .describe('Distributed energy resource capacity in kWh (decimal string)'),
    derType: z.string().max(100).nullable().describe('Type of distributed energy resource'),
    programParticipation: z
      .unknown()
      .describe('JSON array of NEVI program names the station participates in')
      .optional(),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
  })
  .loose();

const neviStationDataList = z
  .object({
    data: z.array(neviStationDataItem).describe('NEVI station data rows for accessible stations'),
    outagesRecordedFrom: z
      .string()
      .nullable()
      .describe(
        'From when the outages of the ports are known (ISO 8601): the uptime of a month that began before says Not Recorded. Null while no status is stored.',
      ),
  })
  .loose();

const neviExcludedDowntimeItem = z
  .object({
    id: z.number().int().min(1).describe('Excluded downtime row ID'),
    stationId: z.string().describe('Charging station ID'),
    stationName: z
      .string()
      .max(255)
      .optional()
      .describe('Human-readable station ID (joined from station)'),
    evseId: z.number().int().min(1).describe('EVSE ID on the station'),
    reason: z
      .enum([
        'utility_outage',
        'vandalism',
        'natural_disaster',
        'scheduled_maintenance',
        'vehicle_caused',
      ])
      .describe('Reason for the excluded downtime'),
    startedAt: z.string().describe('Downtime start timestamp (ISO 8601)'),
    endedAt: z.string().nullable().describe('Downtime end timestamp (ISO 8601), null if ongoing'),
    notes: z.string().max(1000).nullable().describe('Operator notes'),
    createdById: z.string().nullable().optional().describe('User who created the record'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().optional().describe('Updated timestamp (ISO 8601)'),
  })
  .loose();

// A field left out keeps its stored value, null clears it.
const upsertStationDataBody = z.object({
  operatorName: z.string().max(255).nullable().optional(),
  operatorAddress: z.string().max(500).nullable().optional(),
  operatorPhone: z.string().max(50).nullable().optional(),
  operatorEmail: z.string().max(255).nullable().optional(),
  installationCost: z
    .string()
    .nullable()
    .optional()
    .describe('Installation cost as a decimal string'),
  gridConnectionCost: z
    .string()
    .nullable()
    .optional()
    .describe('Grid connection cost as a decimal string'),
  maintenanceCostAnnual: z
    .string()
    .nullable()
    .optional()
    .describe('Annual maintenance cost as a decimal string'),
  maintenanceCostYear: z
    .number()
    .int()
    .nullable()
    .optional()
    .describe('Year the maintenance cost applies to'),
  derCapacityKw: z
    .string()
    .nullable()
    .optional()
    .describe('Distributed energy resource capacity in kW'),
  derCapacityKwh: z
    .string()
    .nullable()
    .optional()
    .describe('Distributed energy resource capacity in kWh'),
  derType: z
    .string()
    .max(100)
    .nullable()
    .optional()
    .describe('Type of distributed energy resource (e.g. solar, battery)'),
  programParticipation: z
    .array(z.string().max(100))
    .max(50)
    .nullable()
    .optional()
    .describe('List of NEVI program names the station participates in'),
});
const STATION_DATA_FIELDS = Object.keys(upsertStationDataBody.shape) as Array<
  keyof z.infer<typeof upsertStationDataBody>
>;

const downtimeTime = z.iso.datetime({ offset: true });

const createExcludedDowntimeBody = z.object({
  stationId: ID_PARAMS.stationId.describe('Station ID'),
  // An OCPP EVSE number, stored as a 32-bit integer.
  evseId: z.number().int().min(1).max(2_147_483_647).describe('EVSE ID on the station'),
  reason: z
    .enum([
      'utility_outage',
      'vandalism',
      'natural_disaster',
      'scheduled_maintenance',
      'vehicle_caused',
    ])
    .describe('Reason for the excluded downtime'),
  startedAt: downtimeTime.describe('ISO 8601 date-time when downtime started'),
  endedAt: downtimeTime
    .nullable()
    .optional()
    .describe('ISO 8601 date-time when downtime ended, after its start; null while it goes on'),
  notes: z.string().max(1000).nullable().optional(),
});

const updateExcludedDowntimeBody = createExcludedDowntimeBody.partial();

const downtimeBound = z.union([z.iso.date(), downtimeTime]);

const excludedDowntimeQuery = paginationQuery.extend({
  stationId: ID_PARAMS.stationId.optional().describe('Filter by station ID'),
  from: downtimeBound.optional().describe('ISO 8601 date-time lower bound for startedAt'),
  to: downtimeBound.optional().describe('ISO 8601 date-time upper bound for startedAt'),
  ...neviDowntimeListSort.query,
});

interface DowntimeRow {
  id: number;
  evseId: number | null;
  reason: string;
  startedAt: Date;
  endedAt: Date | null;
  notes: string | null;
}

/** The audited fields of an excluded downtime record. */
function downtimeAudit(row: DowntimeRow): Record<string, unknown> {
  return {
    id: row.id,
    evseId: row.evseId,
    reason: row.reason,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    notes: row.notes,
  };
}

/**
 * What stands against an excluded downtime, for create and change: the end must be after the
 * start, and the station must have the EVSE. Without it the record would match no port of the
 * NEVI report. A retired EVSE counts: it had outages. Sends the 404 itself and answers false.
 */
async function downtimeAllowed(
  reply: FastifyReply,
  record: { stationId: string; evseId: number; startedAt: Date; endedAt: Date | null },
): Promise<boolean> {
  if (record.endedAt != null && record.endedAt <= record.startedAt) {
    throw new ValidationError('The end must be after the start', {
      endedAt: 'The end must be after the start',
    });
  }
  const [evse] = await db
    .select({ id: evses.id })
    .from(evses)
    .where(and(eq(evses.stationId, record.stationId), eq(evses.evseId, record.evseId)));
  if (evse == null) {
    await reply
      .status(404)
      .send({ error: 'EVSE not found on this station', code: 'EVSE_NOT_FOUND' });
    return false;
  }
  return true;
}

const downtimeParams = z.object({
  id: z.coerce.number().int().min(1).describe('Excluded downtime ID'),
});

export function neviRoutes(app: FastifyInstance): void {
  // List NEVI station data
  app.get(
    '/nevi/station-data',
    {
      onRequest: [authorizeStationData('reports:read')],
      schema: {
        tags: ['NEVI'],
        summary: 'List NEVI station data for all stations',
        operationId: 'listNeviStationData',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(neviStationDataList) },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return { data: [], outagesRecordedFrom: null };

      // Conformance test stations are never in a NEVI report.
      const conditions = [isOperatorStation()];
      if (siteIds != null) {
        conditions.push(inArray(chargingStations.siteId, siteIds));
      }

      const [rows, outagesRecorded] = await Promise.all([
        db
          .select({
            id: neviStationData.id,
            stationId: neviStationData.stationId,
            stationName: chargingStations.stationId,
            operatorName: neviStationData.operatorName,
            operatorAddress: neviStationData.operatorAddress,
            operatorPhone: neviStationData.operatorPhone,
            operatorEmail: neviStationData.operatorEmail,
            installationCost: neviStationData.installationCost,
            gridConnectionCost: neviStationData.gridConnectionCost,
            maintenanceCostAnnual: neviStationData.maintenanceCostAnnual,
            maintenanceCostYear: neviStationData.maintenanceCostYear,
            derCapacityKw: neviStationData.derCapacityKw,
            derCapacityKwh: neviStationData.derCapacityKwh,
            derType: neviStationData.derType,
            programParticipation: neviStationData.programParticipation,
            createdAt: neviStationData.createdAt,
            updatedAt: neviStationData.updatedAt,
          })
          .from(neviStationData)
          .innerJoin(chargingStations, eq(neviStationData.stationId, chargingStations.id))
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(chargingStations.stationId),
        outagesRecordedFrom(),
      ]);

      return { data: rows, outagesRecordedFrom: outagesRecorded };
    },
  );

  // Upsert NEVI station data
  app.put(
    '/nevi/station-data/:stationId',
    {
      onRequest: [authorizeStationWrite('reports:write')],
      preValidation: [refuseUnmeantFields(upsertStationDataBody)],
      schema: {
        tags: ['NEVI'],
        summary: 'Create or update NEVI data for a station',
        description:
          'Writes the fields it names. A field left out keeps its stored value, null clears it.',
        operationId: 'upsertNeviStationData',
        security: [{ bearerAuth: [] }],
        body: zodSchema(upsertStationDataBody),
        response: {
          200: itemResponse(neviStationDataItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as { stationId: string };
      const body = request.body as z.infer<typeof upsertStationDataBody>;

      const [station] = await db
        .select({ id: chargingStations.id, siteId: chargingStations.siteId })
        .from(chargingStations)
        .where(eq(chargingStations.id, stationId));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      if (!(await userCanAccessSite(userId, station.siteId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // Only what was sent is written, and the audit compares it with the row as locked.
      const sent = Object.fromEntries(
        STATION_DATA_FIELDS.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]),
      ) as Partial<typeof neviStationData.$inferInsert>;
      const { previous, row } = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(neviStationData)
          .values({ ...sent, stationId })
          .onConflictDoNothing({ target: neviStationData.stationId })
          .returning();
        if (created != null) return { previous: null, row: created };
        const ofStation = eq(neviStationData.stationId, stationId);
        const [locked] = await tx.select().from(neviStationData).where(ofStation).for('update');
        const [updated] = await tx
          .update(neviStationData)
          .set({ ...sent, updatedAt: sql`now()` })
          .where(ofStation)
          .returning();
        return { previous: locked ?? null, row: updated };
      });

      // Changed NEVI fields only.
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(sent)) {
        const prev = previous == null ? null : (previous as Record<string, unknown>)[key];
        if (JSON.stringify(prev ?? null) !== JSON.stringify(value ?? null)) {
          before[key] = prev ?? null;
          after[key] = value;
        }
      }
      if (Object.keys(after).length > 0) {
        await auditStationChange(request, stationId, 'nevi_data_changed', {
          before: previous == null ? null : { stationData: before },
          after: { stationData: after },
          notes: 'NEVI station data saved',
        });
      }

      return row;
    },
  );

  // List excluded downtime
  app.get(
    '/nevi/excluded-downtime',
    {
      onRequest: [authorizeStationData('reports:read')],
      schema: {
        tags: ['NEVI'],
        summary: 'List excluded downtime records',
        operationId: 'listNeviExcludedDowntime',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(excludedDowntimeQuery),
        response: {
          200: paginatedResponse(neviExcludedDowntimeItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
        },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return { data: [], total: 0 };

      const query = request.query as z.infer<typeof excludedDowntimeQuery>;
      const { page, limit, stationId, from, to } = query;
      const offset = (page - 1) * limit;

      // Conformance test stations are never in a NEVI report.
      const conditions = [isOperatorStation()];
      if (stationId) {
        conditions.push(eq(neviExcludedDowntime.stationId, stationId));
      }
      if (from) {
        conditions.push(gte(neviExcludedDowntime.startedAt, new Date(from)));
      }
      if (to) {
        conditions.push(lte(neviExcludedDowntime.startedAt, new Date(to)));
      }
      if (siteIds != null) {
        conditions.push(inArray(chargingStations.siteId, siteIds));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [dataResult, countResult] = await Promise.all([
        db
          .select({
            id: neviExcludedDowntime.id,
            stationId: neviExcludedDowntime.stationId,
            stationName: chargingStations.stationId,
            evseId: neviExcludedDowntime.evseId,
            reason: neviExcludedDowntime.reason,
            startedAt: neviExcludedDowntime.startedAt,
            endedAt: neviExcludedDowntime.endedAt,
            notes: neviExcludedDowntime.notes,
            createdAt: neviExcludedDowntime.createdAt,
          })
          .from(neviExcludedDowntime)
          .innerJoin(chargingStations, eq(neviExcludedDowntime.stationId, chargingStations.id))
          .where(whereClause)
          .orderBy(...neviDowntimeListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: count() })
          .from(neviExcludedDowntime)
          .innerJoin(chargingStations, eq(neviExcludedDowntime.stationId, chargingStations.id))
          .where(whereClause),
      ]);

      return {
        data: dataResult,
        total: countResult[0]?.count ?? 0,
      } satisfies PaginatedResponse<(typeof dataResult)[number]>;
    },
  );

  // Create excluded downtime
  app.post(
    '/nevi/excluded-downtime',
    {
      onRequest: [authorizeStationWrite('reports:write')],
      schema: {
        tags: ['NEVI'],
        summary: 'Create an excluded downtime record',
        operationId: 'createNeviExcludedDowntime',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createExcludedDowntimeBody),
        response: {
          200: itemResponse(neviExcludedDowntimeItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Station or EVSE not found', [
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.EVSE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createExcludedDowntimeBody>;
      const user = request.user as { userId: string };

      const [station] = await db
        .select({ siteId: chargingStations.siteId })
        .from(chargingStations)
        .where(eq(chargingStations.id, body.stationId));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!(await userCanAccessSite(user.userId, station.siteId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const times = {
        startedAt: new Date(body.startedAt),
        endedAt: body.endedAt != null ? new Date(body.endedAt) : null,
      };
      if (!(await downtimeAllowed(reply, { ...body, ...times }))) return;

      const [row] = await db
        .insert(neviExcludedDowntime)
        .values({
          stationId: body.stationId,
          evseId: body.evseId,
          reason: body.reason,
          ...times,
          notes: body.notes ?? null,
          createdById: user.userId,
        })
        .returning();

      if (row != null) {
        await auditStationChange(request, body.stationId, 'nevi_data_changed', {
          after: { excludedDowntime: downtimeAudit(row) },
          notes: `Excluded downtime ${String(row.id)} created`,
        });
      }

      return row;
    },
  );

  // Update excluded downtime
  app.patch(
    '/nevi/excluded-downtime/:id',
    {
      onRequest: [authorizeStationWrite('reports:write')],
      schema: {
        tags: ['NEVI'],
        summary: 'Update an excluded downtime record',
        operationId: 'updateNeviExcludedDowntime',
        security: [{ bearerAuth: [] }],
        params: zodSchema(downtimeParams),
        body: zodSchema(updateExcludedDowntimeBody),
        response: {
          200: itemResponse(neviExcludedDowntimeItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          404: errorWith('Downtime, station or EVSE not found', [
            ERROR_CODES.DOWNTIME_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.EVSE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const body = request.body as z.infer<typeof updateExcludedDowntimeBody>;

      const [existing] = await db
        .select({
          id: neviExcludedDowntime.id,
          stationId: neviExcludedDowntime.stationId,
          evseId: neviExcludedDowntime.evseId,
          reason: neviExcludedDowntime.reason,
          startedAt: neviExcludedDowntime.startedAt,
          endedAt: neviExcludedDowntime.endedAt,
          notes: neviExcludedDowntime.notes,
          siteId: chargingStations.siteId,
        })
        .from(neviExcludedDowntime)
        .innerJoin(chargingStations, eq(neviExcludedDowntime.stationId, chargingStations.id))
        .where(eq(neviExcludedDowntime.id, id));

      if (existing == null) {
        await reply.status(404).send({
          error: 'Excluded downtime record not found',
          code: 'DOWNTIME_NOT_FOUND',
        });
        return;
      }

      const { userId } = request.user as { userId: string };
      if (!(await userCanAccessSite(userId, existing.siteId))) {
        await reply.status(404).send({
          error: 'Excluded downtime record not found',
          code: 'DOWNTIME_NOT_FOUND',
        });
        return;
      }

      // Moving the record to another station: the target must exist and be
      // within the caller's sites, like the create route.
      if (body.stationId != null && body.stationId !== existing.stationId) {
        const [target] = await db
          .select({ siteId: chargingStations.siteId })
          .from(chargingStations)
          .where(eq(chargingStations.id, body.stationId));
        if (target == null || !(await userCanAccessSite(userId, target.siteId))) {
          await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
          return;
        }
      }

      const startedAt = body.startedAt != null ? new Date(body.startedAt) : existing.startedAt;
      const endedAt =
        body.endedAt === undefined
          ? existing.endedAt
          : body.endedAt != null
            ? new Date(body.endedAt)
            : null;
      // Only a change of the port or the times is checked: a record from before the check keeps
      // its reason and notes editable.
      const checked =
        body.stationId != null ||
        body.evseId != null ||
        body.startedAt != null ||
        body.endedAt !== undefined;
      if (
        checked &&
        !(await downtimeAllowed(reply, {
          stationId: body.stationId ?? existing.stationId,
          evseId: body.evseId ?? existing.evseId,
          startedAt,
          endedAt,
        }))
      ) {
        return;
      }

      const updates: Record<string, unknown> = { updatedAt: sql`now()` };
      if (body.stationId != null) updates['stationId'] = body.stationId;
      if (body.evseId != null) updates['evseId'] = body.evseId;
      if (body.reason != null) updates['reason'] = body.reason;
      if (body.startedAt != null) updates['startedAt'] = startedAt;
      if (body.endedAt !== undefined) updates['endedAt'] = endedAt;
      if (body.notes !== undefined) updates['notes'] = body.notes ?? null;

      const [updated] = await db
        .update(neviExcludedDowntime)
        .set(updates)
        .where(eq(neviExcludedDowntime.id, id))
        .returning();

      if (updated != null) {
        const change = {
          before: { excludedDowntime: downtimeAudit(existing) },
          after: { excludedDowntime: downtimeAudit(updated) },
          notes: `Excluded downtime ${String(id)} updated`,
        };
        await auditStationChange(request, updated.stationId, 'nevi_data_changed', change);
        // Moved to another station: the station it left records the change too.
        if (updated.stationId !== existing.stationId) {
          await auditStationChange(request, existing.stationId, 'nevi_data_changed', change);
        }
      }

      if (updated == null) return updated;
      return (await hideInvisibleUsers(request, [updated], ['createdById']))[0];
    },
  );

  // Delete excluded downtime
  app.delete(
    '/nevi/excluded-downtime/:id',
    {
      onRequest: [authorizeStationWrite('reports:write')],
      schema: {
        tags: ['NEVI'],
        summary: 'Delete an excluded downtime record',
        operationId: 'deleteNeviExcludedDowntime',
        security: [{ bearerAuth: [] }],
        params: zodSchema(downtimeParams),
        response: {
          200: successResponse,
          404: errorWith('Downtime not found', [ERROR_CODES.DOWNTIME_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };

      const [existing] = await db
        .select({
          id: neviExcludedDowntime.id,
          stationId: neviExcludedDowntime.stationId,
          evseId: neviExcludedDowntime.evseId,
          reason: neviExcludedDowntime.reason,
          startedAt: neviExcludedDowntime.startedAt,
          endedAt: neviExcludedDowntime.endedAt,
          notes: neviExcludedDowntime.notes,
          siteId: chargingStations.siteId,
        })
        .from(neviExcludedDowntime)
        .innerJoin(chargingStations, eq(neviExcludedDowntime.stationId, chargingStations.id))
        .where(eq(neviExcludedDowntime.id, id));

      if (existing == null) {
        await reply.status(404).send({
          error: 'Excluded downtime record not found',
          code: 'DOWNTIME_NOT_FOUND',
        });
        return;
      }

      const { userId } = request.user as { userId: string };
      if (!(await userCanAccessSite(userId, existing.siteId))) {
        await reply.status(404).send({
          error: 'Excluded downtime record not found',
          code: 'DOWNTIME_NOT_FOUND',
        });
        return;
      }

      await db.delete(neviExcludedDowntime).where(eq(neviExcludedDowntime.id, id));
      await auditStationChange(request, existing.stationId, 'nevi_data_changed', {
        before: { excludedDowntime: downtimeAudit(existing) },
        notes: `Excluded downtime ${String(id)} deleted`,
      });
      return { success: true };
    },
  );
}
